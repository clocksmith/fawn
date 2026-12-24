// D3D12 textures, views, samplers, storage textures and optional features, with exact values from the WebGPU spec.
import assert from 'node:assert/strict';
import { COLOR_FORMAT } from '../d3d12-formats.js';
import { TEXTURE_FORMATS } from '../texture-formats.js';
import { C, COMPUTE_PASS, bufferOf, createBuffer, createTexture, createView, readBytes, submit } from './d3d12-fixture.js';
import { KEEP, NO_BLEND, color, createSampler, depth, depthState, evaluate, pass, picture, pipeline, pixels, render, runHLSL, target, upload } from './d3d12-hlsl.js';
import { FULL_DRAW, NUMBERED } from './d3d12-render-cases.js';

const READ_ALL = Object.freeze(['r', 'g', 'b', 'a'].map((channel) => `t.SampleLevel(s, float3(0.5, 0.5, 0), 0).${channel}`));
const floats = (...values) => new Uint8Array(Float32Array.from(values).buffer);
const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual}, not ${expected}`);

async function everyFormat(driver) {
  for (const format of Object.keys(COLOR_FORMAT).filter((name) => !TEXTURE_FORMATS[name].isCompressed)) {
    const texture = createTexture(driver, format, [5, 3, 2], { usage: 0x3 }), { bytes } = texture.info;
    const data = Uint8Array.from({ length: 5 * 3 * 2 * bytes }, (_, i) => (i * 37 + 11) & 0xff);
    upload(driver, texture, data, [5, 3, 2], 5 * bytes);
    assert.equal(Buffer.compare(await pixels(driver, texture, [5, 3, 2]), data), 0, format);
  }
}

async function views(driver) {
  const layered = createTexture(driver, 'r32float', [2, 2, 12], { mipLevelCount: 2, usage: 0x7 }), sampler = createSampler(driver);
  for (let layer = 0; layer < 12; layer++) { // the value is the layer, plus 100 in the second mip
    upload(driver, layered, floats(layer, layer, layer, layer), [2, 2], 8, { z: layer });
    upload(driver, layered, floats(layer + 100), [1, 1], 4, { z: layer, mipLevel: 1 });
  }
  const one = createView(driver, layered, { dimension: '2d', baseArrayLayer: 7, arrayLayerCount: 1, baseMipLevel: 1, mipLevelCount: 1 });
  assert.deepEqual(await evaluate(driver, { view: one }, ['t.Load(int4(0, 0, 0, 0)).r']), [107], 'one mip of one layer');
  const some = createView(driver, layered, { baseArrayLayer: 3, arrayLayerCount: 4 });
  assert.deepEqual(await evaluate(driver, { view: some }, ['t.Load(int4(1, 1, 0, 0)).r', 't.Load(int4(0, 0, 3, 1)).r']), [3, 106], 'four layers');
  const directions = ['1, 0, 0', '-1, 0, 0', '0, 1, 0', '0, -1, 0', '0, 0, 1', '0, 0, -1'], cube = { sampler, type: 'TextureCubeArray<float4>' };
  const faces = (index) => directions.map((direction) => `t.SampleLevel(s, float4(${direction}, ${index}), 0).r`);
  assert.deepEqual(await evaluate(driver, { ...cube, view: createView(driver, layered, { dimension: 'cube', baseArrayLayer: 6, arrayLayerCount: 6 }) }, faces(0)), [6, 7, 8, 9, 10, 11], 'cube faces');
  assert.deepEqual(await evaluate(driver, { ...cube, view: createView(driver, layered, { dimension: 'cube-array' }) }, faces(1)), [6, 7, 8, 9, 10, 11], 'second cube');

  const gray = createTexture(driver, 'rgba8unorm', [1, 1], { usage: 0x7, viewFormats: ['rgba8unorm-srgb'] });
  upload(driver, gray, Uint8Array.of(188, 188, 188, 51), [1, 1], 4);
  const [red, , , alpha] = await evaluate(driver, { sampler, view: createView(driver, gray, { format: 'rgba8unorm-srgb' }) }, READ_ALL);
  // Direct3D allows a read to be off by half a step of the 8-bit sRGB value, measured after converting it back (3.2.3.7 of
  // the Direct3D 11.3 specification, and D3D12_SRGB_TO_FLOAT_TOLERANCE_IN_ULP).
  near((1.055 * red ** (1 / 2.4) - 0.055) * 255, 188, 0.5, 'an sRGB view of a linear texture');
  near(alpha, 0.2, 1e-6, 'alpha stays linear');
  const line = createTexture(driver, 'r32float', [3], { dimension: '1d', usage: 0x7 });
  upload(driver, line, floats(4, 5, 6), [3, 1], 12);
  assert.deepEqual(await evaluate(driver, { view: createView(driver, line, { dimension: '1d' }), type: 'Texture1D<float4>' }, ['t.Load(int2(2, 0)).r']), [6], '1D');
  const volume = createTexture(driver, 'r32float', [1, 1, 3], { dimension: '3d', usage: 0x7 });
  upload(driver, volume, floats(7, 8, 9), [1, 1, 3], 4);
  assert.deepEqual(await evaluate(driver, { view: createView(driver, volume), type: 'Texture3D<float4>' }, ['t.Load(int4(0, 0, 2, 0)).r']), [9], '3D');
}

async function samplers(driver) {
  const pair = createTexture(driver, 'r8unorm', [2, 1], { mipLevelCount: 2, usage: 0x7 }), view = createView(driver, pair);
  upload(driver, pair, Uint8Array.of(0, 255), [2, 1], 2);
  upload(driver, pair, Uint8Array.of(51), [1, 1], 1, { mipLevel: 1 });
  const read = async (options, u = 0.5, level = 0) => (await evaluate(driver, { view, sampler: createSampler(driver, options) }, [`t.SampleLevel(s, float3(${u}, 0.5, 0), ${level})${'.r'}`]))[0];
  near(await read({ magFilter: 'linear', minFilter: 'linear' }), 0.5, 1 / 128, 'linear, half way');
  assert.deepEqual([await read({ addressModeU: 'repeat' }, 1.25), await read({ addressModeU: 'mirror-repeat' }, 1.25), await read({}, 1.25), await read({}, -3)], [0, 1, 1, 0], 'address modes');
  near(await read({ lodMinClamp: 1 }, 0.9), 0.2, 1e-6, 'the smallest level of detail');
  near(await read({ lodMaxClamp: 0 }, 0.9, 1), 1, 1e-6, 'the largest level of detail');
  near(await read({ mipmapFilter: 'linear' }, 0.9, 0.5), 0.6, 1 / 64, 'between two mips');
  near(await read({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', maxAnisotropy: 99 }, 0.9, 1), 0.2, 1e-6, 'more anisotropy than the GPU has');
  const { texture: deep, view: deepView } = target(driver, [2, 2], 'depth32float');
  render(driver, pass([], { width: 2, height: 2, depthStencilAttachment: depth(deepView, { depthClearValue: 0.5 }) }));
  const compared = { view: createView(driver, deep), sampler: createSampler(driver, { compare: 'less' }), type: 'Texture2DArray<float>' };
  assert.deepEqual(await evaluate(driver, compared, [0.4, 0.5, 0.6].map((reference) => `t.SampleCmpLevelZero(s, float3(0.5, 0.5, 0), ${reference})`)), [1, 0, 0], 'reference < texel');
}

async function storageTextures(driver) {
  const fresh = createTexture(driver, 'rgba8unorm', [2, 2], { usage: 0xf }), access = 'write-only';
  runHLSL(driver, 'RWTexture2DArray<unorm float4> w : register(u0);', 'w[uint3(1, 0, 0)] = float4(1, 0.2, 0, 1);', [{ kind: 'storage-texture', access, view: createView(driver, fresh) }]);
  assert.deepEqual([...await pixels(driver, fresh)], [0, 0, 0, 0, 255, 51, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0], 'texels that no shader wrote are zero');
  const counter = createTexture(driver, 'r32uint', [1, 1, 2], { usage: 0xf }), top = createView(driver, counter, { dimension: '2d', baseArrayLayer: 1, arrayLayerCount: 1 });
  for (let i = 0; i < 3; i++) runHLSL(driver, 'RWTexture2DArray<uint> w : register(u0);', 'w[uint3(0, 0, 0)] += 5;', [{ kind: 'storage-texture', access: 'read-write', view: top }]);
  assert.deepEqual([...new Uint32Array((await pixels(driver, counter, [1, 1, 2])).buffer)], [0, 15], 'each dispatch sees the last');
  const volume = createTexture(driver, 'r32uint', [1, 1, 2], { dimension: '3d', usage: 0xf });
  runHLSL(driver, 'RWTexture3D<uint> w : register(u0);', 'w[uint3(0, 0, 1)] = 7;', [{ kind: 'storage-texture', access, view: createView(driver, volume) }]);
  assert.deepEqual([...new Uint32Array((await pixels(driver, volume, [1, 1, 2])).buffer)], [0, 7], '3D');
  const out = createBuffer(driver, 4);
  runHLSL(driver, 'RWByteAddressBuffer o : register(u0); Texture2DArray<uint> t : register(t1);', 'o.Store(0, t.Load(int4(0, 0, 0, 0)));',
    [{ kind: 'buffer', buffer: out }, { kind: 'storage-texture', access: 'read-only', view: top }]);
  assert.deepEqual([...new Uint32Array((await readBytes(driver, out, 4)).buffer)], [15], 'read-only');
}

const TEXTURE_CASES = Object.freeze([
  ['every uncompressed color format keeps its bytes', everyFormat],
  ['views: one mip and layer, arrays, cubes, sRGB, 1D and 3D', views],
  ['samplers: filters, address modes, level of detail, anisotropy and comparison', samplers],
  ['storage textures: zeroed before use, written, read and seen by the next dispatch', storageTextures],
]);

// === Optional features. d3d12-features.js offers one only when it is proven here. ===

const RED_BLOCK = Object.freeze([0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0]), BLUE_BLOCK = Object.freeze([0x1f, 0x00, 0x00, 0xf8, 0, 0, 0, 0]);

const FEATURE_CASES = Object.freeze({
  async 'timestamp-query'(driver) {
    const set = driver.createQuerySet({ label: '', type: 'timestamp', count: 8 }), out = createBuffer(driver, 320, 0x20c), { view } = target(driver, [256, 256]);
    const slow = pipeline(driver, { fragment: 'float4 main(float4 at : SV_Position) : SV_Target0 { float x = at.x; for (int i = 0; i < 400; i++) x = sin(x + at.y); return x; }' });
    const writes = (begin, end) => ({ querySet: set, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end });
    driver.writeBuffer(out, 0, new Uint8Array(320).fill(7));
    const start = performance.now();
    submit(driver, C.BEGIN_RENDER_PASS, pass([color(view)], { width: 256, height: 256, timestampWrites: writes(0, 1) }), C.SET_RENDER_PIPELINE, slow, ...FULL_DRAW, C.END_RENDER_PASS,
      C.BEGIN_COMPUTE_PASS, { ...COMPUTE_PASS, timestampWrites: writes(3, 4) }, C.END_COMPUTE_PASS, C.BEGIN_COMPUTE_PASS, { ...COMPUTE_PASS, timestampWrites: writes(-1, 6) }, C.END_COMPUTE_PASS,
      C.RESOLVE_QUERY_SET, set, 0, 8, out, 256);
    const bytes = await readBytes(driver, out, 320), elapsed = (performance.now() - start) * 1e6, times = [...new BigUint64Array(bytes.buffer, 256, 8)].map(Number);
    assert.deepEqual([...bytes.subarray(0, 256)], Array(256).fill(7));
    assert.deepEqual([times[2], times[5], times[7]], [0, 0, 0], 'unwritten queries');
    assert.ok(times[0] > 0 && times[1] > times[0], `the render pass took time: ${times}`);
    assert.ok(times[4] >= times[3] && times[3] > 0 && times[6] >= times[4], `an empty pass has times: ${times}`);
    const taken = (times[1] - times[0]) * driver.traits.timestampPeriod;
    assert.ok(taken < elapsed, `${taken} ns on the GPU within ${elapsed} ns`);
  },

  async 'indirect-first-instance'(driver) {
    const { texture, view } = target(driver, [8, 1]), state = pipeline(driver, NUMBERED), indices = bufferOf(driver, [77, 0, 1, 2, 3]);
    const args = bufferOf(driver, [4, 2, 10, 3, 4, 1, 1, 10, 6]), draw = async (...commands) => {
      render(driver, pass([color(view)], { width: 8, height: 1, buffers: [args, indices] }), C.SET_RENDER_PIPELINE, state, C.SET_INDEX_BUFFER, indices, 'uint32', 0, 20, ...commands);
      return picture(await pixels(driver, texture), 8)[0];
    };
    assert.equal(await draw(C.DRAW_INDIRECT, args, 0), '...##...');
    // A direct draw after an indirect one sets its own first vertex and instance again.
    assert.equal(await draw(C.DRAW, 4, 1, 10, 0, C.DRAW_INDEXED_INDIRECT, args, 16, C.DRAW, 4, 1, 10, 0), '#.....#.');
  },

  async 'depth-clip-control'(driver) {
    const { texture, view } = target(driver), zbuffer = target(driver, [4, 4], 'depth32float');
    const vertex = 'float4 main(uint i : SV_VertexID) : SV_Position { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 1.5, 1); }';
    for (const [unclippedDepth, expected] of [[false, '....'], [true, '####']]) {
      const state = pipeline(driver, { vertex, primitive: { unclippedDepth }, depthStencil: depthState({ depthWriteEnabled: true }) });
      render(driver, pass([color(view)], { depthStencilAttachment: depth(zbuffer.view, { depthClearValue: 0.25 }) }), C.SET_RENDER_PIPELINE, state, ...FULL_DRAW);
      assert.equal(picture(await pixels(driver, texture), 4)[0], expected);
      const [z] = new Float32Array((await pixels(driver, zbuffer.texture, [4, 4], 0, 'depth-only')).buffer);
      assert.equal(z, unclippedDepth ? 1 : 0.25, 'depth is clamped to the viewport');
    }
  },

  async 'depth32float-stencil8'(driver) {
    const { texture, view: attachment } = target(driver, [4, 4], 'depth32float-stencil8'), { view } = target(driver), count = { ...KEEP, passOp: 'increment-clamp' };
    const state = pipeline(driver, { vertex: 'float4 main(uint i : SV_VertexID) : SV_Position { return float4(i == 1 ? 3 : -1, i == 2 ? 3 : -1, 0.1, 1); }',
      depthStencil: depthState({ format: texture.format, depthWriteEnabled: true, stencilFront: count, stencilBack: count }) });
    render(driver, pass([color(view)], { depthStencilAttachment: depth(attachment, { stencilClearValue: 254 }) }), C.SET_RENDER_PIPELINE, state, C.DRAW, 3, 3, 0, 0);
    assert.deepEqual([...new Float32Array((await pixels(driver, texture, [4, 4], 0, 'depth-only')).buffer)], Array(16).fill(Math.fround(0.1)));
    assert.deepEqual([...await pixels(driver, texture, [4, 4], 0, 'stencil-only')], Array(16).fill(255));
  },

  async 'texture-compression-bc'(driver) {
    const texture = createTexture(driver, 'bc1-rgba-unorm', [4, 4], { usage: 0x7 });
    upload(driver, texture, Uint8Array.from(RED_BLOCK), [4, 4], 8);
    assert.deepEqual(await evaluate(driver, { view: createView(driver, texture), sampler: createSampler(driver) }, READ_ALL), [1, 0, 0, 1]);
  },

  async 'texture-compression-bc-sliced-3d'(driver) {
    const texture = createTexture(driver, 'bc1-rgba-unorm', [4, 4, 2], { dimension: '3d', usage: 0x7 });
    upload(driver, texture, Uint8Array.of(...RED_BLOCK, ...BLUE_BLOCK), [4, 4, 2], 8);
    const look = (z) => ['r', 'g', 'b'].map((channel) => `t.SampleLevel(s, float3(0.5, 0.5, ${z}), 0).${channel}`);
    assert.deepEqual(await evaluate(driver, { view: createView(driver, texture), sampler: createSampler(driver), type: 'Texture3D<float4>' }, [...look(0.25), ...look(0.75)]), [1, 0, 0, 0, 0, 1]);
  },

  async 'float32-filterable'(driver) {
    const texture = createTexture(driver, 'r32float', [2, 2], { usage: 0x7 }), sampler = createSampler(driver, { magFilter: 'linear', minFilter: 'linear' });
    upload(driver, texture, floats(1, 2, 3, 1000), [2, 2], 8);
    assert.equal((await evaluate(driver, { view: createView(driver, texture), sampler }, READ_ALL))[0], 251.5);
  },

  async 'float32-blendable'(driver) {
    for (const format of ['r32float', 'rg32float', 'rgba32float']) {
      const { texture, view } = target(driver, [1, 1], format), add = { operation: 'add', srcFactor: 'one', dstFactor: 'one' };
      const state = pipeline(driver, { fragment: 'float4 main() : SV_Target0 { return 1000.25; }', targets: [{ format, writeMask: 15, blend: { color: add, alpha: add } }] });
      render(driver, pass([color(view, { clearValue: [0.5, 1, 2, 3] })], { width: 1, height: 1 }), C.SET_RENDER_PIPELINE, state, ...FULL_DRAW);
      const values = [...new Float32Array((await pixels(driver, texture)).buffer)];
      assert.deepEqual(values, [1000.75, 1001.25, 1002.25, 1003.25].slice(0, values.length), format);
    }
  },

  async 'rg11b10ufloat-renderable'(driver) {
    const format = 'rg11b10ufloat', many = target(driver, [1, 1], format, { sampleCount: 4, usage: 0x14 }), { texture, view } = target(driver, [1, 1], format);
    const state = pipeline(driver, { fragment: 'float4 main() : SV_Target0 { return float4(1, 0.5, 2, 1); }', targets: [{ ...NO_BLEND, format }], multisample: { count: 4 } });
    render(driver, pass([color(many.view, { resolveTarget: view })], { width: 1, height: 1, sampleCount: 4 }), C.SET_RENDER_PIPELINE, state, ...FULL_DRAW);
    // Exponents 15, 14 and 16 with empty mantissas: 6 bits in red and green, 5 in blue.
    assert.equal(new Uint32Array((await pixels(driver, texture)).buffer)[0], ((15 << 6) | (14 << 6) << 11 | (16 << 5) << 22) >>> 0);
  },

  async 'texture-component-swizzle'(driver) {
    const texture = createTexture(driver, 'rgba8unorm', [1, 1], { usage: 0x7 });
    upload(driver, texture, Uint8Array.of(255, 0, 51, 102), [1, 1], 4);
    assert.deepEqual(await evaluate(driver, { view: createView(driver, texture, { swizzle: 'b01r' }), sampler: createSampler(driver) }, READ_ALL), [Math.fround(0.2), 0, 1, 1]);
  },
});

export { FEATURE_CASES, TEXTURE_CASES };
