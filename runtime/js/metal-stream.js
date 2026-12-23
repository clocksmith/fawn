// Writes the command stream that metal-stream-abi.m replays. Keep the opcodes in the same order as that file.
const OPCODES = Object.freeze([
  'END', 'COMPUTE', 'BLIT', 'RENDER',
  'COMPUTE_PIPELINE', 'COMPUTE_BUFFERS', 'COMPUTE_TEXTURES', 'COMPUTE_SAMPLERS', 'COMPUTE_BYTES',
  'COMPUTE_OFFSET', 'DISPATCH', 'DISPATCH_INDIRECT', 'COMPUTE_BARRIER',
  'RENDER_PIPELINE', 'DEPTH_STATE', 'STAGE_BUFFERS', 'STAGE_TEXTURES', 'STAGE_SAMPLERS', 'STAGE_BYTES',
  'STAGE_OFFSET', 'VIEWPORT', 'SCISSOR', 'BLEND_COLOR', 'STENCIL_REFERENCE', 'CULL_MODE', 'FRONT_FACE',
  'DEPTH_BIAS', 'DEPTH_CLIP', 'VISIBILITY', 'DRAW', 'DRAW_INDEXED', 'DRAW_INDIRECT', 'DRAW_INDEXED_INDIRECT',
  'COPY_BUFFER', 'FILL_BUFFER', 'BUFFER_TO_TEXTURE', 'TEXTURE_TO_BUFFER', 'COPY_TEXTURE', 'RESOLVE_COUNTERS',
  'SIGNAL_EVENT', 'WAIT_EVENT', 'PRESENT', 'PUSH_GROUP', 'POP_GROUP',
]);
const OP = Object.freeze(Object.fromEntries(OPCODES.map((name, i) => [name, i + 1])));

const INITIAL_WORDS = 4096;
const TWO_32 = 2 ** 32;
const NO_ENCODER = 0;
const WORD_BYTES = 4;
const NO_SAMPLE = 0xffffffff; // no timestamp
const OPEN_WORDS = 4; // the record that opens a compute or blit encoder
const NO_STAGE = -1; // compute records name no stage
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);
const doubleValue = new Float64Array(1), doubleBits = new Uint32Array(doubleValue.buffer);

class MetalStream {
  constructor() {
    this.words = new Uint32Array(INITIAL_WORDS);
    this.length = 0;
    this.encoder = NO_ENCODER;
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

  /** Open a plain compute or blit encoder, or keep the one that is open. */
  open(encoder) {
    if (this.encoder === encoder) return false;
    this.end();
    this.reserve(4);
    this.words[this.length++] = encoder;
    this.words.fill(0, this.length, this.length += 3); // no timestamp counters
    this.encoder = encoder;
    return true;
  }

  /** Add timestamps to a compute encoder that `open` recorded at `at`. Null leaves that end as it is. */
  sampleEncoder(at, counters, first, last) {
    if (this.words[at + 1] === 0) this.words.fill(NO_SAMPLE, at + 2, at + 4);
    this.words[at + 1] = counters;
    if (first !== null) this.words[at + 2] = first;
    if (last !== null) this.words[at + 3] = last;
  }

  end() {
    if (this.encoder === NO_ENCODER) return;
    this.reserve(1);
    this.words[this.length++] = OP.END;
    this.encoder = NO_ENCODER;
  }

  one(op, word) {
    this.reserve(2);
    this.words[this.length++] = op;
    this.words[this.length++] = word;
  }

  /** Any record given as whole words. For state changes, not for hot paths. */
  record(...words) {
    this.reserve(words.length);
    for (const word of words) this.words[this.length++] = word;
  }

  float(value) {
    floatValue[0] = value;
    this.words[this.length++] = floatBits[0];
  }

  double(value) {
    doubleValue[0] = value;
    this.words[this.length++] = doubleBits[0];
    this.words[this.length++] = doubleBits[1];
  }

  floats(op, ...values) {
    this.reserve(1 + values.length);
    this.words[this.length++] = op;
    for (const value of values) this.float(value);
  }

  /** Take over everything another stream recorded, and empty it. */
  append(other) {
    if (!other.length) return;
    this.end();
    this.reserve(other.length);
    this.words.set(other.words.subarray(0, other.length), this.length);
    this.length += other.length;
    other.length = 0;
  }

  /** A table range: `words` holds `count` ready-made entries starting at slot `first`. */
  range(op, stage, first, count, words) {
    this.reserve(4 + words.length);
    this.words[this.length++] = op;
    if (stage !== NO_STAGE) this.words[this.length++] = stage;
    this.words[this.length++] = first;
    this.words[this.length++] = count;
    this.words.set(words, this.length);
    this.length += words.length;
  }

  bytes(op, stage, slot, words, count) {
    this.reserve(4 + count);
    this.words[this.length++] = op;
    if (stage !== NO_STAGE) this.words[this.length++] = stage;
    this.words[this.length++] = slot;
    this.words[this.length++] = count * WORD_BYTES;
    for (let i = 0; i < count; i++) this.words[this.length++] = words[i];
  }

  dispatch(x, y, z, size) {
    this.reserve(7);
    const { words } = this;
    words[this.length++] = OP.DISPATCH;
    words[this.length++] = x;
    words[this.length++] = y;
    words[this.length++] = z;
    this.size(size[0], size[1], size[2]);
  }

  dispatchIndirect(buffer, offset, size) {
    this.reserve(7);
    this.words[this.length++] = OP.DISPATCH_INDIRECT;
    this.words[this.length++] = buffer;
    this.wide(offset);
    this.size(size[0], size[1], size[2]);
  }

  copyBuffer(source, sourceOffset, target, targetOffset, size) {
    this.open(OP.BLIT);
    this.reserve(9);
    this.words[this.length++] = OP.COPY_BUFFER;
    this.words[this.length++] = source;
    this.wide(sourceOffset);
    this.words[this.length++] = target;
    this.wide(targetOffset);
    this.wide(size);
  }

  /** One call copies one slice, or a box of a 3D texture. `row` and `image` are bytes. */
  bufferTexture(op, buffer, offset, row, image, texture, slice, level, x, y, z, width, height, depth, options) {
    this.open(OP.BLIT);
    this.reserve(18);
    this.words[this.length++] = op;
    this.words[this.length++] = buffer;
    this.wide(offset);
    this.wide(row);
    this.wide(image);
    this.place(texture, slice, level, x, y, z);
    this.size(width, height, depth);
    this.words[this.length++] = options;
  }

  copyTexture(source, sourceSlice, sourceLevel, sx, sy, sz, target, targetSlice, targetLevel, tx, ty, tz, width, height, depth) {
    this.open(OP.BLIT);
    this.reserve(16);
    this.words[this.length++] = OP.COPY_TEXTURE;
    this.place(source, sourceSlice, sourceLevel, sx, sy, sz);
    this.place(target, targetSlice, targetLevel, tx, ty, tz);
    this.size(width, height, depth);
  }

  place(texture, slice, level, x, y, z) {
    this.words[this.length++] = texture;
    this.words[this.length++] = slice;
    this.words[this.length++] = level;
    this.size(x, y, z);
  }

  size(x, y, z) {
    this.words[this.length++] = x;
    this.words[this.length++] = y;
    this.words[this.length++] = z;
  }

  /**
   * Open a render encoder. Attachments are `{ texture, load, store }` with Metal actions, and may add `plane`,
   * `resolve` and `clear`: four numbers for color, one for depth or stencil. Color entries can be null.
   */
  beginRender({ colors, depth, stencil, visibility = 0, counters = 0, first = NO_SAMPLE, last = NO_SAMPLE }) {
    this.end();
    this.reserve(18 + colors.length * 13);
    this.words[this.length++] = OP.RENDER;
    this.size(counters, first, last);
    this.words[this.length++] = visibility;
    this.size(0, 0, 0); // attachments give the size and the sample count
    this.words[this.length++] = 0;
    this.words[this.length++] = colors.length;
    for (const color of colors) {
      this.words[this.length++] = color?.texture ?? 0;
      this.words[this.length++] = color?.plane ?? 0;
      this.words[this.length++] = color?.resolve ?? 0;
      this.words[this.length++] = color?.load ?? 0;
      this.words[this.length++] = color?.store ?? 0;
      for (let i = 0; i < 4; i++) this.double(color?.clear?.[i] ?? 0);
    }
    this.size(depth?.texture ?? 0, depth?.load ?? 0, depth?.store ?? 0);
    this.float(depth?.clear ?? 0);
    this.size(stencil?.texture ?? 0, stencil?.load ?? 0, stencil?.store ?? 0);
    this.words[this.length++] = stencil?.clear ?? 0;
    this.encoder = OP.RENDER;
  }

  draw(primitive, first, count, instances, firstInstance) {
    this.reserve(6);
    this.words[this.length++] = OP.DRAW;
    this.words[this.length++] = primitive;
    this.size(first, count, instances);
    this.words[this.length++] = firstInstance;
  }

  drawIndexed(primitive, count, type, indices, offset, instances, baseVertex, firstInstance) {
    this.reserve(10);
    this.words[this.length++] = OP.DRAW_INDEXED;
    this.words[this.length++] = primitive;
    this.size(count, type, indices);
    this.wide(offset);
    this.size(instances, baseVertex, firstInstance);
  }

  drawIndirect(primitive, buffer, offset) {
    this.reserve(5);
    this.words[this.length++] = OP.DRAW_INDIRECT;
    this.words[this.length++] = primitive;
    this.words[this.length++] = buffer;
    this.wide(offset);
  }

  drawIndexedIndirect(primitive, type, indices, indexOffset, buffer, offset) {
    this.reserve(9);
    this.words[this.length++] = OP.DRAW_INDEXED_INDIRECT;
    this.size(primitive, type, indices);
    this.wide(indexOffset);
    this.words[this.length++] = buffer;
    this.wide(offset);
  }

  fillBuffer(target, offset, size, value) {
    this.open(OP.BLIT);
    this.reserve(7);
    this.words[this.length++] = OP.FILL_BUFFER;
    this.words[this.length++] = target;
    this.wide(offset);
    this.wide(size);
    this.words[this.length++] = value;
  }
}

export { MetalStream, NO_SAMPLE, NO_STAGE, OPEN_WORDS, OP, OPCODES };
