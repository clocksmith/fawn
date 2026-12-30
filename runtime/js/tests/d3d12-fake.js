// A stand-in for the D3D12 addon that checks the rules of the API and moves real bytes. It never runs a shader.
//
// Tests use it to check resource states, descriptors, alignment and copied data without Windows. It proves nothing
// about a real driver; d3d12-hardware.test.js does that.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { BUILD_AT, HEADER_AT } from '../d3d12-compiler.js';
import { COLOR_FORMAT, DEPTH_FORMAT } from '../d3d12-formats.js';
import { TEXTURE_FORMATS } from '../texture-formats.js';
import { replay } from './d3d12-fake-replay.js';

const GARBAGE = 0xcd; // what memory holds that nothing has written
const FREQUENCY = 10_000_000;
const HEAP_UPLOAD = 2, HEAP_READBACK = 3;
const GENERIC_READ = 0xac3, COPY_TARGET = 0x400;
const DIMENSION_3D = 4;
const CHECKSUM_BYTES = 16; // of a DXIL container, after its first four
const COMPARISON_FILTER = 0x80;
const STEP = Object.freeze({ CONSTANTS: 256, RAW_VIEW: 16, WORD: 4 }); // D3D12_RAW_UAV_SRV_BYTE_ALIGNMENT is 16

/** Block size of every DXGI number the driver can name, one entry per plane. */
const LAYOUTS = new Map();
for (const [name, pair] of Object.entries(COLOR_FORMAT)) {
  const { bytes, blockWidth, blockHeight } = TEXTURE_FORMATS[name];
  for (const format of pair) LAYOUTS.set(format, { family: pair[0], planes: [{ bytes, blockWidth, blockHeight }] });
}
for (const [name, { typeless, target, depth, stencil }] of Object.entries(DEPTH_FORMAT)) {
  const plane = (bytes) => ({ bytes, blockWidth: 1, blockHeight: 1 });
  const planes = stencil ? [plane(4), plane(1)] : [plane(name === 'depth16unorm' ? 2 : 4)];
  for (const format of [typeless, target, depth, stencil]) if (format && !LAYOUTS.has(format)) LAYOUTS.set(format, { family: typeless, planes });
}

const mip = (size, level) => Math.max(1, size >> level);

class FakeD3D12 {
  static layouts = LAYOUTS;
  static loadedFiles = new Map();

  constructor() {
    this.objects = new Map();
    this.next = 1;
    this.message = '';
    this.done = 0;
    this.isAutomatic = true; // work completes as soon as it is submitted
    this.failsSubmit = false;
    this.clock = 0n;
    this.work = []; // dispatches and draws, with what they had bound
    this.records = []; // names of all replayed records
    this.wakeups = [];
    this.isClosed = false;
  }

  add(object) {
    this.objects.set(this.next, object);
    return this.next++;
  }

  get(handle, kind) {
    const object = this.objects.get(handle);
    assert.ok(object, `handle ${handle} is not alive`);
    assert.equal(object.kind, kind, `handle ${handle}`);
    return object;
  }

  count(kind) { return [...this.objects.values()].filter((object) => object.kind === kind).length; }

  error() { return this.message; }
  release(handle) {
    const object = this.objects.get(handle);
    assert.ok(object, `released ${handle} twice`);
    assert.ok(!(object.lastUse > this.done), `released a ${object.kind} that the GPU still uses`);
    this.objects.delete(handle);
    return 0;
  }
  debug() { return 0; }
  adapter(index, preference) { return index ? 0 : this.add({ kind: 'adapter', preference }); }
  adapter_info(handle, words, name) {
    const isSoftware = this.get(handle, 'adapter').preference === 3;
    words.set([isSoftware ? 0x1414 : 0x1002, 0x73bf, 0, 0, isSoftware ? 2 : 0, 0, 0, 31, 0, 1, 2, 0xc000]);
    name.set(new TextEncoder().encode('Fake adapter\0'));
    return 0;
  }
  device() { return this.add({ kind: 'device' }); }
  feature(device, feature, words) {
    if (feature === 0) words[4] = 3;
    if (feature === 3) words.fill(0xffffffff, 1);
    if (feature === 6) words.set([40, 48]);
    if (feature === 7) words[0] = Math.min(words[0], 0x66);
    if (feature === 8) words.set([1, 32, 64]);
    if (feature === 23) words[2] = 1;
    return 0;
  }
  /** Like Windows: a file that was loaded before stays what it was then, for every device of the process. */
  dxc(path, length) {
    const name = new TextDecoder().decode(path.subarray(0, length));
    if (existsSync(name) && !FakeD3D12.loadedFiles.has(name)) FakeD3D12.loadedFiles.set(name, readFileSync(name));
    this.dxcFile = FakeD3D12.loadedFiles.get(name);
    this.dxcLoads = (this.dxcLoads ?? 0) + 1;
    return 0;
  }
  dxc_build(words) {
    const start = this.dxcFile.readUInt32LE(HEADER_AT);
    words.set(BUILD_AT.map((at) => this.dxcFile.readUInt32LE(start + at)));
    return 0;
  }
  queue() { return this.add({ kind: 'queue' }); }
  timestamp_frequency() { return FREQUENCY; }
  commands() { return this.add({ kind: 'commands', lastUse: 0 }); }

  buffer(device, size, heap, flags) {
    assert.ok(size > 0 && Number.isInteger(size));
    const fixed = heap === HEAP_UPLOAD ? GENERIC_READ : heap === HEAP_READBACK ? COPY_TARGET : 0;
    return this.add({ kind: 'resource', isBuffer: true, bytes: new Uint8Array(size).fill(GARBAGE), heap, flags, fixed, states: [fixed], isMapped: heap !== 1, unordered: false });
  }
  write(handle, offset, bytes, count) {
    const { bytes: memory, isMapped } = this.get(handle, 'resource');
    assert.ok(isMapped && offset + count <= memory.length);
    memory.set(bytes.subarray(0, count), offset);
    return 0;
  }
  read(handle, offset, bytes, count) {
    const { bytes: memory, isMapped } = this.get(handle, 'resource');
    assert.ok(isMapped && offset + count <= memory.length);
    bytes.set(memory.subarray(offset, offset + count));
    return 0;
  }

  texture(device, [dimension, format, width, height, depthOrLayers, mips, samples, flags, state]) {
    const layout = LAYOUTS.get(format), is3D = dimension === DIMENSION_3D, layers = is3D ? 1 : depthOrLayers;
    assert.ok(layout, `texture format ${format}`);
    const subresources = [];
    for (const plane of layout.planes) {
      for (let layer = 0; layer < layers; layer++) {
        for (let level = 0; level < mips; level++) {
          const columns = Math.ceil(mip(width, level) / plane.blockWidth), rows = Math.ceil(mip(height, level) / plane.blockHeight);
          const depth = is3D ? mip(depthOrLayers, level) : 1;
          subresources.push({ ...plane, columns, rows, depth, data: new Uint8Array(columns * rows * depth * plane.bytes).fill(GARBAGE) });
        }
      }
    }
    return this.add({ kind: 'resource', isBuffer: false, format, family: layout.family, is3D, layers, mips, samples, flags, fixed: 0,
      planes: layout.planes.length, subresources, states: subresources.map(() => state), unordered: false });
  }

  heap(device, type, count, isVisible) { return this.add({ kind: 'heap', type, isVisible: isVisible !== 0, entries: Array(count).fill(null) }); }

  describe(device, words, count) {
    for (let i = 0; i < count;) i = this.describeOne(words, i);
    return 0;
  }

  /** Decode one descriptor record and store what it names. Returns the index of the next. */
  describeOne(words, i) {
    const kind = words[i], heap = this.get(words[i + 1], 'heap'), slot = words[i + 2];
    assert.ok(slot < heap.entries.length);
    assert.equal(heap.type, kind === 6 ? 1 : 0);
    const store = (entry, length) => { heap.entries[slot] = entry; return i + length; };
    if (kind === 6) assert.equal((words[i + 3] & COMPARISON_FILTER) !== 0, words[i + 8] !== 0, 'only a comparison filter has a comparison');
    if (kind === 6) return store({ kind: 'sampler', words: [...words.subarray(i + 3, i + 11)] }, 11);
    const resource = this.get(words[i + 3], 'resource');
    if (kind <= 3) {
      const offset = words[i + 4] + words[i + 5] * 2 ** 32, size = words[i + 6];
      assert.equal(size % (kind === 1 ? STEP.CONSTANTS : STEP.WORD), 0);
      assert.ok(offset % (kind === 1 ? STEP.CONSTANTS : STEP.RAW_VIEW) === 0 && offset + size <= resource.bytes.length, 'buffer view range');
      if (kind === 3) assert.ok(resource.flags & 4, 'unordered access needs the flag');
      return store({ kind: ['', 'constants', 'read', 'write'][kind], handle: words[i + 3], offset, size }, kind === 1 ? 7 : 8);
    }
    const [format, dimension, level] = words.subarray(i + 4);
    assert.equal(LAYOUTS.get(format)?.family, resource.family, 'view format family');
    if (kind === 4) {
      const [levels, layer, layers, plane, mapping] = words.subarray(i + 7);
      return store({ kind: 'read', handle: words[i + 3], format, dimension, range: { level, levels, layer, layers, plane }, mapping }, 12);
    }
    assert.ok(resource.flags & 4, 'unordered access needs the flag');
    const [layer, layers] = words.subarray(i + 7);
    return store({ kind: 'write', handle: words[i + 3], format, dimension, range: { level, levels: 1, layer, layers, plane: 0 } }, 9);
  }

  query_heap(device, type, count) {
    assert.ok(count > 0);
    return this.add({ kind: 'queries', type, values: Array(count).fill(null), begun: new Set() });
  }

  compile(source, length, options, optionsLength) {
    const text = new TextDecoder(), words = text.decode(options.subarray(0, optionsLength)).split('\0');
    return this.add({ kind: 'shader', hlsl: text.decode(source.subarray(0, length)), options: words.slice(0, -1) });
  }
  compile_later() { return 0; } // no thread can run it, so the driver compiles itself

  container(handle) {
    const { hlsl, options } = this.get(handle, 'shader');
    return new TextEncoder().encode(`DXBC${this.checksum ?? 'x'.repeat(CHECKSUM_BYTES)}${JSON.stringify({ hlsl, options })}`);
  }
  shader_size(handle) { return this.container(handle).length; }
  shader_bytes(handle, bytes) {
    bytes.set(this.container(handle));
    return 0;
  }
  shader(bytes, count) {
    return this.add({ kind: 'shader', ...JSON.parse(new TextDecoder().decode(bytes.subarray('DXBC'.length + CHECKSUM_BYTES, count))) });
  }

  root_signature(device, words, count) {
    let i = 0;
    const next = () => { assert.ok(i < count); return words[i++]; };
    next(); // flags
    const parameters = Array.from({ length: next() }, () => {
      const isTable = next() === 0, visibility = next();
      if (!isTable) return { isTable, visibility, register: next(), space: next(), count: next() };
      return { isTable, visibility, ranges: Array.from({ length: next() }, () => ({ type: next(), count: next(), register: next(), space: next(), offset: next() })) };
    });
    assert.equal(i, count);
    return this.add({ kind: 'root', parameters });
  }

  command_signature(device, words, count) {
    const commands = [];
    for (let i = 2; i < count;) {
      if (words[i] === 5) commands.push({ parameter: words[i + 1], first: words[i + 2], count: words[i + 3] });
      else commands.push({ kind: ['draw', 'drawIndexed', 'dispatch'][words[i]] });
      i += words[i] === 5 ? 4 : 1;
    }
    if (words[1]) this.get(words[1], 'root');
    return this.add({ kind: 'signature', stride: words[0], root: words[1], commands });
  }

  compute_pipeline(device, root, shader) {
    this.get(root, 'root');
    return this.add({ kind: 'pipeline', isCompute: true, root, hlsl: this.get(shader, 'shader').hlsl });
  }

  render_pipeline(device, words, count) {
    this.get(words[0], 'root');
    this.get(words[1], 'shader');
    if (words[2]) this.get(words[2], 'shader');
    return this.add({ kind: 'pipeline', isCompute: false, root: words[0], words: [...words.subarray(0, count)] });
  }

  submit(queue, commands, words, count, serial) {
    if (this.failsSubmit) { this.message = 'fake submit failure'; return -1; }
    const list = this.get(commands, 'commands');
    assert.ok(list.lastUse <= this.done, 'a command list is used again before the GPU is done with it');
    list.lastUse = serial;
    replay(this, words, count, serial);
    if (this.isAutomatic) this.done = serial;
    return 0;
  }

  completed() { return this.done; }
  failed() { return 0; }
  arm(serial) { return serial <= this.done ? 1 : 0; }
  drain() { this.finish(Infinity); }
  on_wake(wake) { this.wake = wake; }
  hold() {}
  close() { this.isClosed = true; }

  /** Complete work up to `serial` and tell the driver. */
  finish(serial) {
    this.done = Math.max(this.done, serial);
    this.wake?.();
  }
}

export { FakeD3D12, GARBAGE, LAYOUTS };
