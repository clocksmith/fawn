// WebGPU names as Vulkan numbers: texture and vertex formats, and the enumerations of samplers and pipelines.
import { TEXTURE_FORMATS as FORMATS } from './texture-formats.js';

const ASPECT = Object.freeze({ COLOR: 1, DEPTH: 2, STENCIL: 4 });
const FORMAT_FEATURE = Object.freeze({
  SAMPLED: 0x1, STORAGE: 0x2, COLOR: 0x80, BLEND: 0x100, DEPTH_STENCIL: 0x200, LINEAR: 0x1000,
});
const DEPTH32_STENCIL8 = 130;

const COLOR_FORMATS = Object.freeze({
  r8unorm: 9,
  r8snorm: 10,
  r8uint: 13,
  r8sint: 14,
  rg8unorm: 16,
  rg8snorm: 17,
  rg8uint: 20,
  rg8sint: 21,
  rgba8unorm: 37,
  'rgba8unorm-srgb': 43,
  rgba8snorm: 38,
  rgba8uint: 41,
  rgba8sint: 42,
  bgra8unorm: 44,
  'bgra8unorm-srgb': 50,
  r16unorm: 70,
  r16snorm: 71,
  r16uint: 74,
  r16sint: 75,
  r16float: 76,
  rg16unorm: 77,
  rg16snorm: 78,
  rg16uint: 81,
  rg16sint: 82,
  rg16float: 83,
  rgba16unorm: 91,
  rgba16snorm: 92,
  rgba16uint: 95,
  rgba16sint: 96,
  rgba16float: 97,
  r32uint: 98,
  r32sint: 99,
  r32float: 100,
  rg32uint: 101,
  rg32sint: 102,
  rg32float: 103,
  rgba32uint: 107,
  rgba32sint: 108,
  rgba32float: 109,
  rgb10a2unorm: 64,
  rgb10a2uint: 68,
  rg11b10ufloat: 122,
  rgb9e5ufloat: 123,
});
// Runs of consecutive Vulkan formats.
const COMPRESSED_RUNS = Object.freeze([
  [133, [
    'bc1-rgba-unorm', 'bc1-rgba-unorm-srgb', 'bc2-rgba-unorm', 'bc2-rgba-unorm-srgb', 'bc3-rgba-unorm',
    'bc3-rgba-unorm-srgb', 'bc4-r-unorm', 'bc4-r-snorm', 'bc5-rg-unorm', 'bc5-rg-snorm', 'bc6h-rgb-ufloat',
    'bc6h-rgb-float', 'bc7-rgba-unorm', 'bc7-rgba-unorm-srgb',
  ]],
  [147, [
    'etc2-rgb8unorm', 'etc2-rgb8unorm-srgb', 'etc2-rgb8a1unorm', 'etc2-rgb8a1unorm-srgb', 'etc2-rgba8unorm',
    'etc2-rgba8unorm-srgb', 'eac-r11unorm', 'eac-r11snorm', 'eac-rg11unorm', 'eac-rg11snorm',
  ]],
  [157, ['4x4', '5x4', '5x5', '6x5', '6x6', '8x5', '8x6', '8x8', '10x5', '10x6', '10x8', '10x10', '12x10', '12x12']
    .flatMap(size => [`astc-${size}-unorm`, `astc-${size}-unorm-srgb`])],
]);
// WebGPU leaves the storage of some depth formats open. The first one the device can attach is used.
const DEPTH_STENCIL_CANDIDATES = Object.freeze({
  depth16unorm: [124], depth32float: [126], depth24plus: [126, 125], 'depth24plus-stencil8': [DEPTH32_STENCIL8, 129],
  'depth32float-stencil8': [DEPTH32_STENCIL8], stencil8: [127, DEPTH32_STENCIL8, 129],
});

const FIXED_FORMATS = Object.freeze({
  ...COLOR_FORMATS,
  ...Object.fromEntries(
    COMPRESSED_RUNS.flatMap(([first, names]) => names.map((name, i) => [name, first + i]))
  ),
});

/** Vulkan format by WebGPU name for one device. `supports(format, features)` asks about optimally tiled images. */
function selectFormats(supports) {
  const depthStencil = Object.entries(DEPTH_STENCIL_CANDIDATES).map(([name, candidates]) => [
    name,
    candidates.find(format => supports(format, FORMAT_FEATURE.DEPTH_STENCIL)) ?? 0,
  ]);
  return Object.freeze({ ...FIXED_FORMATS, ...Object.fromEntries(depthStencil) });
}

/** Vulkan aspect bits of a WebGPU format. */
function aspectsOf(info) {
  if (info.hasColor) return ASPECT.COLOR;
  return (info.hasDepth ? ASPECT.DEPTH : 0) | (info.hasStencil ? ASPECT.STENCIL : 0);
}

/** Vulkan aspect bits that a WebGPU aspect of this format names. */
function selectAspects(info, aspect) {
  if (aspect === 'depth-only') return ASPECT.DEPTH;
  return aspect === 'stencil-only' ? ASPECT.STENCIL : aspectsOf(info);
}

/** Bytes per block of one aspect in a buffer copy. */
function copyBlockBytes(info, aspect) {
  if (info.hasColor) return info.bytes;
  return (aspect === 'stencil-only' || !info.hasDepth ? info.stencil : info.depth).bytes;
}

const VERTEX_FORMAT = Object.freeze({
  uint8: 13,
  uint8x2: 20,
  uint8x4: 41,
  sint8: 14,
  sint8x2: 21,
  sint8x4: 42,
  unorm8: 9,
  unorm8x2: 16,
  unorm8x4: 37,
  snorm8: 10,
  snorm8x2: 17,
  snorm8x4: 38,
  uint16: 74,
  uint16x2: 81,
  uint16x4: 95,
  sint16: 75,
  sint16x2: 82,
  sint16x4: 96,
  unorm16: 70,
  unorm16x2: 77,
  unorm16x4: 91,
  snorm16: 71,
  snorm16x2: 78,
  snorm16x4: 92,
  float16: 76,
  float16x2: 83,
  float16x4: 97,
  float32: 100,
  float32x2: 103,
  float32x3: 106,
  float32x4: 109,
  uint32: 98,
  uint32x2: 101,
  uint32x3: 104,
  uint32x4: 107,
  sint32: 99,
  sint32x2: 102,
  sint32x3: 105,
  sint32x4: 108,
  'unorm10-10-10-2': 64,
  'snorm10-10-10-2': 65,
  'unorm8x4-bgra': 44,
});

const numbered = names => Object.freeze(Object.fromEntries(names.map((name, i) => [name, i])));
const COMPARE = numbered(['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always']);
const STENCIL_OPERATION = numbered([
  'keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert', 'increment-wrap',
  'decrement-wrap',
]);
const BLEND_OPERATION = numbered(['add', 'subtract', 'reverse-subtract', 'min', 'max']);
const BLEND_FACTOR = Object.freeze({
  zero: 0,
  one: 1,
  src: 2,
  'one-minus-src': 3,
  dst: 4,
  'one-minus-dst': 5,
  'src-alpha': 6,
  'one-minus-src-alpha': 7,
  'dst-alpha': 8,
  'one-minus-dst-alpha': 9,
  constant: 10,
  'one-minus-constant': 11,
  'src-alpha-saturated': 14,
  src1: 15,
  'one-minus-src1': 16,
  'src1-alpha': 17,
  'one-minus-src1-alpha': 18,
});
const TOPOLOGY = numbered(['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip']);
const CULL_MODE = numbered(['none', 'front', 'back']);
const FRONT_FACE = numbered(['ccw', 'cw']);
const FILTER = numbered(['nearest', 'linear']);
const ADDRESS_MODE = numbered(['repeat', 'mirror-repeat', 'clamp-to-edge']);
const STEP_MODE = numbered(['vertex', 'instance']);
const INDEX_TYPE = numbered(['uint16', 'uint32']);
const SWIZZLE = Object.freeze({ 0: 1, 1: 2, r: 3, g: 4, b: 5, a: 6 });
const IMAGE_TYPE = numbered(['1d', '2d', '3d']);
const VIEW_TYPE = Object.freeze({ '1d': 0, '2d': 1, '3d': 2, cube: 3, '2d-array': 5, 'cube-array': 6 });

export {
  ADDRESS_MODE, ASPECT, BLEND_FACTOR, BLEND_OPERATION, COMPARE, CULL_MODE, FILTER, FORMATS, FORMAT_FEATURE,
  FRONT_FACE, IMAGE_TYPE, INDEX_TYPE, STENCIL_OPERATION, STEP_MODE, SWIZZLE, TOPOLOGY, VERTEX_FORMAT,
  VIEW_TYPE, aspectsOf, copyBlockBytes, selectAspects, selectFormats,
};
