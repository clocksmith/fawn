// The D3D12 driver on a real device. tests/run-d3d12-windows.ps1 builds the addon and runs this for WARP and the GPU.
//
// DOE_JS_D3D12_ADAPTERS lists `software` (WARP) and `hardware`. DOE_JS_D3D12_DEBUG=1 turns on the debug layer, and then
// any error or warning it reports fails the test. Expected values are worked out from the WebGPU spec.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COPY_CASES } from './tests/d3d12-copy-cases.js';
import { C, USAGE, bufferOf, computeSetup, createBuffer, createTexture, createView, dispatch, inPass, readBytes, readWords, submit, wgslStage,
  withDevice } from './tests/d3d12-fixture.js';
import { createWGSLModule } from './wgsl.js';

const ADAPTERS = process.platform === 'win32' ? (process.env.DOE_JS_D3D12_ADAPTERS ?? '').split(',').filter(Boolean) : [];
const DOUBLE = `@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> target_: array<u32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) { target_[id.x] = source[id.x] * 2u; }`;
const TIMEOUT = 120_000; // milliseconds for one case. GPU validation on WARP is slow.
const EMPTY_SAMPLE_MASK = 1352; // a warning. WebGPU allows a mask of zero.
const NO_BLEND = Object.freeze({ format: 'rgba8unorm', writeMask: 15, blend: null });
const PRIMITIVE = Object.freeze({ topology: 'triangle-list', stripIndexFormat: null, frontFace: 'ccw', cullMode: 'none', unclippedDepth: false });

const color = (view, rest = {}) => ({ view, depthSlice: 0, resolveTarget: null, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0], ...rest });
const pass = (colorAttachments, rest = {}) => ({ label: '', width: 4, height: 4, sampleCount: 1, colorAttachments, depthStencilAttachment: null,
  timestampWrites: null, occlusionQuerySet: null, occlusionQueries: [], bindGroups: [], buffers: [], ...rest });

/** Tight bytes of the first mip of a small color texture. */
async function pixels(driver, texture) {
  const { width, height, info } = texture, buffer = createBuffer(driver, 256 * height);
  submit(driver, C.COPY_TEXTURE_TO_BUFFER, { texture, mipLevel: 0, aspect: 'all', x: 0, y: 0, z: 0, width, height, depth: 1, buffer, offset: 0, bytesPerRow: 256, rowsPerImage: height });
  const bytes = await readBytes(driver, buffer, 256 * height);
  return Uint8Array.from(Array.from({ length: height }, (_, y) => [...bytes.subarray(y * 256, y * 256 + width * info.bytes)]).flat());
}
/** Which RGBA8 pixels have red, as rows of # and dots. */
const picture = (bytes, width) => Array.from({ length: bytes.length / 4 / width }, (_, y) => Array.from({ length: width }, (_, x) => (bytes[(y * width + x) * 4] ? '#' : '.')).join(''));

const TRIANGLE = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    if (i == 0u) { return vec4f(-1.0, -1.0, 0.0, 1.0); } if (i == 1u) { return vec4f(3.0, -1.0, 0.0, 1.0); } return vec4f(-1.0, 3.0, 0.0, 1.0); }
  @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.2, 1.0); }`;

function triangle(driver, multisample = {}) {
  const module = createWGSLModule(TRIANGLE);
  return driver.createRenderPipeline({ label: '', layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 }),
    vertex: { stage: wgslStage(module, 'vertex', 'vs'), buffers: [] }, primitive: PRIMITIVE, depthStencil: null,
    multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false, ...multisample }, fragment: { stage: wgslStage(module, 'fragment', 'fs'), targets: [NO_BLEND] } });
}

const CASES = [
  // The addon reads typed arrays through a pointer. Small ones, and views with an offset, have gone wrong in a host before.
  ['typed array views reach the addon at the right offset', async (driver) => {
    const { native } = driver, upload = createBuffer(driver, 4096, USAGE.MAP_WRITE | USAGE.COPY_SRC), large = Uint8Array.from({ length: 3000 }, (_, i) => i * 3 + 1);
    for (const [offset, length] of [[0, 3000], [0, 4], [1, 7], [5, 64], [1023, 65], [2996, 4]]) {
      const target = new Uint8Array(length + 16).fill(0xee);
      assert.equal(native.write(upload.handle, 8, large.subarray(offset, offset + length), length), 0, native.error());
      assert.equal(native.read(upload.handle, 8, target.subarray(8, 8 + length), length), 0, native.error());
      assert.deepEqual([...target], [...Array(8).fill(0xee), ...large.subarray(offset, offset + length), ...Array(8).fill(0xee)], `${length} bytes at ${offset}`);
    }
    assert.equal(native.write(upload.handle, 0, Uint8Array.of(1, 2, 3, 4), 4), 0);
    const small = new Uint8Array(4);
    native.read(upload.handle, 0, small, 4);
    assert.deepEqual([...small], [1, 2, 3, 4]);
  }],
  ['buffers: zeros, ordered writes, copies, clears and mapping', async (driver) => {
    const a = createBuffer(driver, 20), b = createBuffer(driver, 20);
    driver.writeBuffer(a, 4, Uint8Array.of(1, 2, 3, 4));
    submit(driver, C.COPY_BUFFER_TO_BUFFER, a, 4, b, 8, 4, C.CLEAR_BUFFER, a, 0, 8);
    driver.writeBuffer(a, 16, Uint8Array.of(9, 9, 9, 9));
    assert.deepEqual([...await readBytes(driver, b, 20)], [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual([...await readBytes(driver, a, 20)], [...Array(16).fill(0), 9, 9, 9, 9]);
    const large = Uint8Array.from({ length: 3 << 20 }, (_, i) => i * 7 + (i >> 8)), target = createBuffer(driver, large.length);
    driver.writeBuffer(target, 0, large);
    assert.equal(Buffer.compare(await readBytes(driver, target, large.length), large), 0);
  }],
  ['one dispatch doubles its input, and later ones see earlier results', async (driver) => {
    const source = bufferOf(driver, [1, 2, 3, 4]), target = createBuffer(driver, 16);
    const { pipeline, createGroup, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    submit(driver, ...inPass(...dispatch(pipeline, group, [4])));
    assert.deepEqual(await readWords(driver, target, 4), [2, 4, 6, 8]);
    const back = createGroup([{ buffer: target }, { buffer: source }]);
    submit(driver, ...inPass(...dispatch(pipeline, back, [4]), ...dispatch(pipeline, group, [3]), ...dispatch(pipeline, back, [2])));
    assert.deepEqual([await readWords(driver, source, 4), await readWords(driver, target, 4)], [[16, 32, 12, 16], [8, 16, 24, 8]]);
  }],
  ['dynamic offsets, ranges and an indirect dispatch', async (driver) => {
    const source = createBuffer(driver, 768), target = createBuffer(driver, 768), args = bufferOf(driver, [7, 2, 1, 1]);
    driver.writeBuffer(source, 256, new Uint8Array(Uint32Array.of(10, 20, 30).buffer));
    driver.writeBuffer(source, 512, new Uint8Array(Uint32Array.of(100, 200, 300).buffer));
    const { pipeline, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage', size: 8, isDynamic: true }, { buffer: target, size: 256, isDynamic: true }]);
    submit(driver, ...inPass(...dispatch(pipeline, group, [3], [256, 0]), C.SET_BIND_GROUP, 0, group, 2, 512, 256, C.DISPATCH_INDIRECT, args, 4));
    assert.deepEqual(await readWords(driver, target, 3), [20, 40, 0], 'the third word is outside the bound range');
    assert.deepEqual(await readWords(driver, target, 3, 256), [200, 400, 0]);
  }],
  ['a WGSL triangle, viewport, scissor and exact clears', async (driver) => {
    const pipeline = triangle(driver), texture = createTexture(driver, 'rgba8unorm', [4, 4], { usage: 0x17 }), view = createView(driver, texture);
    submit(driver, C.BEGIN_RENDER_PASS, pass([color(view, { clearValue: [0, 1, 0, 1] })]), C.SET_RENDER_PIPELINE, pipeline, C.SET_VIEWPORT, 1, 0, 3, 4, 0, 1,
      C.SET_SCISSOR_RECT, 0, 1, 3, 2, C.DRAW, 3, 1, 0, 0, C.SET_SCISSOR_RECT, 0, 0, 0, 4, C.DRAW, 3, 1, 0, 0, C.END_RENDER_PASS);
    const bytes = await pixels(driver, texture);
    assert.deepEqual(picture(bytes, 4), ['....', '.##.', '.##.', '....']);
    assert.deepEqual([...bytes.subarray(0, 4), ...bytes.subarray(20, 24)], [0, 255, 0, 255, 255, 0, 51, 255]);
    for (const [format, clearValue, Type, expected] of [['r32uint', [4294967295, 0, 0, 0], Uint32Array, [4294967295]],
      ['rg32sint', [-2147483648, 16777217, 0, 0], Int32Array, [-2147483648, 16777217]], ['rgba32float', [0.5, -2, 1e30, 0], Float32Array, [0.5, -2, Math.fround(1e30), 0]]]) {
      const exact = createTexture(driver, format, [1, 1], { usage: 0x17 });
      submit(driver, C.BEGIN_RENDER_PASS, pass([color(createView(driver, exact), { clearValue })], { width: 1, height: 1 }), C.END_RENDER_PASS);
      assert.deepEqual([...new Type((await pixels(driver, exact)).buffer)], expected, format);
    }
  }],
  ['multisampling: resolve and a partial sample mask', async (driver) => {
    const many = createTexture(driver, 'rgba8unorm', [2, 1], { sampleCount: 4, usage: 0x14 }), one = createTexture(driver, 'rgba8unorm', [2, 1], { usage: 0x17 });
    const attachment = () => color(createView(driver, many), { resolveTarget: createView(driver, one), clearValue: [0.2, 0.2, 0.2, 0.2] });
    // Two of four samples keep the clear value 51, so red is (2 * 255 + 2 * 51) / 4 = 153.
    for (const [mask, red] of [[0xffffffff, 255], [0b0101, 153], [0, 51]]) {
      submit(driver, C.BEGIN_RENDER_PASS, pass([attachment()], { width: 2, height: 1, sampleCount: 4 }), C.SET_RENDER_PIPELINE, triangle(driver, { count: 4, mask }), C.DRAW, 3, 1, 0, 0, C.END_RENDER_PASS);
      const bytes = await pixels(driver, one);
      assert.deepEqual([bytes[0], bytes[4]], [red, red], `mask ${mask}`);
    }
  }, { allowed: [EMPTY_SAMPLE_MASK] }],
  ['occlusion and timestamp queries', async (driver) => {
    const occlusion = driver.createQuerySet({ label: '', type: 'occlusion', count: 4 }), times = driver.createQuerySet({ label: '', type: 'timestamp', count: 4 });
    const texture = createTexture(driver, 'rgba8unorm', [4, 4], { usage: 0x17 }), out = createBuffer(driver, 64, USAGE.QUERY_RESOLVE | USAGE.COPY_SRC);
    submit(driver, C.BEGIN_RENDER_PASS, pass([color(createView(driver, texture))], { occlusionQuerySet: occlusion, occlusionQueries: [1, 2],
      timestampWrites: { querySet: times, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 2 } }), C.SET_RENDER_PIPELINE, triangle(driver),
      C.BEGIN_OCCLUSION_QUERY, 1, C.DRAW, 3, 1, 0, 0, C.END_OCCLUSION_QUERY, C.BEGIN_OCCLUSION_QUERY, 2, C.END_OCCLUSION_QUERY, C.END_RENDER_PASS,
      C.RESOLVE_QUERY_SET, occlusion, 0, 4, out, 0, C.RESOLVE_QUERY_SET, times, 0, 4, out, 32);
    const values = new BigUint64Array((await readBytes(driver, out, 64)).buffer);
    assert.deepEqual([values[0], values[1] !== 0n, values[2], values[3]], [0n, true, 0n, 0n]);
    assert.ok(values[4] > 0n && values[6] >= values[4], `${values[4]} then ${values[6]}`);
    assert.deepEqual([values[5], values[7]], [0n, 0n]);
  }],
  ...COPY_CASES,
];

for (const adapterType of ADAPTERS) {
  test(`${adapterType}: adapter`, { timeout: TIMEOUT }, async () => {
    await withDevice(adapterType, async (driver, { info }) => {
      console.log(JSON.stringify({ ...info, timestampPeriod: driver.traits.timestampPeriod }));
      assert.equal(info.adapterType, adapterType);
    });
  });
  for (const [name, body, options] of CASES) test(`${adapterType}: ${name}`, { timeout: TIMEOUT }, () => withDevice(adapterType, body, options));
}
if (!ADAPTERS.length) test('D3D12 on Windows', { skip: 'set DOE_JS_D3D12_ADAPTERS on Windows' }, () => {});
