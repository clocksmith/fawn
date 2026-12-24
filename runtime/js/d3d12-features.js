// Optional WebGPU features of the D3D12 driver.
//
// A feature is reported only when it is in PROVEN and the device passes its check. Add a name to PROVEN once
// d3d12-hardware.test.js has passed for it on a physical GPU and on WARP. The tests ask for CANDIDATES directly.
import { COLOR_FORMAT, DEPTH_FORMAT } from './d3d12-formats.js';

const FEATURE = Object.freeze({ OPTIONS: 0, FORMAT_SUPPORT: 3, SHADER_MODEL: 7, OPTIONS1: 8 });
const FORMAT_SUPPORT = Object.freeze({ TEXTURE_2D: 0x20, TEXTURE_3D: 0x40, SHADER_LOAD: 0x100, SHADER_SAMPLE: 0x200, RENDER_TARGET: 0x4000,
  BLENDABLE: 0x8000, DEPTH_STENCIL: 0x10000, MULTISAMPLE_RESOLVE: 0x40000, MULTISAMPLE_TARGET: 0x200000 });
const BC_FORMATS = Object.keys(COLOR_FORMAT).filter((name) => name.startsWith('bc'));
const FLOAT32_FORMATS = Object.freeze(['r32float', 'rg32float', 'rgba32float']);
const always = () => true;

const formats = (names, ...bits) => (supports) => names.every((name) => supports(COLOR_FORMAT[name][1], bits));
const { TEXTURE_2D, TEXTURE_3D, SHADER_LOAD, SHADER_SAMPLE, RENDER_TARGET, BLENDABLE, DEPTH_STENCIL, MULTISAMPLE_RESOLVE, MULTISAMPLE_TARGET } = FORMAT_SUPPORT;

/** Each check gets `supports(format, bits)`. */
const CHECKS = Object.freeze({
  'depth-clip-control': always,
  'indirect-first-instance': always,
  'texture-component-swizzle': always,
  'timestamp-query': always,
  'depth32float-stencil8': (supports) => supports(DEPTH_FORMAT['depth32float-stencil8'].target, [TEXTURE_2D, DEPTH_STENCIL, MULTISAMPLE_TARGET]) &&
    supports(DEPTH_FORMAT['depth32float-stencil8'].stencil, [TEXTURE_2D, SHADER_LOAD]),
  'float32-filterable': formats(FLOAT32_FORMATS, TEXTURE_2D, SHADER_SAMPLE),
  'float32-blendable': formats(FLOAT32_FORMATS, TEXTURE_2D, RENDER_TARGET, BLENDABLE),
  'rg11b10ufloat-renderable': formats(['rg11b10ufloat'], TEXTURE_2D, RENDER_TARGET, BLENDABLE, MULTISAMPLE_TARGET, MULTISAMPLE_RESOLVE),
  'texture-compression-bc': formats(BC_FORMATS, TEXTURE_2D, SHADER_SAMPLE),
  'texture-compression-bc-sliced-3d': formats(BC_FORMATS, TEXTURE_3D, SHADER_SAMPLE),
});
const CANDIDATES = Object.freeze(Object.keys(CHECKS));
const PROVEN = Object.freeze(['depth-clip-control', 'depth32float-stencil8', 'float32-blendable', 'float32-filterable', 'indirect-first-instance',
  'rg11b10ufloat-renderable', 'texture-component-swizzle', 'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'timestamp-query']);

/** The names that the device can do, out of `names`. */
function supportedFeatures(native, device, names) {
  const supports = (format, bits) => {
    const words = Uint32Array.of(format, 0, 0); // format, then two sets of bits
    const wanted = bits.reduce((all, bit) => all | bit, 0);
    return native.feature(device, FEATURE.FORMAT_SUPPORT, words, words.length) === 0 && (words[1] & wanted) === wanted;
  };
  return names.filter((name) => CHECKS[name](supports));
}

export { CANDIDATES, FEATURE, FORMAT_SUPPORT, PROVEN, supportedFeatures };
