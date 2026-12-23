// Resource states and the barriers between them.
//
// Callers name every state the next command needs, then call `flush` right before that command. All barriers of a
// command go to D3D12 in one call.
//
// Buffers start every command list in COMMON, and the first use promotes them without a barrier. Textures keep their
// states from list to list, separately for each mip, layer and plane.
import { OP } from './d3d12-stream.js';

const STATE = Object.freeze({
  COMMON: 0, VERTEX_AND_CONSTANT: 0x1, INDEX: 0x2, RENDER_TARGET: 0x4, UNORDERED_ACCESS: 0x8, DEPTH_WRITE: 0x10, DEPTH_READ: 0x20,
  NON_PIXEL_READ: 0x40, PIXEL_READ: 0x80, INDIRECT: 0x200, COPY_TARGET: 0x400, COPY_SOURCE: 0x800, RESOLVE_TARGET: 0x1000,
  RESOLVE_SOURCE: 0x2000,
});
const SHADER_READ = STATE.NON_PIXEL_READ | STATE.PIXEL_READ;
const READ_STATES = STATE.VERTEX_AND_CONSTANT | STATE.INDEX | STATE.DEPTH_READ | SHADER_READ | STATE.INDIRECT | STATE.COPY_SOURCE;
const ALL_SUBRESOURCES = 0xffffffff;
const WHOLE_BUFFER = -1, MIXED = -1;
const WORDS_PER_BARRIER = 4;

const isRead = (state) => state !== STATE.COMMON && (state & ~READ_STATES) === 0;

/** What a resource must be in for `wanted`, given what it is in now. Reads add up, so they need no way back. */
const combine = (current, wanted) => (isRead(current) && isRead(wanted) ? current | wanted : wanted);

class ResourceStates {
  constructor(stream) {
    this.stream = stream;
    this.list = 1; // counts command lists
    this.command = 1; // counts commands, to know what the next one already named
    this.pending = [];
    this.journal = null;
  }

  /** The state fields of a new buffer. Upload and readback memory never changes state. */
  newBuffer(isFixed) { return { isFixed, state: STATE.COMMON, stateList: 0, stateCommand: 0 }; }

  newTexture(count) { return { states: new Uint16Array(count), common: STATE.COMMON, writeCommand: 0 }; }

  useBuffer(buffer, wanted) {
    if (buffer.isFixed) return;
    this.journal?.push([buffer, WHOLE_BUFFER, buffer.state, buffer.stateList, buffer.stateCommand]);
    if (buffer.stateList !== this.list) {
      buffer.stateList = this.list;
      buffer.stateCommand = this.command;
      buffer.state = wanted;
      return;
    }
    const next = combine(buffer.state, wanted);
    if (buffer.stateCommand === this.command) { // the same command uses it twice
      this.widen(buffer, next);
      buffer.state = next;
      return;
    }
    if (next !== buffer.state || next === STATE.UNORDERED_ACCESS) this.pending.push([buffer, ALL_SUBRESOURCES, buffer.state, next]);
    buffer.state = next;
    buffer.stateCommand = this.command;
  }

  widen(buffer, next) {
    for (const barrier of this.pending) if (barrier[0] === buffer) barrier[3] = next;
  }

  /** Subresources are numbered as in D3D12: mip, then layer, then plane. */
  useSubresource(texture, index, wanted) {
    const before = texture.states[index], next = combine(before, wanted);
    if (next === before) {
      if (next === STATE.UNORDERED_ACCESS) this.orderWrites(texture);
      return;
    }
    this.journal?.push([texture, index, before, texture.common, 0]);
    this.transition(texture, index, before, next);
    texture.states[index] = next;
    texture.common = MIXED;
  }

  /** `levels` mips from `level`, `count` layers from `layer`, in each plane of `planes`. */
  useTexture(texture, wanted, { level = 0, levels = texture.mipLevelCount, layer = 0, layers = texture.slices, planes = texture.planes } = {}) {
    const { states, mipLevelCount, slices } = texture;
    if (levels === mipLevelCount && layers === slices && planes.length === texture.planes.length && texture.common !== MIXED) {
      const before = texture.common, next = combine(before, wanted);
      if (next === before) {
        if (next === STATE.UNORDERED_ACCESS) this.orderWrites(texture);
        return;
      }
      this.journal?.push([texture, ALL_SUBRESOURCES, before, before, 0]);
      this.transition(texture, ALL_SUBRESOURCES, before, next);
      states.fill(next);
      texture.common = next;
      return;
    }
    for (const plane of planes) {
      for (let i = layer; i < layer + layers; i++) {
        for (let k = level; k < level + levels; k++) this.useSubresource(texture, k + mipLevelCount * (i + slices * plane), wanted);
      }
    }
    if (states.every((state) => state === states[0])) [texture.common] = states;
  }

  /** One command can name a subresource twice, for example as depth attachment and as texture. */
  transition(texture, index, before, after) {
    const { pending } = this;
    for (let i = pending.length - 1; i >= 0 && pending[i][0] === texture; i--) {
      if (pending[i][1] !== index) continue;
      pending[i][3] = after;
      return;
    }
    pending.push([texture, index, before, after]);
  }

  orderWrites(texture) {
    if (texture.writeCommand === this.command) return;
    texture.writeCommand = this.command;
    this.pending.push([texture, ALL_SUBRESOURCES, STATE.UNORDERED_ACCESS, STATE.UNORDERED_ACCESS]);
  }

  /** Record the barriers of the command that comes next. */
  flush() {
    this.command++;
    const { pending, stream } = this;
    if (!pending.length) return;
    stream.reserve(2 + pending.length * WORDS_PER_BARRIER);
    stream.words[stream.length++] = OP.BARRIERS;
    stream.words[stream.length++] = pending.length;
    for (const [{ handle }, index, before, after] of pending) {
      stream.words[stream.length++] = handle;
      stream.words[stream.length++] = index;
      stream.words[stream.length++] = before;
      stream.words[stream.length++] = after;
    }
    pending.length = 0;
  }

  /** The list went to the GPU, so buffers are back in COMMON. */
  nextList() { this.list++; }

  beginRecording() { this.journal = []; }
  endRecording() { this.journal = null; }

  /** The barriers recorded since `beginRecording` were dropped. */
  rollBack() {
    const { journal } = this;
    this.journal = null;
    this.pending.length = 0;
    this.command++;
    for (const [resource, index, before, second, third] of journal.reverse()) {
      if (index === WHOLE_BUFFER) Object.assign(resource, { state: before, stateList: second, stateCommand: third });
      else {
        if (index === ALL_SUBRESOURCES) resource.states.fill(before);
        else resource.states[index] = before;
        resource.common = second;
      }
    }
  }
}

export { ALL_SUBRESOURCES, ResourceStates, SHADER_READ, STATE, isRead };
