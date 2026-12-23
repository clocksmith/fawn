// WebGPU names as Metal enumerants. metal-formats.test.js checks every value against the SDK headers.
import { TEXTURE_FORMATS } from './texture-formats.js';

const PIXEL_FORMAT = Object.freeze({
  r8unorm: 10, r8snorm: 12, r8uint: 13, r8sint: 14,
  r16unorm: 20, r16snorm: 22, r16uint: 23, r16sint: 24, r16float: 25,
  rg8unorm: 30, rg8snorm: 32, rg8uint: 33, rg8sint: 34,
  r32uint: 53, r32sint: 54, r32float: 55,
  rg16unorm: 60, rg16snorm: 62, rg16uint: 63, rg16sint: 64, rg16float: 65,
  rgba8unorm: 70, 'rgba8unorm-srgb': 71, rgba8snorm: 72, rgba8uint: 73, rgba8sint: 74,
  bgra8unorm: 80, 'bgra8unorm-srgb': 81,
  rgb10a2unorm: 90, rgb10a2uint: 91, rg11b10ufloat: 92, rgb9e5ufloat: 93,
  rg32uint: 103, rg32sint: 104, rg32float: 105,
  rgba16unorm: 110, rgba16snorm: 112, rgba16uint: 113, rgba16sint: 114, rgba16float: 115,
  rgba32uint: 123, rgba32sint: 124, rgba32float: 125,
  'bc1-rgba-unorm': 130, 'bc1-rgba-unorm-srgb': 131, 'bc2-rgba-unorm': 132, 'bc2-rgba-unorm-srgb': 133,
  'bc3-rgba-unorm': 134, 'bc3-rgba-unorm-srgb': 135, 'bc4-r-unorm': 140, 'bc4-r-snorm': 141,
  'bc5-rg-unorm': 142, 'bc5-rg-snorm': 143, 'bc6h-rgb-float': 150, 'bc6h-rgb-ufloat': 151,
  'bc7-rgba-unorm': 152, 'bc7-rgba-unorm-srgb': 153,
  'eac-r11unorm': 170, 'eac-r11snorm': 172, 'eac-rg11unorm': 174, 'eac-rg11snorm': 176,
  'etc2-rgba8unorm': 178, 'etc2-rgba8unorm-srgb': 179, 'etc2-rgb8unorm': 180, 'etc2-rgb8unorm-srgb': 181,
  'etc2-rgb8a1unorm': 182, 'etc2-rgb8a1unorm-srgb': 183,
  ...Object.fromEntries([['4x4', 0], ['5x4', 1], ['5x5', 2], ['6x5', 3], ['6x6', 4], ['8x5', 6], ['8x6', 7], ['8x8', 8],
    ['10x5', 9], ['10x6', 10], ['10x8', 11], ['10x10', 12], ['12x10', 13], ['12x12', 14]]
    .flatMap(([size, i]) => [[`astc-${size}-unorm`, 204 + i], [`astc-${size}-unorm-srgb`, 186 + i]])),
  depth16unorm: 250,
  // Apple GPUs have no 24-bit depth. WebGPU lets depth24plus be 32-bit float.
  depth24plus: 252, depth32float: 252, stencil8: 253,
  'depth24plus-stencil8': 260, 'depth32float-stencil8': 260,
});
const STENCIL_VIEW_FORMAT = 261; // reads the stencil bytes of a combined format as X32_Stencil8

const TEXTURE_TYPE = Object.freeze({ '1d': 0, '2d': 2, '2d-array': 3, '2d-multisampled': 4, cube: 5, 'cube-array': 6, '3d': 7 });
const COMPARE = Object.freeze(Object.fromEntries(['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal',
  'greater-equal', 'always'].map((name, i) => [name, i])));
const ADDRESS_MODE = Object.freeze({ 'clamp-to-edge': 0, repeat: 2, 'mirror-repeat': 3 });
const FILTER = Object.freeze({ nearest: 0, linear: 1 });
const MIP_FILTER = Object.freeze({ nearest: 1, linear: 2 });
const SWIZZLE = Object.freeze({ 0: 0, 1: 1, r: 2, g: 3, b: 4, a: 5 });

const LOAD_ACTION = Object.freeze({ discard: 0, load: 1, clear: 2 });
const STORE_ACTION = Object.freeze({ discard: 0, store: 1, resolve: 2, storeAndResolve: 3 });
const PRIMITIVE = Object.freeze({ 'point-list': 0, 'line-list': 1, 'line-strip': 2, 'triangle-list': 3, 'triangle-strip': 4 });
const TOPOLOGY_CLASS = Object.freeze({ 'point-list': 1, 'line-list': 2, 'line-strip': 2, 'triangle-list': 3, 'triangle-strip': 3 });
const CULL_MODE = Object.freeze({ none: 0, front: 1, back: 2 });
const FRONT_FACE = Object.freeze({ cw: 0, ccw: 1 });
const INDEX_TYPE = Object.freeze({ uint16: 0, uint32: 1 });
const STEP_FUNCTION = Object.freeze({ constant: 0, vertex: 1, instance: 2 });
const STENCIL_OPERATION = Object.freeze(Object.fromEntries(['keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp',
  'invert', 'increment-wrap', 'decrement-wrap'].map((name, i) => [name, i])));
const BLEND_OPERATION = Object.freeze({ add: 0, subtract: 1, 'reverse-subtract': 2, min: 3, max: 4 });
const BLEND_FACTOR = Object.freeze({ zero: 0, one: 1, src: 2, 'one-minus-src': 3, 'src-alpha': 4, 'one-minus-src-alpha': 5,
  dst: 6, 'one-minus-dst': 7, 'dst-alpha': 8, 'one-minus-dst-alpha': 9, 'src-alpha-saturated': 10, constant: 11,
  'one-minus-constant': 12, src1: 15, 'one-minus-src1': 16, 'src1-alpha': 17, 'one-minus-src1-alpha': 18 });
const VERTEX_FORMAT = Object.freeze({
  uint8x2: 1, uint8x4: 3, sint8x2: 4, sint8x4: 6, unorm8x2: 7, unorm8x4: 9, snorm8x2: 10, snorm8x4: 12,
  uint16x2: 13, uint16x4: 15, sint16x2: 16, sint16x4: 18, unorm16x2: 19, unorm16x4: 21, snorm16x2: 22, snorm16x4: 24,
  float16x2: 25, float16x4: 27, float32: 28, float32x2: 29, float32x3: 30, float32x4: 31,
  sint32: 32, sint32x2: 33, sint32x3: 34, sint32x4: 35, uint32: 36, uint32x2: 37, uint32x3: 38, uint32x4: 39,
  'snorm10-10-10-2': 40, 'unorm10-10-10-2': 41, 'unorm8x4-bgra': 42, uint8: 45, sint8: 46, unorm8: 47, snorm8: 48,
  uint16: 49, sint16: 50, unorm16: 51, snorm16: 52, float16: 53,
});

/** Bytes of one block of an aspect in a buffer copy. */
function copyBlockBytes(info, aspect) {
  if (info.hasColor) return info.bytes;
  return aspect === 'stencil-only' || !info.hasDepth ? info.stencil.bytes : info.depth.bytes;
}

export { ADDRESS_MODE, BLEND_FACTOR, BLEND_OPERATION, COMPARE, CULL_MODE, FILTER, FRONT_FACE, INDEX_TYPE, LOAD_ACTION, MIP_FILTER,
  PIXEL_FORMAT, PRIMITIVE, STENCIL_OPERATION, STENCIL_VIEW_FORMAT, STEP_FUNCTION, STORE_ACTION, SWIZZLE, TEXTURE_FORMATS,
  TEXTURE_TYPE, TOPOLOGY_CLASS, VERTEX_FORMAT, copyBlockBytes };
