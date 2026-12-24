// Optional WebGPU features of the D3D12 driver.
//
// A feature is reported only when the device passes its check. A new name first goes only into CHECKS, and into PROVEN once
// d3d12-hardware.test.js has passed for it on a physical GPU and on WARP. The tests ask for CANDIDATES directly.
import { COLOR_FORMAT, DEPTH_FORMAT } from './d3d12-formats.js';
import { TEXTURE_FORMATS } from './texture-formats.js';

const FEATURE = Object.freeze({ OPTIONS: 0, FORMAT_SUPPORT: 3, ADDRESS_BITS: 6, SHADER_MODEL: 7, OPTIONS1: 8, OPTIONS4: 23 });
const FORMAT_SUPPORT = Object.freeze({ TEXTURE_2D: 0x20, TEXTURE_3D: 0x40, SHADER_LOAD: 0x100, SHADER_SAMPLE: 0x200, RENDER_TARGET: 0x4000,
  BLENDABLE: 0x8000, DEPTH_STENCIL: 0x10000, MULTISAMPLE_RESOLVE: 0x40000, MULTISAMPLE_TARGET: 0x200000, WRITE_VIEW: 0x2000000 });
const FORMAT_SUPPORT2 = Object.freeze({ WRITE_VIEW_LOAD: 0x40, WRITE_VIEW_STORE: 0x80 });
const OPTIONS1_WORDS = 6, OPTIONS4_WORDS = 3, HAS_16_BIT = 2; // the word of Native16BitShaderOpsSupported
const SHADER_MODEL_16_BIT = 0x62;
const WARP_BUILD_WITH_SUBGROUPS = 26100; // WARP 10.0.20348 loses the device; the builds between are not tested
const BC_FORMATS = Object.keys(COLOR_FORMAT).filter((name) => name.startsWith('bc'));
const FLOAT32_FORMATS = Object.freeze(['r32float', 'rg32float', 'rgba32float']);
const always = () => true;
const runsSubgroups = ({ adapterType, driverVersion }) => {
  const [major, , build] = driverVersion.split('.').map(Number);
  return adapterType !== 'software' || (major === 10 && build >= WARP_BUILD_WITH_SUBGROUPS);
};

const formats = (names, ...bits) => ({ supports }) => names.every((name) => supports(COLOR_FORMAT[name][1], bits));
const { TEXTURE_2D, TEXTURE_3D, SHADER_LOAD, SHADER_SAMPLE, RENDER_TARGET, BLENDABLE, DEPTH_STENCIL, MULTISAMPLE_RESOLVE, MULTISAMPLE_TARGET,
  WRITE_VIEW } = FORMAT_SUPPORT;
const { WRITE_VIEW_LOAD, WRITE_VIEW_STORE } = FORMAT_SUPPORT2;

// What the capability letters of texture-formats.js need: format support, then its second set.
const NEEDED_BY_CAPABILITY = Object.freeze({
  F: [SHADER_SAMPLE, 0], R: [RENDER_TARGET, 0], B: [BLENDABLE, 0], M: [MULTISAMPLE_TARGET, 0], S: [MULTISAMPLE_RESOLVE, 0],
  O: [SHADER_LOAD, 0], W: [WRITE_VIEW, WRITE_VIEW_STORE], X: [WRITE_VIEW, WRITE_VIEW_LOAD | WRITE_VIEW_STORE],
});
/** Everything the shared table says a feature adds to texture formats. */
const formatFeature = (feature) => ({ supports }) => Object.values(TEXTURE_FORMATS).every(({ name, feature: own, caps, extra }) => {
  const letters = [...(own === feature ? caps : ''), ...(extra?.[feature] ?? '')];
  const needed = letters.map((letter) => NEEDED_BY_CAPABILITY[letter]);
  return !needed.length || supports(COLOR_FORMAT[name][1], [TEXTURE_2D, ...needed.map(([first]) => first)], needed.map(([, second]) => second));
});

/** Each check gets `{ info, supports(format, bits, bits2), words(feature, count, first) }`. */
const CHECKS = Object.freeze({
  'bgra8unorm-storage': formatFeature('bgra8unorm-storage'),
  'clip-distances': always,
  'depth-clip-control': always,
  'dual-source-blending': always,
  'indirect-first-instance': always,
  'primitive-index': always,
  'shader-f16': ({ words }) => words(FEATURE.OPTIONS4, OPTIONS4_WORDS)?.[HAS_16_BIT] > 0 &&
    words(FEATURE.SHADER_MODEL, 1, SHADER_MODEL_16_BIT)?.[0] >= SHADER_MODEL_16_BIT,
  subgroups: ({ words, info }) => runsSubgroups(info) && words(FEATURE.OPTIONS1, OPTIONS1_WORDS)?.[0] > 0,
  'texture-component-swizzle': always,
  'texture-formats-tier1': formatFeature('texture-formats-tier1'),
  'texture-formats-tier2': (device) => CHECKS['texture-formats-tier1'](device) && formatFeature('texture-formats-tier2')(device),
  'timestamp-query': always,
  'depth32float-stencil8': ({ supports }) => supports(DEPTH_FORMAT['depth32float-stencil8'].target, [TEXTURE_2D, DEPTH_STENCIL, MULTISAMPLE_TARGET]) &&
    supports(DEPTH_FORMAT['depth32float-stencil8'].stencil, [TEXTURE_2D, SHADER_LOAD]),
  'float32-filterable': formats(FLOAT32_FORMATS, TEXTURE_2D, SHADER_SAMPLE),
  'float32-blendable': formats(FLOAT32_FORMATS, TEXTURE_2D, RENDER_TARGET, BLENDABLE),
  'rg11b10ufloat-renderable': formats(['rg11b10ufloat'], TEXTURE_2D, RENDER_TARGET, BLENDABLE, MULTISAMPLE_TARGET, MULTISAMPLE_RESOLVE),
  'texture-compression-bc': formats(BC_FORMATS, TEXTURE_2D, SHADER_SAMPLE),
  'texture-compression-bc-sliced-3d': formats(BC_FORMATS, TEXTURE_3D, SHADER_SAMPLE),
});
const CANDIDATES = Object.freeze(Object.keys(CHECKS));
const PROVEN = Object.freeze(['bgra8unorm-storage', 'clip-distances', 'depth-clip-control', 'depth32float-stencil8', 'dual-source-blending',
  'float32-blendable', 'float32-filterable', 'indirect-first-instance', 'primitive-index', 'rg11b10ufloat-renderable', 'shader-f16', 'subgroups',
  'texture-component-swizzle', 'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'texture-formats-tier1', 'texture-formats-tier2',
  'timestamp-query']);

/** The names that the device can do, out of `names`. `info` is that of its adapter. */
function supportedFeatures(native, device, names, info) {
  const words = (feature, count, first = 0) => {
    const result = new Uint32Array(count);
    result[0] = first;
    return native.feature(device, feature, result, count) === 0 ? result : null;
  };
  const isIn = (bits, wanted) => wanted.every((bit) => (bits & bit) === bit);
  const supports = (format, bits, bits2 = []) => {
    const result = words(FEATURE.FORMAT_SUPPORT, 3, format); // the format, then two sets of bits
    return result !== null && isIn(result[1], bits) && isIn(result[2], bits2);
  };
  return names.filter((name) => CHECKS[name]({ info, supports, words }));
}

export { CANDIDATES, FEATURE, FORMAT_SUPPORT, FORMAT_SUPPORT2, PROVEN, supportedFeatures };
