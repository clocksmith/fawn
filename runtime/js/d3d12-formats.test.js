// Compares every D3D12 and DXGI enumerant the driver uses with the Windows headers. Needs no GPU: cl on Windows, in a
// Visual Studio shell, and zig's bundled headers elsewhere.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FEATURE, FORMAT_SUPPORT, FORMAT_SUPPORT2 } from './d3d12-features.js';
import * as F from './d3d12-formats.js';
import { HEAP, RESOURCE_FLAG } from './d3d12-queue.js';
import { STATE } from './d3d12-states.js';
import { VERTEX_FORMATS } from './texture-formats.js';

const COMPILER = process.platform === 'win32' ? ['cl', '/nologo', '/c', '/std:c++17', '/Foconstants.o'] : ['zig', 'c++', '-target', 'x86_64-windows-gnu', '-std=c++17', '-c', '-o', 'constants.o'];
const isMissing = Boolean(spawnSync(COMPILER[0], process.platform === 'win32' ? [] : ['version'], { stdio: 'ignore' }).error);
const run = isMissing ? test.skip : test; // Bun ignores the `skip` option

const NUMBER = { unorm: 'UNORM', snorm: 'SNORM', uint: 'UINT', sint: 'SINT', float: 'FLOAT', ufloat: 'UF16' };
const channelsOf = (letters, bits) => [...letters.toUpperCase()].map((channel) => channel + bits).join('');

/** [typeless family, format] names of a color format, derived from its spelling rather than from the table. */
function colorNames(name) {
  const fixed = { rg11b10ufloat: ['R11G11B10_FLOAT', 'R11G11B10_FLOAT'], rgb9e5ufloat: ['R9G9B9E5_SHAREDEXP', 'R9G9B9E5_SHAREDEXP'],
    rgb10a2unorm: ['R10G10B10A2_TYPELESS', 'R10G10B10A2_UNORM'], rgb10a2uint: ['R10G10B10A2_TYPELESS', 'R10G10B10A2_UINT'],
    'bc6h-rgb-ufloat': ['BC6H_TYPELESS', 'BC6H_UF16'], 'bc6h-rgb-float': ['BC6H_TYPELESS', 'BC6H_SF16'] };
  if (fixed[name]) return fixed[name];
  let match = /^bc(\d)-rgba?-(unorm|snorm)(-srgb)?$|^bc(\d)-r-(unorm|snorm)$/.exec(name);
  if (match) return [`BC${match[1] ?? match[4]}_TYPELESS`, `BC${match[1] ?? match[4]}_${NUMBER[match[2] ?? match[5]]}${match[3] ? '_SRGB' : ''}`];
  match = /^bc(5)-rg-(unorm|snorm)$/.exec(name);
  if (match) return ['BC5_TYPELESS', `BC5_${NUMBER[match[2]]}`];
  match = /^(r|rg|rgba|bgra)(8|16|32)(unorm|snorm|uint|sint|float)(-srgb)?$/.exec(name);
  const channels = channelsOf(match[1], match[2]);
  return [`${channels}_TYPELESS`, `${channels}_${NUMBER[match[3]]}${match[4] ? '_SRGB' : ''}`];
}
function vertexName(name) {
  const fixed = { 'unorm10-10-10-2': 'R10G10B10A2_UNORM', 'unorm8x4-bgra': 'B8G8R8A8_UNORM', 'snorm10-10-10-2': 'R10G10B10A2_UINT' };
  if (fixed[name]) return fixed[name];
  const [, type, bits, count = 1] = /^(unorm|snorm|uint|sint|float)(8|16|32)(?:x(\d))?$/.exec(name);
  return `${channelsOf('rgba'.slice(0, count), bits)}_${NUMBER[type]}`;
}
const FACTOR = { zero: 'ZERO', one: 'ONE', src: 'SRC_COLOR', 'one-minus-src': 'INV_SRC_COLOR', 'src-alpha': 'SRC_ALPHA', 'one-minus-src-alpha': 'INV_SRC_ALPHA',
  dst: 'DEST_COLOR', 'one-minus-dst': 'INV_DEST_COLOR', 'dst-alpha': 'DEST_ALPHA', 'one-minus-dst-alpha': 'INV_DEST_ALPHA', 'src-alpha-saturated': 'SRC_ALPHA_SAT',
  constant: 'BLEND_FACTOR', 'one-minus-constant': 'INV_BLEND_FACTOR', src1: 'SRC1_COLOR', 'one-minus-src1': 'INV_SRC1_COLOR', 'src1-alpha': 'SRC1_ALPHA',
  'one-minus-src1-alpha': 'INV_SRC1_ALPHA' };
const alphaFactor = (name) => FACTOR[name].replace('_COLOR', '_ALPHA');
const under = (name) => name.toUpperCase().replaceAll('-', '_');

const named = (prefix, table, nameOf) => Object.entries(table).map(([name, value]) => [prefix + nameOf(name), value]);
const from = (prefix, table, names) => {
  assert.deepEqual(Object.keys(table).sort(), Object.keys(names).sort(), prefix);
  return named(prefix, table, (name) => names[name]);
};

run('D3D12 enumerants match the Windows headers', () => {
  assert.deepEqual(Object.keys(F.VERTEX_FORMAT).sort(), Object.keys(VERTEX_FORMATS).sort());
  const checks = [
    ...Object.entries(F.COLOR_FORMAT).flatMap(([name, values]) => colorNames(name).map((native, i) => [`DXGI_FORMAT_${native}`, values[i]])),
    ...named('DXGI_FORMAT_', F.VERTEX_FORMAT, vertexName),
    ...from('DXGI_FORMAT_', F.FORMAT, { UNKNOWN: 'UNKNOWN', RGBA8_UNORM: 'R8G8B8A8_UNORM', R16_UNORM: 'R16_UNORM', R32_FLOAT: 'R32_FLOAT', R8_UINT: 'R8_UINT',
      R32_UINT: 'R32_UINT', R16_UINT: 'R16_UINT' }),
    ...from('DXGI_FORMAT_', F.DEPTH_FORMAT.depth16unorm, { typeless: 'R16_TYPELESS', target: 'D16_UNORM', depth: 'R16_UNORM' }),
    ...['depth32float', 'depth24plus'].flatMap((name) => from('DXGI_FORMAT_', F.DEPTH_FORMAT[name], { typeless: 'R32_TYPELESS', target: 'D32_FLOAT', depth: 'R32_FLOAT' })),
    ...['stencil8', 'depth24plus-stencil8', 'depth32float-stencil8'].flatMap((name) => from('DXGI_FORMAT_', F.DEPTH_FORMAT[name], { typeless: 'R32G8X24_TYPELESS',
      target: 'D32_FLOAT_S8X24_UINT', depth: 'R32_FLOAT_X8X24_TYPELESS', stencil: 'X32_TYPELESS_G8X24_UINT' })),
    ...from('D3D12_INDEX_BUFFER_STRIP_CUT_VALUE_', F.STRIP_CUT, { uint16: '0xFFFF', uint32: '0xFFFFFFFF' }),
    ...from('D3D12_RESOURCE_DIMENSION_', F.RESOURCE_DIMENSION, { '1d': 'TEXTURE1D', '2d': 'TEXTURE2D', '3d': 'TEXTURE3D' }),
    ...from('D3D12_SRV_DIMENSION_', F.READ_DIMENSION, { '1d': 'TEXTURE1D', '2d': 'TEXTURE2DARRAY', '2d-array': 'TEXTURE2DARRAY', '2d-multisampled': 'TEXTURE2DMS',
      '3d': 'TEXTURE3D', cube: 'TEXTURECUBEARRAY', 'cube-array': 'TEXTURECUBEARRAY' }),
    ...from('D3D12_UAV_DIMENSION_', F.WRITE_DIMENSION, { '1d': 'TEXTURE1D', '2d': 'TEXTURE2DARRAY', '2d-array': 'TEXTURE2DARRAY', '3d': 'TEXTURE3D' }),
    ...from('D3D12_RTV_DIMENSION_', F.TARGET_DIMENSION, { array: 'TEXTURE2DARRAY', multisampled: 'TEXTURE2DMS', volume: 'TEXTURE3D' }),
    ...from('D3D12_DSV_DIMENSION_', F.DEPTH_DIMENSION, { array: 'TEXTURE2DARRAY', multisampled: 'TEXTURE2DMS' }),
    ...named('D3D12_COMPARISON_FUNC_', F.COMPARE, under),
    ...from('D3D12_STENCIL_OP_', F.STENCIL_OPERATION, { keep: 'KEEP', zero: 'ZERO', replace: 'REPLACE', invert: 'INVERT', 'increment-clamp': 'INCR_SAT',
      'decrement-clamp': 'DECR_SAT', 'increment-wrap': 'INCR', 'decrement-wrap': 'DECR' }),
    ...named('D3D12_CULL_MODE_', F.CULL_MODE, under),
    ...from('D3D_PRIMITIVE_TOPOLOGY_', F.TOPOLOGY, { 'point-list': 'POINTLIST', 'line-list': 'LINELIST', 'line-strip': 'LINESTRIP', 'triangle-list': 'TRIANGLELIST', 'triangle-strip': 'TRIANGLESTRIP' }),
    ...named('D3D12_PRIMITIVE_TOPOLOGY_TYPE_', F.TOPOLOGY_TYPE, (name) => under(name.split('-')[0])),
    ...named('D3D12_BLEND_OP_', F.BLEND_OPERATION, (name) => ({ 'reverse-subtract': 'REV_SUBTRACT' })[name] ?? under(name)),
    ...from('D3D12_BLEND_', F.BLEND_FACTOR, FACTOR), ...named('D3D12_BLEND_', F.ALPHA_BLEND_FACTOR, alphaFactor),
    ...from('D3D12_TEXTURE_ADDRESS_MODE_', F.ADDRESS_MODE, { repeat: 'WRAP', 'mirror-repeat': 'MIRROR', 'clamp-to-edge': 'CLAMP' }),
    ['D3D12_FILTER_MIN_MAG_MIP_POINT', 0], ['D3D12_FILTER_MIN_MAG_POINT_MIP_LINEAR', F.FILTER.MIP_LINEAR], ['D3D12_FILTER_MIN_POINT_MAG_LINEAR_MIP_POINT', F.FILTER.MAG_LINEAR],
    ['D3D12_FILTER_MIN_LINEAR_MAG_MIP_POINT', F.FILTER.MIN_LINEAR], ['D3D12_FILTER_ANISOTROPIC', F.FILTER.ANISOTROPIC], ['D3D12_FILTER_COMPARISON_MIN_MAG_MIP_POINT', F.FILTER.COMPARISON],
    ...from('D3D12_QUERY_HEAP_TYPE_', F.QUERY_HEAP, { occlusion: 'OCCLUSION', timestamp: 'TIMESTAMP' }),
    ...from('D3D12_QUERY_TYPE_', F.QUERY, { occlusion: 'BINARY_OCCLUSION', timestamp: 'TIMESTAMP' }),
    ...named('D3D12_CLEAR_FLAG_', F.CLEAR, under), ...named('D3D12_DSV_FLAG_READ_ONLY_', F.READ_ONLY, under),
    ...from('D3D12_HEAP_TYPE_', HEAP, { DEFAULT: 'DEFAULT', UPLOAD: 'UPLOAD', READBACK: 'READBACK', CACHED: 'CUSTOM' }),
    ...from('D3D12_RESOURCE_FLAG_', RESOURCE_FLAG, { NONE: 'NONE', RENDER_TARGET: 'ALLOW_RENDER_TARGET',
      DEPTH_STENCIL: 'ALLOW_DEPTH_STENCIL', UNORDERED_ACCESS: 'ALLOW_UNORDERED_ACCESS' }),
    ...from('D3D12_FEATURE_', FEATURE, { OPTIONS: 'D3D12_OPTIONS', FORMAT_SUPPORT: 'FORMAT_SUPPORT', ADDRESS_BITS: 'GPU_VIRTUAL_ADDRESS_SUPPORT',
      SHADER_MODEL: 'SHADER_MODEL', OPTIONS1: 'D3D12_OPTIONS1', OPTIONS4: 'D3D12_OPTIONS4' }),
    ...from('D3D12_FORMAT_SUPPORT1_', FORMAT_SUPPORT, { TEXTURE_2D: 'TEXTURE2D', TEXTURE_3D: 'TEXTURE3D', SHADER_LOAD: 'SHADER_LOAD', SHADER_SAMPLE: 'SHADER_SAMPLE',
      RENDER_TARGET: 'RENDER_TARGET', BLENDABLE: 'BLENDABLE', DEPTH_STENCIL: 'DEPTH_STENCIL', MULTISAMPLE_RESOLVE: 'MULTISAMPLE_RESOLVE',
      MULTISAMPLE_TARGET: 'MULTISAMPLE_RENDERTARGET', WRITE_VIEW: 'TYPED_UNORDERED_ACCESS_VIEW' }),
    ...from('D3D12_FORMAT_SUPPORT2_', FORMAT_SUPPORT2, { WRITE_VIEW_LOAD: 'UAV_TYPED_LOAD', WRITE_VIEW_STORE: 'UAV_TYPED_STORE' }),
    ...from('D3D12_RESOURCE_STATE_', STATE, { COMMON: 'COMMON', VERTEX_AND_CONSTANT: 'VERTEX_AND_CONSTANT_BUFFER', INDEX: 'INDEX_BUFFER', RENDER_TARGET: 'RENDER_TARGET',
      UNORDERED_ACCESS: 'UNORDERED_ACCESS', DEPTH_WRITE: 'DEPTH_WRITE', DEPTH_READ: 'DEPTH_READ', NON_PIXEL_READ: 'NON_PIXEL_SHADER_RESOURCE',
      PIXEL_READ: 'PIXEL_SHADER_RESOURCE', INDIRECT: 'INDIRECT_ARGUMENT', COPY_TARGET: 'COPY_DEST', COPY_SOURCE: 'COPY_SOURCE', RESOLVE_TARGET: 'RESOLVE_DEST', RESOLVE_SOURCE: 'RESOLVE_SOURCE' }),
  ];
  const mappings = [['rgba', false, [0, 1, 2, 3]], ['bgr1', false, [2, 1, 0, 5]], ['a0r1', false, [3, 4, 0, 5]], ['rgba', true, [1, 4, 4, 5]], ['1a0r', true, [5, 5, 4, 1]]];
  const lines = [
    ...checks.map(([name, value]) => `static_assert(static_cast<unsigned long long>(${name}) == ${value}ull, "${name} is not ${value}");`),
    ...mappings.map(([swizzle, isStencil, order]) => `static_assert(D3D12_ENCODE_SHADER_4_COMPONENT_MAPPING(${order}) == ${F.componentMapping(swizzle, isStencil)}, "${swizzle}");`),
  ];
  const folder = mkdtempSync(join(tmpdir(), 'doe-d3d12-')), file = join(folder, 'constants.cpp');
  try {
    writeFileSync(file, `#include <d3d12.h>\n#include <dxgi1_6.h>\n${lines.join('\n')}\n`);
    const { status, stdout, stderr } = spawnSync(COMPILER[0], [...COMPILER.slice(1), file], { encoding: 'utf8', cwd: folder });
    assert.equal(status, 0, (stdout + stderr).slice(0, 4000));
  } finally {
    for (const name of ['constants.cpp', 'constants.o']) rmSync(join(folder, name), { force: true });
    rmdirSync(folder);
  }
  assert.ok(checks.length > 200, `${checks.length} constants`);
});
