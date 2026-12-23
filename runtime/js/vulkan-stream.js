// Writes the command records that vulkan-stream-abi.c replays. Keep the opcodes in the same order as that file.
const OPCODES = Object.freeze([
  'BARRIER', 'IMAGE_BARRIER', 'FILL', 'COPY_BUFFER', 'BUFFER_TO_IMAGE', 'IMAGE_TO_BUFFER', 'COPY_IMAGE', 'CLEAR_COLOR',
  'CLEAR_DEPTH_STENCIL', 'BIND_PIPELINE', 'BIND_SET', 'PUSH_CONSTANTS', 'DISPATCH', 'DISPATCH_INDIRECT', 'BEGIN_RENDERING',
  'END_RENDERING', 'VERTEX_BUFFER', 'INDEX_BUFFER', 'DRAW', 'DRAW_INDEXED', 'DRAW_INDIRECT', 'DRAW_INDEXED_INDIRECT', 'VIEWPORT',
  'SCISSOR', 'BLEND_CONSTANT', 'STENCIL_REFERENCE', 'BEGIN_QUERY', 'END_QUERY', 'RESET_QUERIES', 'TIMESTAMP', 'COPY_QUERIES',
]);
const OP = Object.freeze(Object.fromEntries(OPCODES.map((name, i) => [name, i + 1])));

const FIRST_WORDS = 4096;
const TWO_32 = 2 ** 32;
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

class VulkanStream {
  constructor() {
    this.words = new Uint32Array(FIRST_WORDS);
    this.length = 0;
  }

  /** Make room for `count` more words. Every method below reserves before it writes. */
  reserve(count) {
    if (this.length + count <= this.words.length) return;
    const larger = new Uint32Array(Math.max(this.words.length * 2, this.length + count));
    larger.set(this.words.subarray(0, this.length));
    this.words = larger;
  }

  wide(value) {
    this.words[this.length++] = value % TWO_32;
    this.words[this.length++] = value / TWO_32;
  }

  float(value) {
    floatValue[0] = value;
    this.words[this.length++] = floatBits[0];
  }

  op(op) {
    this.reserve(1);
    this.words[this.length++] = op;
  }

  one(op, a) {
    this.reserve(2);
    this.words[this.length++] = op;
    this.words[this.length++] = a;
  }

  two(op, a, b) {
    this.reserve(3);
    const { words } = this;
    words[this.length++] = op;
    words[this.length++] = a;
    words[this.length++] = b;
  }

  /** Dispatch counts, query ranges and other records of three words. */
  three(op, a, b, c) {
    this.reserve(4);
    const { words } = this;
    words[this.length++] = op;
    words[this.length++] = a;
    words[this.length++] = b;
    words[this.length++] = c;
  }

  four(op, a, b, c, d) {
    this.reserve(5);
    const { words } = this;
    words[this.length++] = op;
    words[this.length++] = a;
    words[this.length++] = b;
    words[this.length++] = c;
    words[this.length++] = d;
  }

  five(op, a, b, c, d, e) {
    this.four(op, a, b, c, d);
    this.reserve(1);
    this.words[this.length++] = e;
  }

  /** `op` takes a buffer and an offset. */
  at(op, buffer, offset) {
    this.reserve(4);
    this.words[this.length++] = op;
    this.words[this.length++] = buffer;
    this.wide(offset);
  }

  fill(buffer, offset, size, value) {
    this.reserve(7);
    this.words[this.length++] = OP.FILL;
    this.words[this.length++] = buffer;
    this.wide(offset);
    this.wide(size);
    this.words[this.length++] = value;
  }

  copyBuffer(source, sourceOffset, target, targetOffset, size) {
    this.reserve(9);
    this.words[this.length++] = OP.COPY_BUFFER;
    this.words[this.length++] = source;
    this.wide(sourceOffset);
    this.words[this.length++] = target;
    this.wide(targetOffset);
    this.wide(size);
  }

  bindSet(bindPoint, layout, index, set, offsets, offsetCount) {
    this.reserve(6 + offsetCount);
    const { words } = this;
    words[this.length++] = OP.BIND_SET;
    words[this.length++] = bindPoint;
    words[this.length++] = layout;
    words[this.length++] = index;
    words[this.length++] = set;
    words[this.length++] = offsetCount;
    for (let i = 0; i < offsetCount; i++) words[this.length++] = offsets[i];
  }

  pushConstants(layout, stages, words, count) {
    this.reserve(5 + count);
    this.four(OP.PUSH_CONSTANTS, layout, stages, 0, count);
    for (let i = 0; i < count; i++) this.words[this.length++] = words[i];
  }
}

export { OP, VulkanStream };
