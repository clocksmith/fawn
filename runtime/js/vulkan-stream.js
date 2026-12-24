// Writes the command records that vulkan-stream-abi.c replays. Keep the opcodes in the same order as that file.
import { ACCESS, STAGE } from './vulkan-constants.js';

const OPCODES = Object.freeze([
  'BARRIER', 'IMAGE_BARRIER', 'FILL', 'COPY_BUFFER', 'BUFFER_TO_IMAGE', 'IMAGE_TO_BUFFER', 'COPY_IMAGE',
  'CLEAR_COLOR', 'CLEAR_DEPTH_STENCIL', 'BIND_PIPELINE', 'BIND_SET', 'PUSH_CONSTANTS', 'DISPATCH',
  'DISPATCH_INDIRECT', 'BEGIN_RENDERING', 'END_RENDERING', 'VERTEX_BUFFER', 'INDEX_BUFFER', 'DRAW',
  'DRAW_INDEXED', 'DRAW_INDIRECT', 'DRAW_INDEXED_INDIRECT', 'VIEWPORT', 'SCISSOR', 'BLEND_CONSTANT',
  'STENCIL_REFERENCE', 'BEGIN_QUERY', 'END_QUERY', 'RESET_QUERIES', 'TIMESTAMP', 'COPY_QUERIES',
]);
const OP = Object.freeze(Object.fromEntries(OPCODES.map((name, i) => [name, i + 1])));

const FIRST_WORDS = 4096;
const ATTACHMENT_WORDS = 8;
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

  /** Bring a whole new image into its working layout. */
  imageBarrier(image, aspects, oldLayout) {
    this.reserve(8);
    const { words } = this;
    words[this.length++] = OP.IMAGE_BARRIER;
    words[this.length++] = STAGE.TOP;
    words[this.length++] = 0;
    words[this.length++] = STAGE.ALL_COMMANDS;
    words[this.length++] = ACCESS.MEMORY_READ | ACCESS.MEMORY_WRITE;
    words[this.length++] = oldLayout;
    words[this.length++] = image;
    words[this.length++] = aspects;
  }

  /** One buffer-image copy in either direction. Row length and image height are in texels, 0 for tightly packed. */
  copyBufferImage(
    op,
    buffer,
    offset,
    rowLength,
    imageHeight,
    image,
    aspect,
    level,
    layer,
    layers,
    x,
    y,
    z,
    width,
    height,
    depth
  ) {
    this.reserve(17);
    this.at(op, buffer, offset);
    const { words } = this;
    words[this.length++] = rowLength;
    words[this.length++] = imageHeight;
    words[this.length++] = image;
    words[this.length++] = aspect;
    words[this.length++] = level;
    words[this.length++] = layer;
    words[this.length++] = layers;
    words[this.length++] = x;
    words[this.length++] = y;
    words[this.length++] = z;
    words[this.length++] = width;
    words[this.length++] = height;
    words[this.length++] = depth;
  }

  /** One side of an image copy: image, then aspect, level, layers and origin. */
  imageRegion(image, aspect, level, layer, layers, x, y, z) {
    this.reserve(8);
    const { words } = this;
    words[this.length++] = image;
    words[this.length++] = aspect;
    words[this.length++] = level;
    words[this.length++] = layer;
    words[this.length++] = layers;
    words[this.length++] = x;
    words[this.length++] = y;
    words[this.length++] = z;
  }

  floats(op, ...values) {
    this.reserve(1 + values.length);
    this.words[this.length++] = op;
    for (const value of values) this.float(value);
  }

  /** A buffer range bound to a numbered slot. */
  range(op, slot, buffer, offset, size) {
    this.reserve(7);
    this.words[this.length++] = op;
    this.words[this.length++] = slot;
    this.words[this.length++] = buffer;
    this.wide(offset);
    this.wide(size);
  }

  indexBuffer(buffer, offset, size, type) {
    this.reserve(7);
    this.at(OP.INDEX_BUFFER, buffer, offset);
    this.wide(size);
    this.words[this.length++] = type;
  }

  /** Records made earlier in another stream. */
  append(words) {
    this.reserve(words.length);
    this.words.set(words, this.length);
    this.length += words.length;
  }

  beginRendering(width, height, { colors, depth, stencil }) {
    this.reserve(6 + (colors.length + 2) * ATTACHMENT_WORDS);
    this.five(OP.BEGIN_RENDERING, width, height, colors.length, depth ? 1 : 0, stencil ? 1 : 0);
    for (const color of colors) {
      if (color) this.attachment(color, color.clear, color.sampleType);
      else this.words.fill(0, this.length, (this.length += ATTACHMENT_WORDS));
    }
    if (depth) this.attachment({ ...depth, resolve: 0 }, [depth.clear, 0, 0, 0], 'float');
    if (stencil) this.attachment({ ...stencil, resolve: 0 }, [stencil.clear, 0, 0, 0], 'uint');
  }

  /** Clear values have the type the format reads as. */
  attachment({ view, resolve, load, store }, clear, sampleType) {
    const { words } = this;
    const isInteger = sampleType === 'uint' || sampleType === 'sint';
    words[this.length++] = view;
    words[this.length++] = resolve;
    words[this.length++] = load;
    words[this.length++] = store;
    for (let i = 0; i < 4; i++) {
      if (isInteger) words[this.length++] = clear[i];
      else this.float(clear[i]);
    }
  }

  extent(width, height, depth) {
    this.reserve(3);
    this.words[this.length++] = width;
    this.words[this.length++] = height;
    this.words[this.length++] = depth;
  }

  copyQueries(pool, first, count, buffer, offset) {
    this.three(OP.COPY_QUERIES, pool, first, count);
    this.reserve(3);
    this.words[this.length++] = buffer;
    this.wide(offset);
  }

  /** Clear one mip level of some layers to zero. */
  clearColor(image, level, layer, layers) {
    this.reserve(10);
    this.five(OP.CLEAR_COLOR, image, level, 1, layer, layers);
    this.words.fill(0, this.length, (this.length += 4));
  }

  clearDepthStencil(image, level, layer, layers, aspects) {
    this.reserve(9);
    this.five(OP.CLEAR_DEPTH_STENCIL, image, level, 1, layer, layers);
    this.words[this.length++] = aspects;
    this.words[this.length++] = 0;
    this.words[this.length++] = 0;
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
