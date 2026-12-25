// Exact bytes from the Metal driver through the calls of DRIVER.md, on a physical GPU.
//   DOE_JS_METAL_NODE_ABI=/absolute/doe_js_metal.node node --test metal-driver.test.js
//   DOE_JS_METAL_NODE_ABI=/absolute/doe_js_metal.node bun test ./metal-driver.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { COMMAND as C, checkAdapter, checkDriver } from './driver-contract.js';
import { openAdapter } from './metal-adapter.js';
import { createWGSLModule, reflectWGSL } from './wgsl.js';

const run = process.env.DOE_JS_METAL_NODE_ABI && process.platform === 'darwin' ? test : test.skip;
const USAGE = 0x1 | 0x4 | 0x8 | 0x80 | 0x100;
const COMPUTE = 4, READ = 1, WRITE = 2;
const PASS = Object.freeze({ label: '', timestampWrites: null });

/** Run `body` on a new driver and close it, unless the body does so itself. */
async function withDriver(body, { closes = true } = {}) {
  const adapter = checkAdapter(openAdapter());
  const driver = checkDriver(adapter.openDevice({ features: new Set(), limits: adapter.limits,
    onLost: (message) => assert.fail(message) }));
  try { await body(driver); } finally { if (closes) await driver.close(); }
}

const buffer = (driver, size) => driver.createBuffer({ label: '', size, usage: USAGE, mappedAtCreation: false });
const bytesOf = (...words) => new Uint8Array(Uint32Array.from(words).buffer);

async function read(driver, source, count) {
  await driver.mapBuffer(source, READ, 0, count * 4);
  const bytes = new Uint8Array(count * 4);
  driver.readMapped(source, 0, bytes);
  driver.unmapBuffer(source);
  return [...new Uint32Array(bytes.buffer)];
}

function pipeline(driver, code, types) {
  const module = createWGSLModule(code);
  assert.deepEqual(module.messages, []);
  const stage = { stage: 'compute', module, entryPoint: 'main', constants: Object.create(null) };
  stage.reflection = reflectWGSL(module, stage);
  const layouts = types.map((group) => driver.createBindGroupLayout({ label: '', entries: group.map(([type, hasDynamicOffset = false], binding) =>
    ({ binding, visibility: COMPUTE, kind: 'buffer', type, hasDynamicOffset, minBindingSize: 0 })) }));
  const layout = driver.createPipelineLayout({ label: '', bindGroupLayouts: layouts, immediateSize: 0 });
  return { layouts, handle: driver.createComputePipeline({ label: '', layout, compute: stage }) };
}

const group = (driver, layout, ...ranges) => driver.createBindGroup({ label: '', layout, entries: ranges.map(([target, offset, size], binding) =>
  ({ binding, buffer: target, offset, size, sampler: null, view: null })) });

const ADD = `
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> target_: array<u32>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) id: vec3u) {
  target_[id.x] = target_[id.x] + source[id.x];
}`;

const ADD_VECTORS = `
@group(0) @binding(0) var<storage, read> source: array<vec4u>;
@group(0) @binding(1) var<storage, read_write> target_: array<vec4u>;
@compute @workgroup_size(2) fn main(@builtin(global_invocation_id) id: vec3u) { target_[id.x] += source[id.x]; }`;

run('buffers start at zero and queue writes keep their order around submitted work', async () => {
  await withDriver(async (driver) => {
    const a = buffer(driver, 32), b = buffer(driver, 32);
    assert.deepEqual(await read(driver, a, 8), Array(8).fill(0));
    // The second write reaches `a` while the copy of its first contents may still be running.
    driver.writeBuffer(a, 0, bytesOf(1, 2, 3, 4));
    driver.submit([{ label: '', commands: [C.CLEAR_BUFFER, a, 16, 16, C.COPY_BUFFER_TO_BUFFER, a, 0, b, 16, 16] }]);
    driver.writeBuffer(a, 0, bytesOf(9, 9));
    driver.submit([{ label: '', commands: [C.COPY_BUFFER_TO_BUFFER, a, 0, b, 0, 8, C.CLEAR_BUFFER, a, 4, 8] }]);
    assert.deepEqual(await read(driver, b, 8), [9, 9, 0, 0, 1, 2, 3, 4]);
    assert.deepEqual(await read(driver, a, 4), [9, 0, 0, 4]);
  });
});

run('dispatches see earlier dispatches, in one pass and across passes', async () => {
  await withDriver(async (driver) => {
    const { layouts: [layout], handle } = pipeline(driver, ADD, [[['read-only-storage'], ['storage']]]);
    const source = buffer(driver, 16), target = buffer(driver, 16);
    driver.writeBuffer(source, 0, bytesOf(1, 10, 100, 1000));
    const bound = group(driver, layout, [source, 0, 16], [target, 0, 16]);
    const pass = [C.BEGIN_COMPUTE_PASS, PASS, C.SET_COMPUTE_PIPELINE, handle, C.SET_BIND_GROUP, 0, bound, 0,
      C.DISPATCH, 1, 1, 1, C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS];
    driver.submit([{ label: '', commands: [...pass, ...pass] }, { label: '', commands: pass }]);
    assert.deepEqual(await read(driver, target, 4), [6, 60, 600, 6000]);
  });
});

run('dynamic offsets, bound sizes and indirect dispatch', async () => {
  await withDriver(async (driver) => {
    const { layouts: [layout], handle } = pipeline(driver, ADD, [[['read-only-storage', true], ['storage', true]]]);
    const source = buffer(driver, 1024), target = buffer(driver, 1024), counts = buffer(driver, 32);
    driver.writeBuffer(source, 256, bytesOf(5, 6, 7, 8));
    driver.writeBuffer(counts, 16, bytesOf(2, 1, 1));
    // Two workgroups run, but only 12 bytes are bound. Writes past them must not land.
    const bound = group(driver, layout, [source, 0, 16], [target, 0, 12]);
    driver.submit([{ label: '', commands: [C.BEGIN_COMPUTE_PASS, PASS, C.SET_COMPUTE_PIPELINE, handle,
      C.SET_BIND_GROUP, 0, bound, 2, 256, 512, C.DISPATCH_INDIRECT, counts, 16,
      C.SET_BIND_GROUP, 0, bound, 2, 256, 0, C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS] }]);
    const words = await read(driver, target, 256);
    assert.deepEqual(words.slice(0, 8), [5, 6, 7, 0, 0, 0, 0, 0]);
    assert.deepEqual(words.slice(128, 136), [5, 6, 7, 0, 0, 0, 0, 0]);
    assert.equal(words.reduce((sum, word) => sum + word, 0), 36);
  });
});

run('storage buffers bind at offsets of 32 bytes, static and dynamic', async () => {
  await withDriver(async (driver) => {
    for (const isDynamic of [false, true]) {
      const { layouts: [layout], handle } = pipeline(driver, ADD_VECTORS, [[['read-only-storage', isDynamic], ['storage', isDynamic]]]);
      const source = buffer(driver, 256), target = buffer(driver, 256), expected = Array(64).fill(0);
      driver.writeBuffer(source, 0, bytesOf(...Array.from({ length: 64 }, (_, i) => i + 1)));
      const commands = [C.BEGIN_COMPUTE_PASS, PASS, C.SET_COMPUTE_PIPELINE, handle];
      for (const [from, to] of [[32, 96], [64, 32], [96, 64]]) {
        const bound = group(driver, layout, [source, isDynamic ? 0 : from, 32], [target, isDynamic ? 0 : to, 32]);
        commands.push(C.SET_BIND_GROUP, 0, bound, ...(isDynamic ? [2, from, to] : [0]), C.DISPATCH, 1, 1, 1);
        for (let i = 0; i < 8; i++) expected[to / 4 + i] = from / 4 + i + 1;
      }
      driver.submit([{ label: '', commands: [...commands, C.END_COMPUTE_PASS] }]);
      assert.deepEqual(await read(driver, target, 64), expected);
    }
  });
});

run('destroying a buffer in use, upload reuse and completion order', async () => {
  await withDriver(async (driver) => {
    const target = buffer(driver, 65536), order = [];
    for (let i = 0; i < 200; i++) {
      const source = buffer(driver, 65536);
      driver.writeBuffer(source, 0, new Uint8Array(65536).fill(i));
      // The clear makes the GPU do the copy too.
      driver.submit([{ label: '', commands: [C.CLEAR_BUFFER, source, 0, 4, C.COPY_BUFFER_TO_BUFFER, source, 0, target, 0, 65536] }]);
      driver.destroyBuffer(source);
      driver.writeBuffer(target, 0, bytesOf(i));
    }
    await Promise.all([driver.onSubmittedWorkDone().then(() => order.push('work')),
      driver.mapBuffer(target, WRITE, 0, 4).then(() => order.push('map')),
      driver.onSubmittedWorkDone().then(() => order.push('again'))]);
    assert.deepEqual(order, ['work', 'map', 'again']);
    assert.deepEqual(await read(driver, target, 3), [199, 0xc7c7c7c7, 0xc7c7c7c7]);
    assert.equal(driver.diagnostics().retired, 0);
  });
});

run('copies between idle buffers need no GPU, and all others keep their place in the queue', async () => {
  await withDriver(async (driver) => {
    const [a, b, c] = [0, 1, 2].map(() => buffer(driver, 16)), { layouts: [layout], handle } = pipeline(driver, ADD, [[['read-only-storage'], ['storage']]]);
    const copy = (source, target) => [C.COPY_BUFFER_TO_BUFFER, source, 0, target, 0, 16];
    const add = (source, target) => [C.BEGIN_COMPUTE_PASS, PASS, C.SET_COMPUTE_PIPELINE, handle,
      C.SET_BIND_GROUP, 0, group(driver, layout, [source, 0, 16], [target, 0, 16]), 0, C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS];
    /** Submit, and return how many copies the processor made and how many times the GPU was asked. */
    const submitted = (...commands) => {
      const before = driver.diagnostics();
      driver.submit([{ label: '', commands }]);
      const after = driver.diagnostics();
      return [after.hostCopies - before.hostCopies, after.submissions - before.submissions];
    };
    driver.writeBuffer(a, 0, bytesOf(1, 2, 3, 4));
    assert.deepEqual(submitted(...copy(a, b), ...copy(b, c)), [2, 0]);
    assert.deepEqual(await read(driver, c, 4), [1, 2, 3, 4]);

    // b = 2, then a = 2, then b = 2 + 2. Only a copy between the dispatches gives this.
    assert.deepEqual(submitted(...add(a, b), ...copy(b, a), ...add(a, b)), [0, 1]);
    assert.deepEqual([await read(driver, a, 4), await read(driver, b, 4)], [[2, 4, 6, 8], [4, 8, 12, 16]]);
    // The first copy is made before the dispatch that uses its result, and the last one belongs after it.
    assert.deepEqual(submitted(...copy(b, a), ...add(a, c), ...copy(c, b)), [1, 1]);
    assert.deepEqual(await read(driver, b, 4), [5, 10, 15, 20]);
    // A dispatch that writes the source after the copy does not change what was copied.
    assert.deepEqual(submitted(...copy(a, b), ...add(c, a)), [1, 1]);
    assert.deepEqual([await read(driver, a, 4), await read(driver, b, 4)], [[9, 18, 27, 36], [4, 8, 12, 16]]);
    // A dispatch that reads the target before the copy sees what was there.
    assert.deepEqual(submitted(...add(a, c), ...copy(b, a)), [0, 1]);
    assert.deepEqual([await read(driver, c, 4), await read(driver, a, 4)], [[14, 28, 42, 56], [4, 8, 12, 16]]);

    // The processor copies 4 MiB for a submission. The rest is for the GPU, and comes after it.
    const SIZE = 3 << 20, [d, e, f] = [0, 1, 2].map(() => buffer(driver, SIZE));
    const large = (source, target, size = SIZE) => [C.COPY_BUFFER_TO_BUFFER, source, 0, target, 0, size];
    for (let round = 1; round <= 2; round++) {
      driver.writeBuffer(d, SIZE - 4, bytesOf(round));
      assert.deepEqual(submitted(...large(d, e), ...large(e, f), ...large(a, c, 16)), [2, 1]);
      const words = await read(driver, f, SIZE / 4);
      assert.equal(words[SIZE / 4 - 1], round);
    }
  });
});

run('a copy waits for the GPU work of an earlier submission that still uses its buffers', async () => {
  const COUNT = 1 << 16, ROUNDS = 8;
  await withDriver(async (driver) => {
    const source = buffer(driver, COUNT * 4), target = buffer(driver, COUNT * 4), { layouts: [layout], handle } = pipeline(driver, `
      @group(0) @binding(0) var<storage, read_write> data: array<u32>;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
        var value = data[id.x]; for (var i = 0u; i < 2000u; i++) { value = value * 3u + 1u; } data[id.x] = value + 1u; }`, [[['storage']]]);
    const slow = [C.BEGIN_COMPUTE_PASS, PASS, C.SET_COMPUTE_PIPELINE, handle, C.SET_BIND_GROUP, 0, group(driver, layout, [source, 0, COUNT * 4]), 0,
      C.DISPATCH, COUNT / 64, 1, 1, C.END_COMPUTE_PASS];
    let expected = 0;
    for (let round = 0; round < ROUNDS; round++) {
      driver.submit([{ label: '', commands: slow }]);
      driver.submit([{ label: '', commands: [C.COPY_BUFFER_TO_BUFFER, source, 0, target, 0, COUNT * 4] }]);
      for (let i = 0; i < 2000; i++) expected = (Math.imul(expected, 3) + 1) >>> 0;
      expected = (expected + 1) >>> 0;
      const words = await read(driver, target, COUNT);
      assert.ok(words.every((word) => word === expected), `round ${round}`);
    }
  });
});

const UNKNOWN_COMMAND = 9999;

run('a failed submission records nothing and names what is missing', async () => {
  await withDriver(async (driver) => {
    const a = buffer(driver, 16), b = buffer(driver, 16);
    driver.writeBuffer(a, 0, bytesOf(1, 2, 3, 4));
    assert.throws(() => driver.submit([{ label: '', commands: [C.COPY_BUFFER_TO_BUFFER, a, 0, b, 0, 16, C.CLEAR_BUFFER, a, 0, 16, UNKNOWN_COMMAND] }]),
      { code: 'DOE_JS_UNSUPPORTED', message: /9999/ });
    driver.submit([{ label: '', commands: [] }]);
    assert.deepEqual(await read(driver, b, 4), [0, 0, 0, 0]);
    assert.throws(() => buffer(driver, 2 ** 50), { code: 'DOE_JS_OUT_OF_MEMORY' });
    assert.deepEqual(await read(driver, a, 4), [1, 2, 3, 4]);
  });
});

run('closing right after work has finished leaves no signal that throws later', async () => {
  const ROUNDS = 10, SIZE = 1 << 20, BUSY_MS = 10, SETTLE_MS = 100;
  for (let round = 0; round < ROUNDS; round++) {
    await withDriver(async (driver) => {
      driver.submit([{ label: '', commands: [C.CLEAR_BUFFER, buffer(driver, SIZE), 0, SIZE] }]);
      const done = driver.onSubmittedWorkDone();
      // The GPU finishes while JavaScript is busy, so its signal waits in the event loop when the driver closes.
      for (const end = performance.now() + BUSY_MS; performance.now() < end;) {}
      await driver.close();
      await done;
    }, { closes: false });
  }
  await new Promise((resolve) => { setTimeout(resolve, SETTLE_MS); }); // an uncaught error fails this test
});
