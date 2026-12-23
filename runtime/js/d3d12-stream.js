// Writes the command stream that d3d12-stream-abi.cpp replays. Keep the opcodes in the same order as that file.
import { TWO_32, WordStream } from './native-stream.js';

const OPCODES = Object.freeze([
  'BARRIERS', 'HEAPS', 'COPY_DESCRIPTORS', 'DESCRIBE',
  'COMPUTE_ROOT', 'RENDER_ROOT', 'PIPELINE', 'COMPUTE_TABLE', 'RENDER_TABLE', 'COMPUTE_CONSTANTS', 'RENDER_CONSTANTS',
  'DISPATCH', 'INDIRECT',
  'COLOR_VIEW', 'DEPTH_VIEW', 'TARGETS', 'CLEAR_COLOR', 'CLEAR_DEPTH', 'RESOLVE',
  'VIEWPORT', 'SCISSOR', 'BLEND_FACTOR', 'STENCIL_REFERENCE', 'TOPOLOGY', 'VERTEX_BUFFER', 'INDEX_BUFFER',
  'DRAW', 'DRAW_INDEXED',
  'COPY_BUFFER', 'COPY_TEXTURE', 'BUFFER_TO_TEXTURE', 'TEXTURE_TO_BUFFER',
  'BEGIN_QUERY', 'END_QUERY', 'RESOLVE_QUERIES',
]);
const OP = Object.freeze(Object.fromEntries(OPCODES.map((name, i) => [name, i + 1])));

class D3D12Stream extends WordStream {
  copyBuffer(source, sourceOffset, target, targetOffset, size) {
    this.record(OP.COPY_BUFFER, target, targetOffset % TWO_32, targetOffset / TWO_32, source, sourceOffset % TWO_32, sourceOffset / TWO_32,
      size % TWO_32, size / TWO_32);
  }

  /** `op` with a list of words behind it, after `head`. */
  list(op, head, words, count = words.length) {
    this.reserve(1 + head.length + count);
    this.words[this.length++] = op;
    for (const word of head) this.words[this.length++] = word;
    for (let i = 0; i < count; i++) this.words[this.length++] = words[i];
  }

  dispatch(x, y, z) {
    this.reserve(4);
    this.words[this.length++] = OP.DISPATCH;
    this.size(x, y, z);
  }

  draw(count, instances, first, firstInstance) {
    this.reserve(5);
    this.words[this.length++] = OP.DRAW;
    this.size(count, instances, first);
    this.words[this.length++] = firstInstance;
  }

  drawIndexed(count, instances, first, baseVertex, firstInstance) {
    this.reserve(6);
    this.words[this.length++] = OP.DRAW_INDEXED;
    this.size(count, instances, first);
    this.words[this.length++] = baseVertex;
    this.words[this.length++] = firstInstance;
  }

  indirect(signature, buffer, offset) { this.record(OP.INDIRECT, signature, buffer, offset % TWO_32, offset / TWO_32); }

  clearDepth(flags, depth, stencil) {
    this.reserve(4);
    this.words[this.length++] = OP.CLEAR_DEPTH;
    this.words[this.length++] = flags;
    this.float(depth);
    this.words[this.length++] = stencil;
  }

  clearColor(slot, [red, green, blue, alpha]) {
    this.reserve(6);
    this.words[this.length++] = OP.CLEAR_COLOR;
    this.words[this.length++] = slot;
    this.float(red);
    this.float(green);
    this.float(blue);
    this.float(alpha);
  }
}

export { D3D12Stream, OP, OPCODES };
