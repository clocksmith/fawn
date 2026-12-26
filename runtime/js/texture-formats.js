// Backend-neutral WebGPU texture format table and the capabilities that optional features add.

const FEATURE = Object.freeze({
  BC: 'texture-compression-bc', BC_3D: 'texture-compression-bc-sliced-3d', ETC2: 'texture-compression-etc2',
  ASTC: 'texture-compression-astc', ASTC_3D: 'texture-compression-astc-sliced-3d',
  TIER1: 'texture-formats-tier1', TIER2: 'texture-formats-tier2', DEPTH32_STENCIL8: 'depth32float-stencil8',
  BGRA_STORAGE: 'bgra8unorm-storage', RG11B10_RENDER: 'rg11b10ufloat-renderable',
  FLOAT32_FILTER: 'float32-filterable', FLOAT32_BLEND: 'float32-blendable',
});

// Capability letters: R renderable, B blendable, M multisampled, S resolvable, W write-only storage,
// O read-only storage, X read-write storage, F filterable.
// Columns: name, texel bytes, sample type, render cost in bytes, render alignment, capabilities, then
// optional { feature: extra capabilities } and the feature the format itself needs.
const COLOR_ROWS = [
  ['r8unorm', 1, 'float', 1, 1, 'FRBMS', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['r8snorm', 1, 'float', 1, 1, 'F', { [FEATURE.TIER1]: 'RBMSWO' }],
  ['r8uint', 1, 'uint', 1, 1, 'RM', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['r8sint', 1, 'sint', 1, 1, 'RM', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['rg8unorm', 2, 'float', 2, 1, 'FRBMS', { [FEATURE.TIER1]: 'WO' }],
  ['rg8snorm', 2, 'float', 2, 1, 'F', { [FEATURE.TIER1]: 'RBMSWO' }],
  ['rg8uint', 2, 'uint', 2, 1, 'RM', { [FEATURE.TIER1]: 'WO' }],
  ['rg8sint', 2, 'sint', 2, 1, 'RM', { [FEATURE.TIER1]: 'WO' }],
  ['rgba8unorm', 4, 'float', 8, 1, 'FRBMSWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba8unorm-srgb', 4, 'float', 8, 1, 'FRBMS'],
  ['rgba8snorm', 4, 'float', 8, 1, 'FWO', { [FEATURE.TIER1]: 'RBMS' }],
  ['rgba8uint', 4, 'uint', 4, 1, 'RMWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba8sint', 4, 'sint', 4, 1, 'RMWO', { [FEATURE.TIER2]: 'X' }],
  ['bgra8unorm', 4, 'float', 8, 1, 'FRBMS', { [FEATURE.BGRA_STORAGE]: 'W' }],
  ['bgra8unorm-srgb', 4, 'float', 8, 1, 'FRBMS'],
  ['r16unorm', 2, 'unfilterable-float', 2, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['r16snorm', 2, 'unfilterable-float', 2, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['r16uint', 2, 'uint', 2, 2, 'RM', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['r16sint', 2, 'sint', 2, 2, 'RM', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['r16float', 2, 'float', 2, 2, 'FRBMS', { [FEATURE.TIER1]: 'WO', [FEATURE.TIER2]: 'X' }],
  ['rg16unorm', 4, 'unfilterable-float', 4, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['rg16snorm', 4, 'unfilterable-float', 4, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['rg16uint', 4, 'uint', 4, 2, 'RM', { [FEATURE.TIER1]: 'WO' }],
  ['rg16sint', 4, 'sint', 4, 2, 'RM', { [FEATURE.TIER1]: 'WO' }],
  ['rg16float', 4, 'float', 4, 2, 'FRBMS', { [FEATURE.TIER1]: 'WO' }],
  ['rgba16unorm', 8, 'unfilterable-float', 8, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['rgba16snorm', 8, 'unfilterable-float', 8, 2, 'RBMWO', undefined, FEATURE.TIER1],
  ['rgba16uint', 8, 'uint', 8, 2, 'RMWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba16sint', 8, 'sint', 8, 2, 'RMWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba16float', 8, 'float', 8, 2, 'FRBMSWO', { [FEATURE.TIER2]: 'X' }],
  ['r32uint', 4, 'uint', 4, 4, 'RWOX'],
  ['r32sint', 4, 'sint', 4, 4, 'RWOX'],
  ['r32float', 4, 'unfilterable-float', 4, 4, 'RMWOX', { [FEATURE.FLOAT32_FILTER]: 'F', [FEATURE.FLOAT32_BLEND]: 'B' }],
  ['rg32uint', 8, 'uint', 8, 4, 'RWO'],
  ['rg32sint', 8, 'sint', 8, 4, 'RWO'],
  ['rg32float', 8, 'unfilterable-float', 8, 4, 'RWO', { [FEATURE.FLOAT32_FILTER]: 'F', [FEATURE.FLOAT32_BLEND]: 'B' }],
  ['rgba32uint', 16, 'uint', 16, 4, 'RWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba32sint', 16, 'sint', 16, 4, 'RWO', { [FEATURE.TIER2]: 'X' }],
  ['rgba32float', 16, 'unfilterable-float', 16, 4, 'RWO',
    { [FEATURE.TIER2]: 'X', [FEATURE.FLOAT32_FILTER]: 'F', [FEATURE.FLOAT32_BLEND]: 'B' }],
  ['rgb10a2uint', 4, 'uint', 8, 4, 'RM', { [FEATURE.TIER1]: 'WO' }],
  ['rgb10a2unorm', 4, 'float', 8, 4, 'FRBMS', { [FEATURE.TIER1]: 'WO' }],
  ['rg11b10ufloat', 4, 'float', 8, 4, 'F', { [FEATURE.RG11B10_RENDER]: 'RBMS', [FEATURE.TIER1]: 'RBMSWO' }],
  ['rgb9e5ufloat', 4, 'float', 0, 0, 'F'],
];

// Aspect columns: bytes in a buffer copy (0 when not copyable), copy source, copy destination.
const DEPTH_STENCIL_ROWS = [
  ['stencil8', null, [1, true, true]],
  ['depth16unorm', [2, true, true], null],
  ['depth24plus', [0, false, false], null],
  ['depth24plus-stencil8', [0, false, false], [1, true, true]],
  ['depth32float', [4, true, false], null],
  ['depth32float-stencil8', [4, true, false], [1, true, true], FEATURE.DEPTH32_STENCIL8],
];

const BC_BLOCK = 4;
const COMPRESSED_ROWS = [
  ...['bc1-rgba-unorm', 'bc1-rgba-unorm-srgb', 'bc4-r-unorm', 'bc4-r-snorm'].map(name => [
    name,
    8,
    BC_BLOCK,
    BC_BLOCK,
    FEATURE.BC,
  ]),
  ...[
    'bc2-rgba-unorm',
    'bc2-rgba-unorm-srgb',
    'bc3-rgba-unorm',
    'bc3-rgba-unorm-srgb',
    'bc5-rg-unorm',
    'bc5-rg-snorm',
    'bc6h-rgb-ufloat',
    'bc6h-rgb-float',
    'bc7-rgba-unorm',
    'bc7-rgba-unorm-srgb',
  ].map(name => [name, 16, BC_BLOCK, BC_BLOCK, FEATURE.BC]),
  ...[
    'etc2-rgb8unorm',
    'etc2-rgb8unorm-srgb',
    'etc2-rgb8a1unorm',
    'etc2-rgb8a1unorm-srgb',
    'eac-r11unorm',
    'eac-r11snorm',
  ].map(name => [name, 8, BC_BLOCK, BC_BLOCK, FEATURE.ETC2]),
  ...['etc2-rgba8unorm', 'etc2-rgba8unorm-srgb', 'eac-rg11unorm', 'eac-rg11snorm'].map(name => [
    name,
    16,
    BC_BLOCK,
    BC_BLOCK,
    FEATURE.ETC2,
  ]),
  ...[
    [4, 4],
    [5, 4],
    [5, 5],
    [6, 5],
    [6, 6],
    [8, 5],
    [8, 6],
    [8, 8],
    [10, 5],
    [10, 6],
    [10, 8],
    [10, 10],
    [12, 10],
    [12, 12],
  ].flatMap(([w, h]) =>
    ['unorm', 'unorm-srgb'].map(kind => [`astc-${w}x${h}-${kind}`, 16, w, h, FEATURE.ASTC])
  ),
];

/** Channels a fragment output must supply. The name lists them: r, rg, rgb, rgba or bgra. */
const channelCount = name =>
  /^(rgba|bgra|rgb10a2)/.test(name)
    ? 4
    : name.startsWith('rgb') || name.startsWith('rg11b10')
      ? 3
      : name.startsWith('rg')
        ? 2
        : 1;

function colorFormat([name, bytes, sampleType, renderCost, renderAlignment, caps, extra = {}, feature = null]) {
  return {
    name,
    bytes,
    sampleType,
    renderCost,
    renderAlignment,
    caps,
    extra,
    feature,
    blockWidth: 1,
    blockHeight: 1,
    channels: channelCount(name),
    hasColor: true,
    hasDepth: false,
    hasStencil: false,
    depth: null,
    stencil: null,
    baseFormat: name.replace(/-srgb$/, ''),
    isCompressed: false,
    sliced3DFeature: null,
  };
}
function depthStencilFormat([name, depth, stencil, feature = null]) {
  const aspect = row => row && { bytes: row[0], copySource: row[1], copyDestination: row[2] };
  return {
    name,
    bytes: 0,
    sampleType: depth ? 'depth' : 'uint',
    renderCost: 0,
    renderAlignment: 0,
    caps: 'RM',
    extra: {},
    feature,
    blockWidth: 1,
    blockHeight: 1,
    channels: 1,
    hasColor: false,
    hasDepth: Boolean(depth),
    hasStencil: Boolean(stencil),
    depth: aspect(depth),
    stencil: aspect(stencil),
    baseFormat: name,
    isCompressed: false,
    sliced3DFeature: null,
  };
}
function compressedFormat([name, bytes, blockWidth, blockHeight, feature]) {
  const sliced3DFeature = feature === FEATURE.BC ? FEATURE.BC_3D : feature === FEATURE.ASTC ? FEATURE.ASTC_3D : null;
  return { ...colorFormat([name, bytes, 'float', 0, 0, 'F', {}, feature]), blockWidth, blockHeight, isCompressed: true,
    sliced3DFeature };
}

/** Format records by WebGPU name. */
const TEXTURE_FORMATS = Object.freeze(
  Object.fromEntries(
    [
      ...COLOR_ROWS.map(colorFormat),
      ...DEPTH_STENCIL_ROWS.map(depthStencilFormat),
      ...COMPRESSED_ROWS.map(compressedFormat),
    ].map(info => [info.name, Object.freeze(info)])
  )
);
const TEXTURE_FORMAT_NAMES = Object.freeze(new Set(Object.keys(TEXTURE_FORMATS)));

/** Capabilities of one format under a device's enabled features. */
function formatCapabilities(info, features) {
  let caps = info.caps;
  for (const [feature, extra] of Object.entries(info.extra)) if (features.has(feature)) caps += extra;
  const has = letter => caps.includes(letter);
  return Object.freeze({
    info, available: info.feature === null || features.has(info.feature),
    renderable: has('R'), blendable: has('B'), multisampled: has('M'), resolvable: has('S'), filterable: has('F'),
    storage: Object.freeze({ 'write-only': has('W'), 'read-only': has('O'), 'read-write': has('X') }),
    supports3D: info.isCompressed ? features.has(info.sliced3DFeature) : info.hasColor,
  });
}

/** Two formats may alias one texture when they differ only in sRGB encoding. */
function areViewCompatible(a, b) {
  return TEXTURE_FORMATS[a].baseFormat === TEXTURE_FORMATS[b].baseFormat;
}

/** The format one aspect of a view reads as: itself for color, one aspect for depth-stencil. */
function resolveAspectFormat(name, aspect) {
  const info = TEXTURE_FORMATS[name];
  if (aspect === 'all') return name;
  if (aspect === 'depth-only') return info.hasDepth ? (info.hasStencil ? DEPTH_ASPECT[name] : name) : undefined;
  return info.hasStencil ? 'stencil8' : undefined;
}
const DEPTH_ASPECT = Object.freeze({ 'depth24plus-stencil8': 'depth24plus', 'depth32float-stencil8': 'depth32float' });

const vertex = (kind, components, componentBytes) =>
  Object.freeze({
    kind,
    components,
    bytes: components * componentBytes,
    alignment: Math.min(4, components * componentBytes),
  });
/** Vertex formats: shader scalar kind, component count, total bytes and offset alignment. */
const VERTEX_FORMATS = Object.freeze({
  ...Object.fromEntries(
    [
      ['uint8', 'uint', 1],
      ['sint8', 'sint', 1],
      ['unorm8', 'float', 1],
      ['snorm8', 'float', 1],
      ['uint16', 'uint', 2],
      ['sint16', 'sint', 2],
      ['unorm16', 'float', 2],
      ['snorm16', 'float', 2],
      ['float16', 'float', 2],
    ].flatMap(([name, kind, bytes]) => [
      [name, vertex(kind, 1, bytes)],
      [`${name}x2`, vertex(kind, 2, bytes)],
      [`${name}x4`, vertex(kind, 4, bytes)],
    ])
  ),
  ...Object.fromEntries(
    [
      ['float32', 'float'],
      ['uint32', 'uint'],
      ['sint32', 'sint'],
    ].flatMap(([name, kind]) => [1, 2, 3, 4].map(n => [n === 1 ? name : `${name}x${n}`, vertex(kind, n, 4)]))
  ),
  'unorm10-10-10-2': vertex('float', 4, 1),
  'snorm10-10-10-2': vertex('float', 4, 1),
  'unorm8x4-bgra': vertex('float', 4, 1),
});

/** Bytes of one block of an aspect in a buffer copy. */
function copyBlockBytes(info, aspect) {
  if (info.hasColor) return info.bytes;
  return aspect === 'stencil-only' || !info.hasDepth ? info.stencil.bytes : info.depth.bytes;
}

export {
  TEXTURE_FORMATS, TEXTURE_FORMAT_NAMES, VERTEX_FORMATS, areViewCompatible,
  copyBlockBytes, formatCapabilities, resolveAspectFormat,
};
