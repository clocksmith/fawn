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

  /** A table range: `words` holds `count` ready-made entries starting at slot `first`. */
  range(op, first, count, words) {
    this.reserve(3 + words.length);
    this.words[this.length++] = op;
    this.words[this.length++] = first;
    this.words[this.length++] = count;
    this.words.set(words, this.length);
    this.length += words.length;
  }

  bytes(op, slot, words, count) {
    this.reserve(3 + count);
    this.words[this.length++] = op;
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

export { MetalStream, OP, OPCODES };
