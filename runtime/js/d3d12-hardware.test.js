// The D3D12 driver on a real device. tests/run-d3d12-windows.ps1 builds the addon and runs this for WARP and the GPU.
//
// DOE_JS_D3D12_ADAPTERS lists `software` (WARP) and `hardware`. DOE_JS_D3D12_DEBUG=1 turns on the debug layer, and then
// any error or warning it reports fails the test. Expected values are worked out from the WebGPU spec.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAdapter } from './d3d12-adapter.js';
import { CANDIDATES, PROVEN, supportedFeatures } from './d3d12-features.js';
import { COPY_CASES } from './tests/d3d12-copy-cases.js';
import { C, USAGE, bufferOf, computeSetup, createBuffer, createTexture, createView, debugMessages, dispatch, inPass, readBytes, readWords, submit,
  wgslStage, withDevice } from './tests/d3d12-fixture.js';
import { NO_BLEND, PRIMITIVE, color, pass, picture, pixels } from './tests/d3d12-hlsl.js';
import { RENDER_CASES } from './tests/d3d12-render-cases.js';
import { FEATURE_CASES, TEXTURE_CASES } from './tests/d3d12-texture-cases.js';
import { WORKGROUP_CASES } from './tests/d3d12-workgroup-cases.js';
import { SHADER_FEATURE_CASES } from './tests/shader-feature-cases.js';
import { createGPUObject } from './gpu-adapter.js';
import { ShaderCache } from './native-shader-cache.js';
import { createWGSLModule } from './wgsl.js';

const ADAPTERS = process.platform === 'win32' ? (process.env.DOE_JS_D3D12_ADAPTERS ?? '').split(',').filter(Boolean) : [];
const DOUBLE = `@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> target_: array<u32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) { target_[id.x] = source[id.x] * 2u; }`;
const TIMEOUT = 120_000; // milliseconds for one case. GPU validation on WARP is slow.
const TRIANGLE = `@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    if (i == 0u) { return vec4f(-1.0, -1.0, 0.0, 1.0); } if (i == 1u) { return vec4f(3.0, -1.0, 0.0, 1.0); } return vec4f(-1.0, 3.0, 0.0, 1.0); }
  @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 0.2, 1.0); }`;

function triangle(driver) {
  const module = createWGSLModule(TRIANGLE);
  return driver.createRenderPipeline({ label: '', layout: driver.createPipelineLayout({ label: '', bindGroupLayouts: [], immediateSize: 0 }),
    vertex: { stage: wgslStage(module, 'vertex', 'vs'), buffers: [] }, primitive: PRIMITIVE, depthStencil: null,
    multisample: { count: 1, mask: 0xffffffff, alphaToCoverageEnabled: false }, fragment: { stage: wgslStage(module, 'fragment', 'fs'), targets: [NO_BLEND] } });
}

/**
 * The numbers of the subgroups must not depend on which one runs first. D3D12 has none, so the shader makes them, also when
 * its own workgroup memory leaves 4 bytes for that.
 */
async function numbersSubgroups(driver, { isFull = false } = {}) {
  for (const [shape, takesIndex] of [[[8], true], [[45], false], [[5, 5, 5], true], [[256], false], [[1024], true]]) {
    const size = shape.reduce((all, count) => all * count), groups = 32, target = createBuffer(driver, size * groups * 16), seen = [];
    const { pipeline, group } = computeSetup(driver, `enable subgroups; requires subgroup_id;
      @group(0) @binding(0) var<storage, read_write> rows: array<vec4u>;
      ${takesIndex ? '' : `var<private> index: u32;`}
      ${isFull ? 'var<workgroup> scratch: array<u32, 8191>;' : ''}
      @compute @workgroup_size(${shape}) fn main(@builtin(workgroup_id) w: vec3u, @builtin(local_invocation_id) at: vec3u, ${takesIndex ? '@builtin(local_invocation_index) index: u32, ' : ''}
        @builtin(subgroup_id) id: u32, @builtin(num_subgroups) count: u32) {
        ${takesIndex ? '' : `index = at.x;`}
        ${isFull ? 'scratch[8190 - index] = index; workgroupBarrier();' : ''}
        rows[w.x * ${size} + index] = vec4u(id, count, subgroupMin(index), ${isFull ? 'scratch[8190 - index]' : 'index'});
      }`, [{ buffer: target }], undefined, ['subgroups']);
    for (let round = 0; round < 20; round++) {
      submit(driver, ...inPass(...dispatch(pipeline, group, [groups])));
      seen.push(readWords(driver, target, size * groups * 4));
    }
    for (const words of await Promise.all(seen)) {
      for (let first = 0; first < words.length; first += size * 4) {
        const rows = Array.from({ length: size }, (_, i) => words.slice(first + i * 4, first + i * 4 + 4));
        const starts = [...new Set(rows.map(([, , lowest]) => lowest))].sort((a, b) => a - b);
        assert.deepEqual(rows, rows.map(([, , lowest], i) => [starts.indexOf(lowest), starts.length, lowest, i]), `workgroup of ${shape}`);
      }
    }
  }
}

const CASES = [
  ['subgroups are numbered by their lowest invocation, in every run', (driver) => numbersSubgroups(driver), { features: ['subgroups'] }],
  ['subgroups are numbered the same way when 4 bytes of workgroup memory are left', (driver) => numbersSubgroups(driver, { isFull: true }), { features: ['subgroups'] }],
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
  ['code that DXC made runs again from its bytes alone', async (driver) => {
    const entry = { value: null }, { shaders } = driver;
    shaders.store = { entry: () => entry, save: () => {} };
    const make = () => {
      const target = createBuffer(driver, 16), entries = [{ buffer: bufferOf(driver, [1, 2, 3, 4]), type: 'read-only-storage' }, { buffer: target }];
      return { target, ...computeSetup(driver, DOUBLE, entries) };
    };
    make();
    assert.ok(shaders.compiler.isIdentified, 'the loaded DXC has the header of its file');
    assert.equal(new TextDecoder().decode(entry.value.subarray(0, 4)), 'DXBC');
    shaders.code = new ShaderCache(driver.native); // as in a new process
    shaders.compile = () => assert.fail('compiled again');
    const { target, pipeline, group } = make();
    submit(driver, ...inPass(...dispatch(pipeline, group, [4])));
    assert.deepEqual(await readWords(driver, target, 4), [2, 4, 6, 8]);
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
  ['a buffer mapped again for writing keeps its bytes, and the GPU sees each new one', async (driver) => {
    for (const size of [1024, 3 << 20]) { // in a shared block, and with memory of its own
      const upload = createBuffer(driver, size, USAGE.MAP_WRITE | USAGE.COPY_SRC), target = createBuffer(driver, size), expected = new Uint8Array(size);
      for (let round = 1; round <= 5; round++) {
        await driver.mapBuffer(upload, USAGE.MAP_WRITE, 0, size);
        const seen = new Uint8Array(size), offset = round * 64, part = new Uint8Array(size / 2).fill(round);
        driver.readMapped(upload, 0, seen);
        assert.equal(Buffer.compare(seen, expected), 0, `${size} bytes, mapping ${round}`);
        driver.writeMapped(upload, offset, part);
        driver.unmapBuffer(upload);
        expected.set(part, offset);
        submit(driver, C.COPY_BUFFER_TO_BUFFER, upload, 0, target, 0, size);
        assert.equal(Buffer.compare(await readBytes(driver, target, size), expected), 0, `${size} bytes, copy ${round}`);
      }
    }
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
    // The third read is outside the bound range. WGSL allows it zero or any word inside, but not the 30 or 300 just behind.
    for (const [offset, inside] of [[0, [20, 40]], [256, [200, 400]]]) {
      const [first, second, outside] = await readWords(driver, target, 3, offset);
      assert.deepEqual([first, second], inside);
      assert.ok([0, ...inside].includes(outside), `the read outside the range gave ${outside / 2}`);
    }
  }],
  ['storage buffers bind at offsets of 32 bytes, static and dynamic', async (driver) => {
    for (const isDynamic of [false, true]) {
      const source = bufferOf(driver, Array.from({ length: 64 }, (_, i) => i + 1)), target = createBuffer(driver, 256), expected = Array(64).fill(0);
      const place = (buffer, offset, type = 'storage') => ({ buffer, type, offset: isDynamic ? 0 : offset, size: 32, isDynamic });
      const entries = (from, to) => [place(source, from, 'read-only-storage'), place(target, to)];
      const { pipeline, createGroup } = computeSetup(driver, DOUBLE, entries(0, 0)), commands = [];
      for (const [from, to] of [[32, 96], [64, 32], [96, 64]]) {
        commands.push(...dispatch(pipeline, createGroup(entries(from, to)), [8], isDynamic ? [from, to] : []));
        for (let i = 0; i < 8; i++) expected[to / 4 + i] = (from / 4 + i + 1) * 2;
      }
      submit(driver, ...inPass(...commands));
      assert.deepEqual(await readWords(driver, target, 64), expected);
    }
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
  ...RENDER_CASES, ...TEXTURE_CASES, ...COPY_CASES, ...WORKGROUP_CASES,
];

/** Run a case of shader-feature-cases.js, also for a feature that the adapter does not offer yet. */
async function withWebGPU(adapterType, name, body, skip) {
  let isSupported = false;
  await withDevice(adapterType, async (driver, { info }) => {
    isSupported = supportedFeatures(driver.native, driver.device, [name], info).length === 1;
  });
  if (!isSupported) { skip(); return; }
  let driver = null, messages = [];
  const gpu = createGPUObject(async () => {
    const adapter = openAdapter({ adapterType, isDebug: process.env.DOE_JS_D3D12_DEBUG === '1' });
    const openDevice = (options) => {
      driver = adapter.openDevice(options);
      const { close } = driver;
      driver.close = () => { messages = debugMessages(driver); return close.call(driver); };
      return driver;
    };
    return { ...adapter, features: CANDIDATES, openDevice };
  });
  const device = await (await gpu.requestAdapter()).requestDevice({ requiredFeatures: [name] }), errors = [];
  device.addEventListener('uncapturederror', (event) => { event.preventDefault(); errors.push(event.error.message); });
  try {
    await body(device);
    await device.queue.onSubmittedWorkDone();
    assert.deepEqual(errors, []);
  } finally {
    device.destroy();
    if (messages.length || errors.length) console.log([...messages, ...errors].join('\n'));
  }
  assert.deepEqual(messages, [], 'the debug layer reported errors');
}

for (const adapterType of ADAPTERS) {
  test(`${adapterType}: adapter`, { timeout: TIMEOUT }, async () => {
    await withDevice(adapterType, async (driver, { info }) => {
      console.log(JSON.stringify({ ...info, timestampPeriod: driver.traits.timestampPeriod }));
      assert.equal(info.adapterType, adapterType);
    });
  });
  for (const [name, body, options] of CASES) test(`${adapterType}: ${name}`, { timeout: TIMEOUT }, () => withDevice(adapterType, body, options));
  for (const [name, body] of Object.entries(SHADER_FEATURE_CASES)) {
    test(`${adapterType}: feature ${name}`, { timeout: TIMEOUT }, (t) => withWebGPU(adapterType, name, body, () => t.skip('the device does not have it')));
  }
  for (const [name, body] of Object.entries(FEATURE_CASES)) {
    test(`${adapterType}: feature ${name}`, { timeout: TIMEOUT }, (t) => withDevice(adapterType, async (driver, { features, info }) => {
      const isSupported = supportedFeatures(driver.native, driver.device, [name], info).length === 1;
      assert.equal(features.includes(name), isSupported && PROVEN.includes(name), 'the adapter offers what the device can do and a test has proven');
      if (isSupported) await body(driver);
      else t.skip('the device does not have it');
    }, { features: [name] }));
  }
}
test('every optional feature has a test', () =>
  assert.deepEqual([...CANDIDATES].sort(), [...Object.keys(FEATURE_CASES), ...Object.keys(SHADER_FEATURE_CASES)].sort()));
if (!ADAPTERS.length) test.skip('D3D12 on Windows, with DOE_JS_D3D12_ADAPTERS', () => {});
