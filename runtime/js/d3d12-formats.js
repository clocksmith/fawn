// D3D12 and DXGI enumerants by WebGPU name. d3d12-formats.test.js checks them against the Windows headers.
import { TEXTURE_FORMATS } from './texture-formats.js';

/** Color formats as [typeless family, format]. Depth and stencil are in DEPTH_FORMAT. */
const COLOR_FORMAT = Object.freeze({
  r8unorm: [60, 61], r8snorm: [60, 63], r8uint: [60, 62], r8sint: [60, 64],
  rg8unorm: [48, 49], rg8snorm: [48, 51], rg8uint: [48, 50], rg8sint: [48, 52],
  rgba8unorm: [27, 28], 'rgba8unorm-srgb': [27, 29], rgba8snorm: [27, 31], rgba8uint: [27, 30], rgba8sint: [27, 32],
  bgra8unorm: [90, 87], 'bgra8unorm-srgb': [90, 91],
  r16unorm: [53, 56], r16snorm: [53, 58], r16uint: [53, 57], r16sint: [53, 59], r16float: [53, 54],
  rg16unorm: [33, 35], rg16snorm: [33, 37], rg16uint: [33, 36], rg16sint: [33, 38], rg16float: [33, 34],
  rgba16unorm: [9, 11], rgba16snorm: [9, 13], rgba16uint: [9, 12], rgba16sint: [9, 14], rgba16float: [9, 10],
  r32uint: [39, 42], r32sint: [39, 43], r32float: [39, 41], rg32uint: [15, 17], rg32sint: [15, 18], rg32float: [15, 16],
  rgba32uint: [1, 3], rgba32sint: [1, 4], rgba32float: [1, 2],
  rgb10a2uint: [23, 25], rgb10a2unorm: [23, 24], rg11b10ufloat: [26, 26], rgb9e5ufloat: [67, 67],
  'bc1-rgba-unorm': [70, 71], 'bc1-rgba-unorm-srgb': [70, 72], 'bc2-rgba-unorm': [73, 74], 'bc2-rgba-unorm-srgb': [73, 75],
  'bc3-rgba-unorm': [76, 77], 'bc3-rgba-unorm-srgb': [76, 78], 'bc4-r-unorm': [79, 80], 'bc4-r-snorm': [79, 81],
  'bc5-rg-unorm': [82, 83], 'bc5-rg-snorm': [82, 84], 'bc6h-rgb-ufloat': [94, 95], 'bc6h-rgb-float': [94, 96],
  'bc7-rgba-unorm': [97, 98], 'bc7-rgba-unorm-srgb': [97, 99],
});
const FORMAT = Object.freeze({ UNKNOWN: 0, RGBA8_UNORM: 28, R16_UNORM: 56, R32_FLOAT: 41, R8_UINT: 62, R32_UINT: 42, R16_UINT: 57 });
const FLOAT_STENCIL = Object.freeze({ typeless: 19, target: 20, depth: 21, stencil: 22 });
/** `depth` and `stencil` are what a shader reads each plane as. Stencil arrives in the green channel. */
const DEPTH_FORMAT = Object.freeze({
  depth16unorm: { typeless: 53, target: 55, depth: 56 }, depth32float: { typeless: 39, target: 40, depth: 41 },
  depth24plus: { typeless: 39, target: 40, depth: 41 }, stencil8: FLOAT_STENCIL,
  'depth24plus-stencil8': FLOAT_STENCIL, 'depth32float-stencil8': FLOAT_STENCIL,
});

const SHADER_DECODED = 'snorm10-10-10-2'; // DXGI has no such format, so the shader takes integers and decodes them
const VERTEX_FORMAT = Object.freeze({
  uint8: 62, uint8x2: 50, uint8x4: 30, sint8: 64, sint8x2: 52, sint8x4: 32, unorm8: 61, unorm8x2: 49, unorm8x4: 28,
  snorm8: 63, snorm8x2: 51, snorm8x4: 31, uint16: 57, uint16x2: 36, uint16x4: 12, sint16: 59, sint16x2: 38, sint16x4: 14,
  unorm16: 56, unorm16x2: 35, unorm16x4: 11, snorm16: 58, snorm16x2: 37, snorm16x4: 13, float16: 54, float16x2: 34, float16x4: 10,
  float32: 41, float32x2: 16, float32x3: 6, float32x4: 2, uint32: 42, uint32x2: 17, uint32x3: 7, uint32x4: 3,
  sint32: 43, sint32x2: 18, sint32x3: 8, sint32x4: 4, 'unorm10-10-10-2': 24, 'unorm8x4-bgra': 87, [SHADER_DECODED]: 25,
});
const INDEX_FORMAT = Object.freeze({ uint16: FORMAT.R16_UINT, uint32: FORMAT.R32_UINT });
const STRIP_CUT = Object.freeze({ uint16: 1, uint32: 2 });

const RESOURCE_DIMENSION = Object.freeze({ '1d': 2, '2d': 3, '3d': 4 });
// Only the array forms can start at a layer, so single 2D and cube views use them too.
const READ_DIMENSION = Object.freeze({ '1d': 2, '2d': 5, '2d-array': 5, '2d-multisampled': 6, '3d': 8, cube: 10, 'cube-array': 10 });
const WRITE_DIMENSION = Object.freeze({ '1d': 2, '2d': 5, '2d-array': 5, '3d': 8 });
const TARGET_DIMENSION = Object.freeze({ array: 5, multisampled: 6, volume: 8 });
const DEPTH_DIMENSION = Object.freeze({ array: 4, multisampled: 5 });

const COMPARE = Object.freeze(Object.fromEntries(['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always']
  .map((name, i) => [name, i + 1])));
const STENCIL_OPERATION = Object.freeze(Object.fromEntries(['keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert',
  'increment-wrap', 'decrement-wrap'].map((name, i) => [name, i + 1])));
const CULL_MODE = Object.freeze({ none: 1, front: 2, back: 3 });
const TOPOLOGY = Object.freeze({ 'point-list': 1, 'line-list': 2, 'line-strip': 3, 'triangle-list': 4, 'triangle-strip': 5 });
const TOPOLOGY_TYPE = Object.freeze({ 'point-list': 1, 'line-list': 2, 'line-strip': 2, 'triangle-list': 3, 'triangle-strip': 3 });
const BLEND_OPERATION = Object.freeze({ add: 1, subtract: 2, 'reverse-subtract': 3, min: 4, max: 5 });
const BLEND_FACTOR = Object.freeze({ zero: 1, one: 2, src: 3, 'one-minus-src': 4, 'src-alpha': 5, 'one-minus-src-alpha': 6,
  'dst-alpha': 7, 'one-minus-dst-alpha': 8, dst: 9, 'one-minus-dst': 10, 'src-alpha-saturated': 11, constant: 14,
  'one-minus-constant': 15, src1: 16, 'one-minus-src1': 17, 'src1-alpha': 18, 'one-minus-src1-alpha': 19 });
/** D3D12 rejects color factors in the alpha equation. There they mean the alpha of the same source. */
const ALPHA_BLEND_FACTOR = Object.freeze({ ...BLEND_FACTOR, src: 5, 'one-minus-src': 6, dst: 7, 'one-minus-dst': 8, src1: 18, 'one-minus-src1': 19 });
const ADDRESS_MODE = Object.freeze({ repeat: 1, 'mirror-repeat': 2, 'clamp-to-edge': 3 });
const FILTER = Object.freeze({ MIP_LINEAR: 1, MAG_LINEAR: 4, MIN_LINEAR: 16, ANISOTROPIC: 0x55, COMPARISON: 0x80 });
const QUERY_HEAP = Object.freeze({ occlusion: 0, timestamp: 1 });
const QUERY = Object.freeze({ occlusion: 1, timestamp: 2 }); // occlusion as yes or no
const CLEAR = Object.freeze({ DEPTH: 1, STENCIL: 2 });
const READ_ONLY = Object.freeze({ DEPTH: 1, STENCIL: 2 });

const MAPPING_BITS = 3, MAPPING_IS_SET = 1 << 12;
const COMPONENT = Object.freeze({ r: 0, g: 1, b: 2, a: 3, 0: 4, 1: 5 });
/** Shader4ComponentMapping for a WebGPU swizzle. */
function componentMapping(swizzle, isStencil = false) {
  return [...swizzle].reduce((bits, channel, i) => {
    // A stencil texel is (stencil, 0, 0, 1), and D3D12 keeps it in green.
    const source = !isStencil ? COMPONENT[channel] : channel === 'r' ? COMPONENT.g : channel === 'a' ? COMPONENT[1] : channel === '1' ? COMPONENT[1] : COMPONENT[0];
    return bits | source << (i * MAPPING_BITS);
  }, MAPPING_IS_SET);
}

/** The format of one aspect in a buffer copy. */
function copyFormat(info, aspect) {
  if (info.hasColor) return COLOR_FORMAT[info.name][1];
  if (aspect === 'stencil-only' || !info.hasDepth) return FORMAT.R8_UINT;
  return info.name === 'depth16unorm' ? FORMAT.R16_UNORM : FORMAT.R32_FLOAT;
}

const isKnownFormat = (name) => name in COLOR_FORMAT || name in DEPTH_FORMAT;
const UNSUPPORTED_FORMATS = Object.freeze(Object.keys(TEXTURE_FORMATS).filter((name) => !isKnownFormat(name)));

export { ADDRESS_MODE, ALPHA_BLEND_FACTOR, BLEND_FACTOR, BLEND_OPERATION, CLEAR, COLOR_FORMAT, COMPARE, CULL_MODE, DEPTH_DIMENSION,
  DEPTH_FORMAT, FILTER, FORMAT, INDEX_FORMAT, QUERY, QUERY_HEAP, READ_DIMENSION, READ_ONLY, RESOURCE_DIMENSION, SHADER_DECODED, STENCIL_OPERATION,
  STRIP_CUT, TARGET_DIMENSION, TOPOLOGY, TOPOLOGY_TYPE, UNSUPPORTED_FORMATS, VERTEX_FORMAT, WRITE_DIMENSION, componentMapping,
  copyFormat, isKnownFormat };
