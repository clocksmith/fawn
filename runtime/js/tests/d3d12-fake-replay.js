// Replays a command stream against the fake device and checks every record as the D3D12 debug layer would.
import assert from 'node:assert/strict';
import { OPCODES } from '../d3d12-stream.js';

const S = Object.freeze({ VERTEX: 0x1, INDEX: 0x2, TARGET: 0x4, UNORDERED: 0x8, DEPTH_WRITE: 0x10, DEPTH_READ: 0x20, SHADER: 0xc0,
  INDIRECT: 0x200, COPY_TARGET: 0x400, COPY_SOURCE: 0x800, RESOLVE_TARGET: 0x1000, RESOLVE_SOURCE: 0x2000 });
const READS = S.VERTEX | S.INDEX | S.DEPTH_READ | S.SHADER | S.INDIRECT | S.COPY_SOURCE;
const ALL = 0xffffffff, PLACEMENT = 512, PITCH = 256;
const floats = new Float32Array(1), bits = new Uint32Array(floats.buffer);
const real = (word) => { bits[0] = word; return floats[0]; };

class Replay {
  constructor(device, words, count, serial) {
    Object.assign(this, { device, words, count, serial, at: 0 });
    this.heaps = [];
    this.sides = { compute: { root: 0, tables: [], constants: [] }, render: { root: 0, tables: [], constants: [] } };
    this.colors = [];
    this.depth = null;
    this.targets = null;
    this.vertexBuffers = [];
    this.promoted = new Set(); // buffers used in this list
    this.unnamed = new Set(); // the ones no barrier has named, which reads may promote further
  }

  word() { assert.ok(this.at < this.count, 'record is too short'); return this.words[this.at++]; }
  wide() { const low = this.word(); return low + this.word() * 2 ** 32; }
  real() { return real(this.word()); }
  take(count) { return Array.from({ length: count }, () => this.word()); }

  resource(handle = this.word()) {
    const object = this.device.get(handle, 'resource');
    object.lastUse = this.serial;
    return object;
  }

  /** The subresource must be in a state that allows this use. */
  need(resource, index, state, what) {
    const now = resource.states[index];
    if (resource.isBuffer && !resource.fixed && (now === 0 || (this.unnamed.has(resource) && !((now | state) & ~READS)))) {
      resource.states[0] = now | state;
      this.promoted.add(resource);
      this.unnamed.add(resource);
      return;
    }
    assert.ok((now & state) === state || (state === S.SHADER && (now & S.SHADER)), `${what} needs state ${state.toString(16)}, but it is ${now.toString(16)}`);
  }

  indices({ mips, layers, planes, states }, { level = 0, levels = mips, layer = 0, layers: count = layers, plane = null } = {}) {
    return states.map((_, i) => i).filter((i) => {
      const l = i % mips, a = Math.floor(i / mips) % layers, p = Math.floor(i / mips / layers);
      return l >= level && l < level + levels && a >= layer && a < layer + count && (plane === null || p === plane) && p < planes;
    });
  }

  barriers() {
    for (let left = this.word(); left; left--) {
      const resource = this.resource(), [index, before, after] = this.take(3);
      if (before === after) { assert.equal(before, S.UNORDERED); resource.unordered = false; continue; }
      assert.ok(!resource.fixed, 'upload and readback memory has a fixed state');
      if (after & ~READS) assert.equal(after & (after - 1), 0, `state ${after.toString(16)} mixes writes`);
      for (const i of index === ALL ? resource.states.keys() : [index]) {
        assert.equal(resource.states[i], before, `barrier from the wrong state on subresource ${i}`);
        resource.states[i] = after;
      }
      resource.unordered = false;
      if (resource.isBuffer) this.promoted.add(resource);
      this.unnamed.delete(resource);
    }
  }

  // === Bindings ===

  /** Check everything a dispatch or draw can reach, and return it by root parameter. */
  bound(name) {
    const side = this.sides[name], { device } = this, pipeline = device.get(this.pipeline, 'pipeline');
    assert.equal(pipeline.isCompute, name === 'compute');
    assert.equal(side.root, pipeline.root, 'root signature of the pipeline');
    const { parameters } = device.get(side.root, 'root'), uses = [];
    const result = parameters.map((parameter, i) => {
      if (!parameter.isTable) return side.constants[i] ?? null;
      const table = side.tables[i];
      assert.ok(table, `root parameter ${i} is not set`);
      assert.ok(this.heaps.includes(table.heap), 'table of a heap that is not bound');
      return parameter.ranges.flatMap(({ type, count, register, space, offset }) => Array.from({ length: count }, (_, k) => {
        const entry = device.get(table.heap, 'heap').entries[table.first + offset + k];
        assert.ok(entry, `descriptor ${register + k} of space ${space} is empty`);
        assert.equal(entry.kind, ['read', 'write', 'constants', 'sampler'][type]);
        uses.push(entry);
        return { register: register + k, space, ...entry };
      }));
    });
    for (const entry of uses) if (entry.handle) this.useDescriptor(entry);
    for (const { kind, handle } of uses) if (kind === 'write') this.resource(handle).unordered = true;
    return result;
  }

  useDescriptor({ kind, handle, range }) {
    const resource = this.resource(handle), state = { read: S.SHADER, write: S.UNORDERED, constants: S.VERTEX }[kind];
    if (kind === 'write') assert.ok(!resource.unordered, 'two unordered writes without a barrier');
    for (const i of resource.isBuffer ? [0] : this.indices(resource, range)) this.need(resource, i, state, `${kind} binding`);
  }

  // === Copies ===

  /** A placed footprint: buffer, offset, format, size and pitch. */
  footprint(isWritten) {
    const buffer = this.resource(), offset = this.wide(), [format, width, height, pitch] = this.take(4);
    this.need(buffer, 0, isWritten ? S.COPY_TARGET : S.COPY_SOURCE, 'copy buffer');
    assert.equal(offset % PLACEMENT, 0, 'footprint offset');
    assert.equal(pitch % PITCH, 0, 'footprint pitch');
    const { family, planes } = this.device.constructor.layouts.get(format), [{ bytes, blockWidth, blockHeight }] = planes;
    const row = Math.ceil(width / blockWidth) * bytes, rows = Math.ceil(height / blockHeight);
    assert.ok(row <= pitch, 'footprint row is longer than its pitch');
    assert.ok(offset + pitch * (rows - 1) + row <= buffer.bytes.length, 'footprint ends outside its buffer');
    return { buffer: true, family, bytes, blockWidth, blockHeight, columns: Math.ceil(width / blockWidth), rows, depth: 1, data: buffer.bytes,
      place: (x, y) => offset + y * pitch + x * bytes };
  }

  subresource(isWritten) {
    const texture = this.resource(), index = this.word(), part = texture.subresources[index];
    this.need(texture, index, isWritten ? S.COPY_TARGET : S.COPY_SOURCE, 'copy texture');
    return { ...part, texture, family: texture.family, place: (x, y, z) => ((z * part.rows + y) * part.columns + x) * part.bytes };
  }

  copy(to, from) {
    const [x, y, z, isWhole, left, top, front, width, height, depth] = this.take(10);
    assert.equal(to.bytes, from.bytes, 'texel sizes differ');
    for (const { texture } of [to, from]) {
      if (texture && (texture.planes > 1 || texture.samples > 1 || texture.flags & 2)) assert.ok(isWhole, 'depth, stencil and samples copy whole');
    }
    if (isWhole) assert.deepEqual([x, y, z, left, top, front, to.columns, to.rows], [0, 0, 0, 0, 0, 0, from.columns, from.rows]);
    const { blockWidth: bw, blockHeight: bh, bytes } = from, columns = Math.ceil(width / bw), rows = Math.ceil(height / bh);
    for (const value of [x / bw, y / bh, left / bw, top / bh]) assert.ok(Number.isInteger(value), 'copies start at whole blocks');
    assert.ok(left / bw + columns <= from.columns && top / bh + rows <= from.rows && front + depth <= from.depth, 'source box');
    assert.ok(x / bw + columns <= to.columns && y / bh + rows <= to.rows && z + depth <= to.depth, 'target box');
    for (let k = 0; k < depth; k++) {
      for (let j = 0; j < rows; j++) {
        const source = from.place(left / bw, top / bh + j, front + k);
        to.data.set(from.data.slice(source, source + columns * bytes), to.place(x / bw, y / bh + j, z + k));
      }
    }
  }

  copyBuffer() {
    const target = this.resource(), to = this.wide(), source = this.resource(), from = this.wide(), size = this.wide();
    assert.notEqual(source, target);
    this.need(target, 0, S.COPY_TARGET, 'copy target');
    this.need(source, 0, S.COPY_SOURCE, 'copy source');
    assert.ok(to + size <= target.bytes.length && from + size <= source.bytes.length, 'buffer copy range');
    target.bytes.set(source.bytes.subarray(from, from + size), to);
  }

  // === Attachments ===

  colorView() {
    const slot = this.word(), handle = this.word(), [format, dimension, level, slice, count] = this.take(5);
    this.colors[slot] = handle ? { handle, format, dimension, level, slice, count } : null;
  }

  /** The parts of a color view: which subresource, and which depth slices of it. */
  eachTarget({ handle, level, slice, count, dimension }, visit) {
    const texture = this.resource(handle), isVolume = dimension === 8;
    assert.ok(texture.flags & 1, 'color targets need the flag');
    assert.equal(isVolume, texture.is3D);
    for (let i = 0; i < (isVolume ? 1 : count); i++) {
      const index = level + texture.mips * (isVolume ? 0 : slice + i);
      this.need(texture, index, S.TARGET, 'color target');
      visit?.(texture.subresources[index], isVolume ? slice : 0, isVolume ? count : 1, texture);
    }
  }

  clearColor() {
    const view = this.colors[this.word()], color = Array.from({ length: 4 }, () => this.real());
    this.eachTarget(view, ({ data, bytes, columns, rows }, first, count) => {
      const texel = encodeColor(view.format, color, bytes), area = columns * rows * bytes;
      for (let i = first * area; i < (first + count) * area; i += bytes) data.set(texel, i);
    });
  }

  clearDepth() {
    const flags = this.word(), value = this.real(), stencil = this.word(), { handle, level, slice, readOnly } = this.depth, texture = this.resource(handle);
    assert.equal(flags & readOnly, 0, 'clear of a read-only aspect');
    assert.ok(flags && (texture.planes > 1 || flags === 1));
    if (flags & 1) {
      const { data, bytes } = texture.subresources[level + texture.mips * slice];
      if (bytes === 2) new Uint16Array(data.buffer).fill(Math.round(value * 65535));
      else new Float32Array(data.buffer).fill(value);
    }
    if (flags & 2) texture.subresources[level + texture.mips * (slice + texture.layers)].data.fill(stencil);
    this.needDepth();
  }

  needDepth() {
    const { handle, level, slice, readOnly } = this.depth, texture = this.resource(handle);
    for (let plane = 0; plane < texture.planes; plane++) {
      this.need(texture, level + texture.mips * (slice + texture.layers * plane), readOnly >> plane & 1 ? S.DEPTH_READ : S.DEPTH_WRITE, `depth plane ${plane}`);
    }
  }

  resolve() {
    const target = this.resource(), to = this.word(), source = this.resource(), from = this.word(), format = this.word();
    this.need(target, to, S.RESOLVE_TARGET, 'resolve target');
    this.need(source, from, S.RESOLVE_SOURCE, 'resolve source');
    assert.ok(source.samples > 1 && target.samples === 1);
    assert.equal(this.device.constructor.layouts.get(format).family, target.family);
    target.subresources[to].data.set(source.subresources[from].data); // every fake sample is the same
  }

  // === Work ===

  run(kind, values) {
    const isCompute = kind === 'dispatch', entry = { kind, values, bound: this.bound(isCompute ? 'compute' : 'render') };
    if (!isCompute) {
      const { colors, hasDepth } = this.targets;
      for (const view of colors) if (view) this.eachTarget(view);
      if (hasDepth) this.needDepth();
      for (const view of this.vertexBuffers) if (view) this.need(this.resource(view.handle), 0, S.VERTEX, 'vertex buffer');
      if (kind === 'drawIndexed') this.need(this.resource(this.index.handle), 0, S.INDEX, 'index buffer');
      Object.assign(entry, { pipeline: this.device.get(this.pipeline, 'pipeline'), topology: this.topology, vertexBuffers: [...this.vertexBuffers],
        index: this.index, viewport: this.viewport, scissor: this.scissor, blend: this.blend, stencil: this.stencil });
    }
    this.device.work.push(entry);
  }

  indirect() {
    const signature = this.device.get(this.word(), 'signature'), buffer = this.resource(), offset = this.wide();
    this.need(buffer, 0, S.INDIRECT, 'indirect arguments');
    assert.ok(offset % 4 === 0 && offset + signature.stride <= buffer.bytes.length);
    const words = new Uint32Array(buffer.bytes.slice(offset, offset + signature.stride).buffer);
    const side = signature.commands.at(-1).kind === 'dispatch' ? this.sides.compute : this.sides.render;
    if (signature.root) assert.equal(signature.root, side.root);
    let i = 0;
    for (const { kind, parameter, count } of signature.commands) {
      if (!kind) { side.constants[parameter] = [...words.subarray(i, i + count)]; i += count; } else this.run(kind, [...words.subarray(i)]);
    }
    for (const { kind, parameter } of signature.commands) if (!kind) side.constants[parameter] = undefined; // no longer defined
  }

  query(name) {
    const heap = this.device.get(this.word(), 'queries'), type = this.word(), index = this.word();
    assert.equal(type, heap.type === 0 ? 1 : 2);
    heap.lastUse = this.serial;
    if (name === 'BEGIN_QUERY') { assert.equal(heap.type, 0); heap.begun.add(index); return; }
    if (heap.type === 0) assert.ok(heap.begun.delete(index), 'query ends without a start');
    heap.values[index] = heap.type === 0 ? 1n : this.device.clock += 7n;
  }

  resolveQueries() {
    const heap = this.device.get(this.word(), 'queries'), [, first, count] = this.take(3), target = this.resource(), offset = this.wide();
    this.need(target, 0, S.COPY_TARGET, 'query results');
    const values = heap.values.slice(first, first + count);
    assert.ok(values.every((value) => value !== null), 'a query without a result');
    target.bytes.set(new Uint8Array(BigUint64Array.from(values).buffer), offset);
  }

  descriptorCopy() {
    const [type, to, toFirst, from, fromFirst, count] = this.take(6), target = this.device.get(to, 'heap'), source = this.device.get(from, 'heap');
    assert.ok(target.isVisible && !source.isVisible && target.type === type && source.type === type);
    assert.ok(toFirst + count <= target.entries.length && fromFirst + count <= source.entries.length);
    // The GPU may still read what is there.
    for (let i = 0; i < count; i++) {
      assert.ok(!(target.entries[toFirst + i]?.usedBy > this.device.done), 'overwrites a descriptor in use');
      target.entries[toFirst + i] = { ...source.entries[fromFirst + i], usedBy: this.serial };
    }
  }

  step(name) {
    const side = name.startsWith('COMPUTE') ? this.sides.compute : this.sides.render;
    switch (name) {
      case 'BARRIERS': this.barriers(); break;
      case 'HEAPS':
        this.heaps = this.take(2).filter(Boolean);
        for (const heap of this.heaps) assert.ok(this.device.get(heap, 'heap').isVisible);
        for (const { tables } of Object.values(this.sides)) tables.length = 0;
        break;
      case 'COPY_DESCRIPTORS': this.descriptorCopy(); break;
      case 'DESCRIBE': {
        const end = this.word() + this.at;
        while (this.at < end) this.at = this.device.describeOne(this.words, this.at);
        assert.equal(this.at, end);
        break;
      }
      case 'COMPUTE_ROOT': case 'RENDER_ROOT': Object.assign(side, { root: this.word(), tables: [], constants: [] }); break;
      case 'PIPELINE': this.pipeline = this.word(); break;
      case 'COMPUTE_TABLE': case 'RENDER_TABLE': { const [parameter, heap, first] = this.take(3); side.tables[parameter] = { heap, first }; break; }
      case 'COMPUTE_CONSTANTS': case 'RENDER_CONSTANTS': {
        const [parameter, first, count] = this.take(3), values = side.constants[parameter] ??= [];
        assert.equal(this.device.get(side.root, 'root').parameters[parameter].isTable, false);
        this.take(count).forEach((value, i) => { values[first + i] = value; });
        break;
      }
      case 'DISPATCH': this.run('dispatch', this.take(3)); break;
      case 'INDIRECT': this.indirect(); break;
      case 'COLOR_VIEW': this.colorView(); break;
      case 'DEPTH_VIEW': { const [handle, format, dimension, level, slice, count, readOnly] = this.take(7); this.depth = { handle, format, dimension, level, slice, count, readOnly }; break; }
      case 'TARGETS': { const [count, hasDepth] = this.take(2); this.targets = { colors: this.colors.slice(0, count), hasDepth: hasDepth !== 0 }; break; }
      case 'CLEAR_COLOR': this.clearColor(); break;
      case 'CLEAR_DEPTH': this.clearDepth(); break;
      case 'RESOLVE': this.resolve(); break;
      case 'VIEWPORT': this.viewport = Array.from({ length: 6 }, () => this.real()); break;
      case 'SCISSOR': this.scissor = this.take(4); break;
      case 'BLEND_FACTOR': this.blend = Array.from({ length: 4 }, () => this.real()); break;
      case 'STENCIL_REFERENCE': this.stencil = this.word(); break;
      case 'TOPOLOGY': this.topology = this.word(); break;
      case 'VERTEX_BUFFER': {
        const slot = this.word(), handle = this.word(), offset = this.wide(), [size, stride] = this.take(2);
        assert.ok(offset + size <= this.resource(handle).bytes.length);
        this.vertexBuffers[slot] = { handle, offset, size, stride };
        break;
      }
      case 'INDEX_BUFFER': { const handle = this.word(), offset = this.wide(), [size, format] = this.take(2); this.index = { handle, offset, size, format }; break; }
      case 'DRAW': this.run('draw', this.take(4)); break;
      case 'DRAW_INDEXED': this.run('drawIndexed', this.take(5)); break;
      case 'COPY_BUFFER': this.copyBuffer(); break;
      case 'COPY_TEXTURE': this.copy(this.subresource(true), this.subresource(false)); break;
      case 'BUFFER_TO_TEXTURE': this.copy(this.subresource(true), this.footprint(false)); break;
      case 'TEXTURE_TO_BUFFER': this.copy(this.footprint(true), this.subresource(false)); break;
      case 'BEGIN_QUERY': case 'END_QUERY': this.query(name); break;
      case 'RESOLVE_QUERIES': this.resolveQueries(); break;
      default: assert.fail(`unknown opcode ${name}`);
    }
  }
}

const FLOAT32_FORMATS = Object.freeze([41, 16, 2]);
/** Only the formats the tests clear to something other than zero. */
function encodeColor(format, color, bytes) {
  if (color.every((value) => value === 0)) return new Uint8Array(bytes);
  if (format === 28) return Uint8Array.from(color, (value) => Math.round(value * 255));
  if (format === 42) return new Uint8Array(Uint32Array.of(color[0]).buffer);
  if (FLOAT32_FORMATS.includes(format)) return new Uint8Array(Float32Array.from(color).buffer, 0, bytes);
  return assert.fail(`the fake does not clear format ${format} to a color`);
}

function replay(device, words, count, serial) {
  const state = new Replay(device, words, count, serial);
  while (state.at < count) {
    const name = OPCODES[state.word() - 1];
    device.records.push(name);
    state.step(name);
  }
  // Buffers go back to the common state when a list ends.
  for (const buffer of state.promoted) { buffer.states[0] = 0; buffer.unordered = false; }
}

export { replay };
