// Compares every Metal enumerant the driver uses with the installed SDK. Needs clang and the macOS SDK, but no GPU.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { COMPARE, PIXEL_FORMAT, TEXTURE_FORMATS } from './metal-formats.js';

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

test('Metal enumerants match the SDK', { skip: process.platform !== 'darwin' }, () => {
  assert.deepEqual(Object.keys(PIXEL_FORMAT).sort(), Object.keys(TEXTURE_FORMATS).sort());
  const camel = (name) => name.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('');
  const checks = [
    ...Object.entries(PIXEL_FORMAT).map(([name, value]) => [`MTLPixelFormat${metalName(name)}`, value]),
    ...Object.entries(COMPARE).map(([name, value]) => [`MTLCompareFunction${camel(name)}`, value]),
    ['MTLPixelFormatX32_Stencil8', 261], ['MTLTextureType1D', 0], ['MTLTextureType2D', 2], ['MTLTextureType2DArray', 3],
    ['MTLTextureType2DMultisample', 4], ['MTLTextureTypeCube', 5], ['MTLTextureTypeCubeArray', 6], ['MTLTextureType3D', 7],
    ['MTLSamplerAddressModeClampToEdge', 0], ['MTLSamplerAddressModeRepeat', 2], ['MTLSamplerAddressModeMirrorRepeat', 3],
    ['MTLSamplerMinMagFilterLinear', 1], ['MTLSamplerMipFilterNearest', 1], ['MTLSamplerMipFilterLinear', 2],
    ['MTLTextureSwizzleZero', 0], ['MTLTextureSwizzleOne', 1], ['MTLTextureSwizzleRed', 2], ['MTLTextureSwizzleAlpha', 5],
    ['MTLTextureUsageShaderRead', 1], ['MTLTextureUsageShaderWrite', 2], ['MTLTextureUsageRenderTarget', 4],
    ['MTLTextureUsagePixelFormatView', 16], ['MTLStorageModePrivate', 2], ['MTLStorageModeMemoryless', 3],
    ['MTLBlitOptionDepthFromDepthStencil', 1], ['MTLBlitOptionStencilFromDepthStencil', 2],
  ];
  const source = `#import <Metal/Metal.h>\n${checks.map(([name, value]) => `_Static_assert(${name} == ${value}, "${name}");`).join('\n')}\n`;
  execFileSync('clang', ['-fsyntax-only', '-x', 'objective-c', '-'], { input: source, stdio: ['pipe', 'inherit', 'pipe'] });
});
