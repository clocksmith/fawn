// Compares every Metal enumerant the driver uses with the installed SDK. Needs clang and the macOS SDK, but no GPU.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { BLEND_FACTOR, COMPARE, PIXEL_FORMAT, STENCIL_OPERATION, TEXTURE_FORMATS, VERTEX_FORMAT } from './metal-formats.js';
import { VERTEX_FORMATS } from './texture-formats.js';

// Bun ignores the `skip` option of a test, but not test.skip.
const run = process.platform === 'darwin' ? test : test.skip;
const PREFIX = { un: 'Unorm', sn: 'Snorm' };

/** The MTLPixelFormat name of a WebGPU format, derived from its spelling rather than from the table. */
function metalName(name) {
  const fixed = { rgb10a2unorm: 'RGB10A2Unorm', rgb10a2uint: 'RGB10A2Uint', rg11b10ufloat: 'RG11B10Float', rgb9e5ufloat: 'RGB9E5Float',
    'bc6h-rgb-float': 'BC6H_RGBFloat', 'bc6h-rgb-ufloat': 'BC6H_RGBUfloat', 'etc2-rgba8unorm': 'EAC_RGBA8', 'etc2-rgba8unorm-srgb': 'EAC_RGBA8_sRGB',
    'etc2-rgb8unorm': 'ETC2_RGB8', 'etc2-rgb8unorm-srgb': 'ETC2_RGB8_sRGB', 'etc2-rgb8a1unorm': 'ETC2_RGB8A1', 'etc2-rgb8a1unorm-srgb': 'ETC2_RGB8A1_sRGB',
    depth16unorm: 'Depth16Unorm', depth24plus: 'Depth32Float', depth32float: 'Depth32Float', stencil8: 'Stencil8',
    'depth24plus-stencil8': 'Depth32Float_Stencil8', 'depth32float-stencil8': 'Depth32Float_Stencil8' };
  if (fixed[name]) return fixed[name];
  let match = /^(r|rg|rgba|bgra)(8|16|32)(un|sn)?(?:orm)?(uint|sint|float)?(-srgb)?$/.exec(name);
  if (match) {
    const [, channels, bits, normal, number, srgb] = match;
    return `${channels.toUpperCase()}${bits}${normal ? PREFIX[normal] : number[0].toUpperCase() + number.slice(1)}${srgb ? '_sRGB' : ''}`;
  }
  match = /^bc(\d)-(rgba|rg|r)-(un|sn)orm(-srgb)?$/.exec(name);
  if (match && match[1] === '7') return `BC7_RGBAUnorm${match[4] ? '_sRGB' : ''}`;
  if (match) return `BC${match[1]}_${match[2].toUpperCase()}${match[4] ? '_sRGB' : ['1', '2', '3'].includes(match[1]) ? '' : PREFIX[match[3]]}`;
  match = /^eac-(r|rg)11(un|sn)orm$/.exec(name);
  if (match) return `EAC_${match[1].toUpperCase()}11${PREFIX[match[2]]}`;
  match = /^astc-(\d+x\d+)-unorm(-srgb)?$/.exec(name);
  return `ASTC_${match[1]}_${match[2] ? 'sRGB' : 'LDR'}`;
}

const VERTEX_SCALAR = { uint8: 'UChar', sint8: 'Char', unorm8: 'UChar', snorm8: 'Char', uint16: 'UShort', sint16: 'Short', unorm16: 'UShort',
  snorm16: 'Short', float16: 'Half', float32: 'Float', uint32: 'UInt', sint32: 'Int' };
function metalVertexName(name) {
  const fixed = { 'unorm10-10-10-2': 'UInt1010102Normalized', 'snorm10-10-10-2': 'Int1010102Normalized', 'unorm8x4-bgra': 'UChar4Normalized_BGRA' };
  if (fixed[name]) return fixed[name];
  const [scalar, count = ''] = name.split('x');
  return `${VERTEX_SCALAR[scalar]}${count}${scalar.includes('norm') ? 'Normalized' : ''}`;
}
const FACTOR_NAME = { zero: 'Zero', one: 'One', src: 'SourceColor', 'src-alpha': 'SourceAlpha', dst: 'DestinationColor', 'dst-alpha': 'DestinationAlpha',
  'src-alpha-saturated': 'SourceAlphaSaturated', constant: 'BlendColor', src1: 'Source1Color', 'src1-alpha': 'Source1Alpha' };
const factorName = (name) => (name.startsWith('one-minus-') ? `OneMinus${FACTOR_NAME[name.slice(10)]}` : FACTOR_NAME[name]);

run('Metal enumerants match the SDK', () => {
  assert.deepEqual(Object.keys(PIXEL_FORMAT).sort(), Object.keys(TEXTURE_FORMATS).sort());
  const camel = (name) => name.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
  assert.deepEqual(Object.keys(VERTEX_FORMAT).sort(), Object.keys(VERTEX_FORMATS).sort());
  const checks = [
    ...Object.entries(VERTEX_FORMAT).map(([name, value]) => [`MTLVertexFormat${metalVertexName(name)}`, value]),
    ...Object.entries(BLEND_FACTOR).map(([name, value]) => [`MTLBlendFactor${factorName(name)}`, value]),
    ...Object.entries(STENCIL_OPERATION).map(([name, value]) => [`MTLStencilOperation${camel(name)}`, value]),
    ...Object.entries(PIXEL_FORMAT).map(([name, value]) => [`MTLPixelFormat${metalName(name)}`, value]),
    ...Object.entries(COMPARE).map(([name, value]) => [`MTLCompareFunction${camel(name)}`, value]),
    ['MTLPixelFormatX32_Stencil8', 261], ['MTLTextureType1D', 0], ['MTLTextureType2D', 2], ['MTLTextureType2DArray', 3],
    ['MTLTextureType2DMultisample', 4], ['MTLTextureTypeCube', 5], ['MTLTextureTypeCubeArray', 6], ['MTLTextureType3D', 7],
    ['MTLSamplerAddressModeClampToEdge', 0], ['MTLSamplerAddressModeRepeat', 2], ['MTLSamplerAddressModeMirrorRepeat', 3],
    ['MTLSamplerMinMagFilterLinear', 1], ['MTLSamplerMipFilterNearest', 1], ['MTLSamplerMipFilterLinear', 2],
    ['MTLTextureSwizzleZero', 0], ['MTLTextureSwizzleOne', 1], ['MTLTextureSwizzleRed', 2], ['MTLTextureSwizzleAlpha', 5],
    ['MTLTextureUsageShaderRead', 1], ['MTLTextureUsageShaderWrite', 2], ['MTLTextureUsageRenderTarget', 4],
    ['MTLTextureUsagePixelFormatView', 16], ['MTLStorageModePrivate', 2], ['MTLStorageModeMemoryless', 3],
    ['MTLLoadActionDontCare', 0], ['MTLLoadActionLoad', 1], ['MTLLoadActionClear', 2], ['MTLStoreActionDontCare', 0], ['MTLStoreActionStore', 1],
    ['MTLStoreActionMultisampleResolve', 2], ['MTLStoreActionStoreAndMultisampleResolve', 3], ['MTLPrimitiveTypePoint', 0],
    ['MTLPrimitiveTypeLine', 1], ['MTLPrimitiveTypeLineStrip', 2], ['MTLPrimitiveTypeTriangle', 3], ['MTLPrimitiveTypeTriangleStrip', 4],
    ['MTLPrimitiveTopologyClassPoint', 1], ['MTLPrimitiveTopologyClassLine', 2], ['MTLPrimitiveTopologyClassTriangle', 3],
    ['MTLCullModeFront', 1], ['MTLCullModeBack', 2], ['MTLWindingClockwise', 0], ['MTLWindingCounterClockwise', 1],
    ['MTLIndexTypeUInt16', 0], ['MTLIndexTypeUInt32', 1], ['MTLVertexStepFunctionConstant', 0], ['MTLVertexStepFunctionPerVertex', 1],
    ['MTLVertexStepFunctionPerInstance', 2], ['MTLBlendOperationAdd', 0], ['MTLBlendOperationSubtract', 1],
    ['MTLBlendOperationReverseSubtract', 2], ['MTLBlendOperationMin', 3], ['MTLBlendOperationMax', 4], ['MTLColorWriteMaskRed', 8],
    ['MTLColorWriteMaskGreen', 4], ['MTLColorWriteMaskBlue', 2], ['MTLColorWriteMaskAlpha', 1], ['MTLDepthClipModeClamp', 1],
    ['MTLVisibilityResultModeBoolean', 1],
    ['MTLBlitOptionDepthFromDepthStencil', 1], ['MTLBlitOptionStencilFromDepthStencil', 2],
  ];
  const source = `#import <Metal/Metal.h>\n${checks.map(([name, value]) => `_Static_assert(${name} == ${value}, "${name}");`).join('\n')}\n`;
  execFileSync('clang', ['-fsyntax-only', '-x', 'objective-c', '-'], { input: source, stdio: ['pipe', 'inherit', 'pipe'] });
});
