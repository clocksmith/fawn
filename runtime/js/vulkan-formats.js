// WebGPU-to-Vulkan enumerations used by the JavaScript Vulkan driver.
// Texture rows: Vulkan format, bytes per texel (copyable aspect), aspects, sample type.
const COLOR = 1, DEPTH = 2, STENCIL = 4;
export const ASPECT = Object.freeze({ COLOR, DEPTH, STENCIL });

const color = (vk, bytes, sample = 'float') => ({ vk, bytes, aspects: COLOR, sample });
export const TEXTURE_FORMATS = Object.freeze({
  r8unorm: color(9, 1), r8snorm: color(10, 1), r8uint: color(13, 1, 'uint'), r8sint: color(14, 1, 'sint'),
  rg8unorm: color(16, 2), rg8snorm: color(17, 2), rg8uint: color(20, 2, 'uint'), rg8sint: color(21, 2, 'sint'),
  rgba8unorm: color(37, 4), 'rgba8unorm-srgb': color(43, 4), rgba8snorm: color(38, 4),
  rgba8uint: color(41, 4, 'uint'), rgba8sint: color(42, 4, 'sint'),
  bgra8unorm: color(44, 4), 'bgra8unorm-srgb': color(50, 4),
  rgb10a2unorm: color(64, 4), rgb10a2uint: color(68, 4, 'uint'), rg11b10ufloat: color(122, 4),
  rgb9e5ufloat: color(123, 4),
  r16uint: color(74, 2, 'uint'), r16sint: color(75, 2, 'sint'), r16float: color(76, 2),
  rg16uint: color(81, 4, 'uint'), rg16sint: color(82, 4, 'sint'), rg16float: color(83, 4),
  rgba16uint: color(95, 8, 'uint'), rgba16sint: color(96, 8, 'sint'), rgba16float: color(97, 8),
  r32uint: color(98, 4, 'uint'), r32sint: color(99, 4, 'sint'), r32float: color(100, 4, 'unfilterable-float'),
  rg32uint: color(101, 8, 'uint'), rg32sint: color(102, 8, 'sint'), rg32float: color(103, 8, 'unfilterable-float'),
  rgba32uint: color(107, 16, 'uint'), rgba32sint: color(108, 16, 'sint'),
  rgba32float: color(109, 16, 'unfilterable-float'),
  depth16unorm: { vk: 124, bytes: 2, aspects: DEPTH, sample: 'depth' },
  depth32float: { vk: 126, bytes: 4, aspects: DEPTH, sample: 'depth' },
  // Opaque WebGPU formats choose the first candidate the adapter can attach.
  depth24plus: { vk: [125, 126], bytes: 0, aspects: DEPTH, sample: 'depth' },
  'depth24plus-stencil8': { vk: [129, 130], bytes: 0, aspects: DEPTH | STENCIL, sample: 'depth' },
  'depth32float-stencil8': { vk: [130], bytes: 4, aspects: DEPTH | STENCIL, sample: 'depth' },
  stencil8: { vk: [127, 129, 130], bytes: 1, aspects: STENCIL, sample: 'uint' },
});
// Bytes copied for a single aspect of a combined depth-stencil texel.
export function aspectBytes(info, vkFormat, aspect) {
  if (info.aspects === COLOR) return info.bytes;
  if (aspect === STENCIL) return 1;
  if (vkFormat === 124) return 2;
  return vkFormat === 126 || vkFormat === 130 ? 4 : 0;
}

export const VERTEX_FORMATS = Object.freeze({
  uint8x2: [20, 2], uint8x4: [41, 4], sint8x2: [21, 2], sint8x4: [42, 4],
  unorm8x2: [16, 2], unorm8x4: [37, 4], snorm8x2: [17, 2], snorm8x4: [38, 4],
  uint16x2: [81, 4], uint16x4: [95, 8], sint16x2: [82, 4], sint16x4: [96, 8],
  unorm16x2: [77, 4], unorm16x4: [91, 8], snorm16x2: [78, 4], snorm16x4: [92, 8],
  float16x2: [83, 4], float16x4: [97, 8],
  float32: [100, 4], float32x2: [103, 8], float32x3: [106, 12], float32x4: [109, 16],
  uint32: [98, 4], uint32x2: [101, 8], uint32x3: [104, 12], uint32x4: [107, 16],
  sint32: [99, 4], sint32x2: [102, 8], sint32x3: [105, 12], sint32x4: [108, 16],
  'unorm10-10-10-2': [64, 4],
});

const table = values => Object.freeze(Object.fromEntries(values.map((name, i) => [name, i])));
export const COMPARE = table(['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal',
  'always']);
export const STENCIL_OP = table(['keep', 'zero', 'replace', 'increment-clamp', 'decrement-clamp', 'invert',
  'increment-wrap', 'decrement-wrap']);
export const BLEND_OP = table(['add', 'subtract', 'reverse-subtract', 'min', 'max']);
export const BLEND_FACTOR = Object.freeze({ zero: 0, one: 1, src: 2, 'one-minus-src': 3, dst: 4, 'one-minus-dst': 5,
  'src-alpha': 6, 'one-minus-src-alpha': 7, 'dst-alpha': 8, 'one-minus-dst-alpha': 9,
  constant: 10, 'one-minus-constant': 11, 'src-alpha-saturated': 14 });
export const TOPOLOGY = table(['point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip']);
export const CULL = table(['none', 'front', 'back']);
export const FRONT_FACE = table(['ccw', 'cw']);
export const FILTER = table(['nearest', 'linear']);
export const ADDRESS = table(['repeat', 'mirror-repeat', 'clamp-to-edge']);
export const INDEX_FORMAT = Object.freeze({ uint16: [0, 2], uint32: [1, 4] });
export const VIEW_TYPE = Object.freeze({ '1d': 0, '2d': 1, '3d': 2, cube: 3, '2d-array': 5, 'cube-array': 6 });
export const DESCRIPTOR = Object.freeze({ sampler: 0, texture: 2, 'storage-texture': 3, uniform: 6, storage: 7,
  'read-only-storage': 7, 'uniform-dynamic': 8, 'storage-dynamic': 9 });
// WebGPU visibility bits VERTEX, FRAGMENT, COMPUTE to Vulkan shader stage bits.
export function shaderStages(visibility) {
  return (visibility & 1 ? 0x1 : 0) | (visibility & 2 ? 0x10 : 0) | (visibility & 4 ? 0x20 : 0);
}
// WebGPU texture usage COPY_SRC, COPY_DST, TEXTURE_BINDING, STORAGE_BINDING, RENDER_ATTACHMENT.
export function imageUsage(usage, aspects) {
  let flags = 1 | 2; // Transfers implement zero initialization, discard and readback.
  if (usage & 4) flags |= 4;
  if (usage & 8) flags |= 8;
  if (usage & 16) flags |= aspects === COLOR ? 0x10 : 0x20;
  return flags;
}
export const FEATURE = Object.freeze({ robustBufferAccess: 1, independentBlend: 2, imageCubeArray: 4,
  sampleRateShading: 8, depthClamp: 16, depthBiasClamp: 32, fullDrawIndexUint32: 64,
  drawIndirectFirstInstance: 128, samplerAnisotropy: 256, fragmentStores: 512, vertexStores: 1024,
  storageImageExtendedFormats: 2048, robustBufferAccess2: 4096 });
export const FORMAT_FEATURE = Object.freeze({ sampled: 1, storage: 2, color: 0x80, blend: 0x100, depthStencil: 0x200,
  linear: 0x1000 });
