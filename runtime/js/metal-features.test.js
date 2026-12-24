// Timestamps, immediates and the optional features that hand-written Metal can prove. optional-features.test.js has those
// that change shaders or texture formats. Run it as metal-driver.test.js says.
import assert from 'node:assert/strict';
import { FEATURES } from './metal-features.js';
import { C, createBuffer, createSampler, createTexture, createView, readBytes, run, runMetal, submit, withDriver } from './tests/metal-fixture.js';
import { FULL, NO_BLEND, color, depth, depthState, pass, picture, pipeline, pixels, render, target } from './tests/metal-render-fixture.js';
import { SHADER_FEATURE_CASES } from './tests/shader-feature-cases.js';

const at = (texture, z = 0) => ({ texture, mipLevel: 0, aspect: 'all', x: 0, y: 0, z });
/** Sample the middle of a texture with hand-written Metal and return four floats. */
async function sample(driver, view, { type = 'texture2d<float>', where = 'float2(0.5)', filter = 'nearest' } = {}) {
  const out = createBuffer(driver, 16), sampler = createSampler(driver, { magFilter: filter, minFilter: filter });
  runMetal(driver, `device float4 *o [[buffer(0)]], ${type} t [[texture(0)]], sampler s [[sampler(0)]]) { o[0] = t.sample(s, ${where}, level(0)); }`,
    [{ kind: 'buffer', buffer: out }, { kind: 'texture', view }, { kind: 'sampler', sampler }]);
  return [...new Float32Array((await readBytes(driver, out, 16)).buffer)];
}
function upload(driver, texture, bytes, [width, height, layers = 1], bytesPerRow) {
  const rowsPerImage = height / (texture.info.blockHeight ?? 1);
  driver.writeTexture({ ...at(texture), width, height, depth: layers }, bytes, { offset: 0, bytesPerRow, rowsPerImage });
}

const PROOFS = {
  async 'timestamp-query'(driver) {
    const set = driver.createQuerySet({ label: '', type: 'timestamp', count: 8 }), out = createBuffer(driver, 320), { view } = target(driver, [256, 256]);
    const busy = createBuffer(driver, 1 << 20), empty = createTexture(driver, 'r8unorm', [4, 4]);
    const slow = pipeline(driver, { fragment: 'fragment float4 doe_f(float4 at [[position]]) { float x = at.x; for (int i = 0; i < 400; i++) x = sin(x + at.y); return x; }' });
    const writes = (begin, end) => ({ querySet: set, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end });
    driver.writeBuffer(out, 0, new Uint8Array(320).fill(7));
    const start = performance.now();
    submit(driver, C.BEGIN_RENDER_PASS, pass([color(view)], { width: 256, height: 256, timestampWrites: writes(0, 1) }), C.SET_RENDER_PIPELINE, slow, C.DRAW, 3, 1, 0, 0, C.END_RENDER_PASS,
      C.BEGIN_COMPUTE_PASS, { label: '', timestampWrites: writes(3, 4) }, C.END_COMPUTE_PASS, C.CLEAR_BUFFER, busy, 0, 1 << 20,
      C.BEGIN_COMPUTE_PASS, { label: '', timestampWrites: writes(-1, 6) }, C.END_COMPUTE_PASS, C.RESOLVE_QUERY_SET, set, 0, 8, out, 256);
    const bytes = await readBytes(driver, out, 320), elapsed = (performance.now() - start) * 1e6;
    const times = [...new BigUint64Array(bytes.buffer, 256, 8)].map(Number);
    assert.deepEqual([...bytes.subarray(0, 256)], Array(256).fill(7));
    assert.deepEqual([times[2], times[5], times[7]], [0, 0, 0], 'unwritten queries');
    assert.ok(times[0] > 0 && times[1] > times[0], `the render pass took time: ${times}`);
    assert.ok(times[4] >= times[3] && times[3] > 0 && times[6] > 0, `an empty pass has times: ${times}`);
    assert.ok(times[1] - times[0] < elapsed, `${times[1] - times[0]} ns on the GPU within ${elapsed} ns`);
    // A view that must be cleared splits the native encoder. Both times still arrive.
    const layout = driver.createBindGroupLayout({ label: '', entries: [{ binding: 0, visibility: 4, kind: 'texture' }] });
    const handle = driver.native.compute_pipeline(driver.device, driver.functions.source('kernel void doe_t(metal::texture2d<float> t [[texture(0)]]) {}', 'doe_t'), new Uint32Array(3));
    const state = { handle, workgroupSize: [1, 1, 1], usesBufferSizes: false, layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [layout], immediateSize: 0 }) };
    const groups = [createTexture(driver, 'r8unorm', [4, 4]), empty].map((texture) => driver.createBindGroup({ label: '', layout,
      entries: [{ binding: 0, buffer: null, offset: 0, size: 0, sampler: null, view: createView(driver, texture) }] }));
    submit(driver, C.BEGIN_COMPUTE_PASS, { label: '', timestampWrites: writes(2, 5) }, C.SET_COMPUTE_PIPELINE, state,
      ...groups.flatMap((group) => [C.SET_BIND_GROUP, 0, group, 0, C.DISPATCH, 1, 1, 1]), C.END_COMPUTE_PASS, C.RESOLVE_QUERY_SET, set, 2, 4, out, 0);
    const split = [...new BigUint64Array((await readBytes(driver, out, 32)).buffer)].map(Number);
    // Nothing orders the two halves, so a busy GPU now and then ends the second before it starts the first.
    assert.ok(split[0] > times[6] && split[3] > times[6], `times of a split pass: ${split} after ${times}`);
    assert.deepEqual(split.slice(1, 3), times.slice(3, 5), 'older results stay');
    // More sets than Metal has counter buffers, more passes than one of those holds, and no time missing or stale.
    const sets = Array.from({ length: 40 }, () => driver.createQuerySet({ label: '', type: 'timestamp', count: 120 }));
    const all = createBuffer(driver, 40 * 1024);
    for (let from = split[3], round = 0; round < 3; round++) {
      submit(driver, ...sets.flatMap((querySet, i) => [...Array.from({ length: 60 }, (_, k) => [C.BEGIN_COMPUTE_PASS, { label: '',
        timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * k, endOfPassWriteIndex: 2 * k + 1 } }, C.END_COMPUTE_PASS]).flat(), C.RESOLVE_QUERY_SET, querySet, 0, 120, all, i * 1024]));
      const results = new BigUint64Array((await readBytes(driver, all, 40 * 1024)).buffer), taken = [];
      for (let i = 0; i < 40; i++) taken.push(...results.subarray(i * 128, i * 128 + 120));
      assert.ok(taken.every((time) => Number(time) > from), 'every time is from this round');
      from = taken.reduce((most, time) => Math.max(most, Number(time)), 0);
    }
    // One submission with more passes than its counter buffers hold, and more encoders than one command buffer takes.
    const many = 10_000, last = driver.createQuerySet({ label: '', type: 'timestamp', count: 2 * many }), late = createBuffer(driver, 16 * many);
    submit(driver, ...Array.from({ length: many }, (_, i) => [C.BEGIN_COMPUTE_PASS, { label: '',
      timestampWrites: { querySet: last, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 } }, C.END_COMPUTE_PASS]).flat(), C.RESOLVE_QUERY_SET, last, 0, 2 * many, late, 0);
    const lateTimes = new BigUint64Array((await readBytes(driver, late, 16 * many)).buffer);
    for (let i = 0; i < 2 * many; i++) assert.ok(lateTimes[i] > 0n && (i < 2 || lateTimes[i] >= lateTimes[i - 2]), `time ${i}`);
  },

  async 'indirect-first-instance'() {}, // metal-render.test.js, "indirect draws that leave a buffer draw nothing"

  async 'depth-clip-control'(driver) {
    const { texture, view } = target(driver), zbuffer = createTexture(driver, 'depth32float', [4, 4], { usage: 0x17 }), zview = createView(driver, zbuffer);
    for (const [unclippedDepth, expected] of [[false, '....'], [true, '####']]) {
      const state = pipeline(driver, { vertex: FULL.replace('0.5, 1)', '1.5, 1)'), primitive: { unclippedDepth }, depthStencil: depthState({ depthWriteEnabled: true }) });
      render(driver, pass([color(view)], { depthStencilAttachment: depth(zview, { depthClearValue: 0.25 }) }), C.SET_RENDER_PIPELINE, state, C.DRAW, 3, 1, 0, 0);
      assert.equal(picture(await pixels(driver, texture), 4)[0], expected);
      const out = createBuffer(driver, 1024);
      submit(driver, C.COPY_TEXTURE_TO_BUFFER, { ...at(zbuffer), aspect: 'depth-only', width: 4, height: 4, depth: 1, buffer: out, offset: 0, bytesPerRow: 256, rowsPerImage: 4 });
      const [z] = new Float32Array((await readBytes(driver, out, 4)).buffer);
      assert.equal(z, unclippedDepth ? 1 : 0.25, 'depth is clamped to the viewport');
    }
  },

  async 'depth32float-stencil8'(driver) {
    const texture = createTexture(driver, 'depth32float-stencil8', [4, 4], { usage: 0x17 }), attachment = createView(driver, texture), { view } = target(driver);
    const state = pipeline(driver, { vertex: FULL.replace('0.5, 1)', '0.1, 1)'), depthStencil: depthState({ format: texture.format, depthWriteEnabled: true,
      stencilFront: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'increment-clamp' }, stencilBack: { compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'increment-clamp' } }) });
    render(driver, pass([color(view)], { depthStencilAttachment: depth(attachment, { stencilClearValue: 0x1fe }) }), C.SET_RENDER_PIPELINE, state, C.DRAW, 3, 3, 0, 0);
    const out = createBuffer(driver, 2048), copy = { ...at(texture), width: 4, height: 4, depth: 1, buffer: out, bytesPerRow: 256, rowsPerImage: 4 };
    submit(driver, C.COPY_TEXTURE_TO_BUFFER, { ...copy, aspect: 'depth-only', offset: 0 }, C.COPY_TEXTURE_TO_BUFFER, { ...copy, aspect: 'stencil-only', offset: 1024 });
    const bytes = await readBytes(driver, out, 2048);
    assert.deepEqual([...new Float32Array(bytes.buffer, 0, 4)], Array(4).fill(Math.fround(0.1)));
    assert.deepEqual([...bytes.subarray(1024, 1028)], [255, 255, 255, 255]);
  },

  async 'texture-compression-bc'(driver) {
    const texture = createTexture(driver, 'bc1-rgba-unorm', [4, 4], { usage: 0x7 });
    upload(driver, texture, Uint8Array.of(0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0), [4, 4], 8); // color 0 is red
    assert.deepEqual(await sample(driver, createView(driver, texture)), [1, 0, 0, 1]);
  },

  async 'texture-compression-bc-sliced-3d'(driver) {
    const texture = createTexture(driver, 'bc1-rgba-unorm', [4, 4, 2], { dimension: '3d', usage: 0x7 });
    upload(driver, texture, Uint8Array.of(0x00, 0xf8, 0x1f, 0x00, 0, 0, 0, 0, 0x1f, 0x00, 0x00, 0xf8, 0, 0, 0, 0), [4, 4, 2], 8);
    const volume = { type: 'texture3d<float>' }, view = createView(driver, texture);
    assert.deepEqual(await sample(driver, view, { ...volume, where: 'float3(0.5, 0.5, 0.25)' }), [1, 0, 0, 1]);
    assert.deepEqual((await sample(driver, view, { ...volume, where: 'float3(0.5, 0.5, 0.75)' })).slice(0, 3), [0, 0, 1]);
  },

  async 'texture-compression-etc2'(driver) {
    const texture = createTexture(driver, 'etc2-rgb8unorm', [4, 4], { usage: 0x7 });
    upload(driver, texture, Uint8Array.of(0xff, 0, 0, 0, 0, 0, 0, 0), [4, 4], 8); // two red halves, each texel 2 brighter
    assert.deepEqual((await sample(driver, createView(driver, texture))).map((value) => Math.round(value * 255)), [255, 2, 2, 255]);
  },

  async 'texture-compression-astc'(driver) {
    const texture = createTexture(driver, 'astc-4x4-unorm', [4, 4], { usage: 0x7 });
    upload(driver, texture, Uint8Array.of(0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff), [4, 4], 16); // one constant color
    assert.deepEqual(await sample(driver, createView(driver, texture)), [0, 1, 0, 1]);
  },

  async 'texture-compression-astc-sliced-3d'(driver) {
    const texture = createTexture(driver, 'astc-4x4-unorm', [4, 4, 2], { dimension: '3d', usage: 0x7 }), solid = [0xfc, 0xfd, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];
    upload(driver, texture, Uint8Array.of(...solid, 0xff, 0xff, 0, 0, 0, 0, 0xff, 0xff, ...solid, 0, 0, 0, 0, 0xff, 0xff, 0xff, 0xff), [4, 4, 2], 16);
    const view = createView(driver, texture), look = (z) => sample(driver, view, { type: 'texture3d<float>', where: `float3(0.5, 0.5, ${z})` });
    assert.deepEqual([await look(0.25), await look(0.75)], [[1, 0, 0, 1], [0, 0, 1, 1]]);
  },

  async 'float32-filterable'(driver) {
    const texture = createTexture(driver, 'r32float', [2, 2], { usage: 0x7 });
    upload(driver, texture, new Uint8Array(Float32Array.of(1, 2, 3, 1000).buffer), [2, 2], 8);
    assert.equal((await sample(driver, createView(driver, texture), { filter: 'linear' }))[0], 251.5);
  },

  async 'float32-blendable'(driver) {
    for (const format of ['r32float', 'rg32float', 'rgba32float']) {
      const { texture, view } = target(driver, [1, 1], format), add = { operation: 'add', srcFactor: 'one', dstFactor: 'one' };
      const state = pipeline(driver, { fragment: 'fragment float4 doe_f() { return float4(1000.25); }', targets: [{ format, writeMask: 15, blend: { color: add, alpha: add } }] });
      render(driver, pass([color(view, { clearValue: [0.5, 1, 2, 3] })], { width: 1, height: 1 }), C.SET_RENDER_PIPELINE, state, C.DRAW, 3, 1, 0, 0);
      const values = [...new Float32Array((await pixels(driver, texture)).buffer)];
      assert.deepEqual(values, [1000.75, 1001.25, 1002.25, 1003.25].slice(0, values.length), format);
    }
  },

  async 'rg11b10ufloat-renderable'(driver) {
    const format = 'rg11b10ufloat', many = createTexture(driver, format, [1, 1], { sampleCount: 4, usage: 0x14 }), { texture, view } = target(driver, [1, 1], format);
    const state = pipeline(driver, { fragment: 'fragment float4 doe_f() { return float4(1, 0.5, 2, 1); }', targets: [{ ...NO_BLEND, format }], multisample: { count: 4 } });
    render(driver, pass([color(createView(driver, many), { resolveTarget: view })], { width: 1, height: 1, sampleCount: 4 }), C.SET_RENDER_PIPELINE, state, C.DRAW, 3, 1, 0, 0);
    // Exponents 15, 14 and 16 with empty mantissas: 6 bits in red and green, 5 in blue.
    assert.equal(new Uint32Array((await pixels(driver, texture)).buffer)[0], ((15 << 6) | (14 << 6) << 11 | (16 << 5) << 22) >>> 0);
  },

  async 'texture-component-swizzle'(driver) {
    const texture = createTexture(driver, 'rgba8unorm', [1, 1], { usage: 0x7 });
    upload(driver, texture, Uint8Array.of(255, 0, 51, 102), [1, 1], 4);
    assert.deepEqual(await sample(driver, createView(driver, texture, { swizzle: 'b01r' })), [Math.fround(0.2), 0, 1, 1]);
    // Depth reads as (value, 0, 0, 1) before the swizzle, also where one call collects a channel of four texels.
    const depth = createTexture(driver, 'depth16unorm', [1, 1], { usage: 0x16 }), gathered = createBuffer(driver, 16);
    driver.writeTexture({ ...at(depth), aspect: 'depth-only', width: 1, height: 1, depth: 1 }, new Uint8Array(Uint16Array.of(65535).buffer),
      { offset: 0, bytesPerRow: 2, rowsPerImage: 1 });
    for (const [swizzle, expected] of [['rgba', [1, 0, 0, 1]], ['gggg', [0, 0, 0, 0]], ['bbbb', [0, 0, 0, 0]], ['abgr', [1, 0, 0, 1]]]) {
      const view = createView(driver, depth, { swizzle });
      assert.deepEqual(await sample(driver, view), expected, swizzle);
      runMetal(driver, `device float4 *o [[buffer(0)]], texture2d<float> t [[texture(0)]], sampler s [[sampler(0)]]) {
        o[0] = t.gather(s, float2(0.5), int2(0), component::x); }`, [{ kind: 'buffer', buffer: gathered }, { kind: 'texture', view },
        { kind: 'sampler', sampler: createSampler(driver) }]);
      assert.deepEqual([...new Float32Array((await readBytes(driver, gathered, 16)).buffer)], Array(4).fill(expected[0]), `gather ${swizzle}`);
    }
  },
};

for (const [name, body] of Object.entries(PROOFS)) run(`feature ${name}`, () => withDriver(body, [name]));

run('the adapter offers exactly the proven features', async () => {
  assert.deepEqual([...FEATURES].sort(), [...Object.keys(PROOFS), ...Object.keys(SHADER_FEATURE_CASES)].sort());
});

run('immediates reach each stage, change between draws, and reset with a bundle', async () => {
  await withDriver(async (driver) => {
    const { texture, view } = target(driver, [4, 1]);
    const layout = driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 8 });
    const state = { ...pipeline(driver, { vertex: `vertex float4 doe_v(uint i [[vertex_id]], constant float *data [[buffer(30)]]) {
        return float4((i & 1 ? 0.5 : 0) + data[32], i & 2 ? 1 : -1, 0, 1); }`,
    fragment: 'fragment float4 doe_f(constant float *data [[buffer(30)]]) { return float4(1, data[33], 0, 1); }', primitive: { topology: 'triangle-strip' } }), layout };
    const words = (...values) => new Uint32Array(Float32Array.from(values).buffer), draw = [C.DRAW, 4, 1, 0, 0];
    const bundle = { commands: [C.SET_RENDER_PIPELINE, state, C.SET_IMMEDIATES, 4, words(0.4), ...draw], bindGroups: [], buffers: [], native: null };
    render(driver, pass([color(view)], { width: 4, height: 1 }), C.SET_RENDER_PIPELINE, state, C.SET_IMMEDIATES, 0, words(-1, 0.2), ...draw,
      C.SET_IMMEDIATES, 0, words(0.5), ...draw, C.EXECUTE_BUNDLE, bundle);
    assert.deepEqual([...await pixels(driver, texture)], [255, 51, 0, 255, 0, 0, 0, 0, 255, 102, 0, 255, 255, 51, 0, 255]);
  });
});
