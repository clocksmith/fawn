// The D3D12 driver against a fake device that checks resource states, descriptors and alignment, and moves real bytes.
// No shader runs here. d3d12-hardware.test.js covers the real API on Windows.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAdapter, findDXC } from './d3d12-adapter.js';
import { describe } from './d3d12-bindings.js';
import { FEATURE } from './d3d12-features.js';
import { HEAP } from './d3d12-queue.js';
import { COPY_CASES } from './tests/d3d12-copy-cases.js';
import { FakeD3D12 } from './tests/d3d12-fake.js';
import { C, GENERAL, USAGE, bufferOf, computeSetup, createBuffer, createTexture, dispatch, inPass, readBytes, readWords, submit,
  withFake } from './tests/d3d12-fixture.js';

const DOUBLE = `@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> target_: array<u32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) { target_[id.x] = source[id.x] * 2u; }`;

test('buffers: zero contents, ordered writes, copies, clears and mapping', async () => {
  await withFake(async (driver, fake) => {
    const a = createBuffer(driver, 20), b = createBuffer(driver, 20);
    driver.writeBuffer(a, 4, Uint8Array.of(1, 2, 3, 4));
    submit(driver, C.COPY_BUFFER_TO_BUFFER, a, 4, b, 8, 4, C.CLEAR_BUFFER, a, 0, 8);
    driver.writeBuffer(a, 16, Uint8Array.of(9, 9, 9, 9));
    assert.deepEqual([...await readBytes(driver, b, 20)], [0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.deepEqual([...await readBytes(driver, a, 20)], [...Array(16).fill(0), 9, 9, 9, 9]);

    const upload = createBuffer(driver, 8, USAGE.MAP_WRITE | USAGE.COPY_SRC);
    driver.writeMapped(upload, 0, Uint8Array.of(5, 6, 7, 8, 9, 10, 11, 12));
    submit(driver, C.COPY_BUFFER_TO_BUFFER, upload, 0, a, 0, 8);
    assert.deepEqual([...await readBytes(driver, a, 8)], [5, 6, 7, 8, 9, 10, 11, 12]);

    // A readback buffer the GPU still writes takes the write in order, through a copy.
    const back = createBuffer(driver, 4, USAGE.MAP_READ | USAGE.COPY_DST);
    fake.isAutomatic = false;
    submit(driver, C.COPY_BUFFER_TO_BUFFER, a, 0, back, 0, 4);
    driver.writeBuffer(back, 0, Uint8Array.of(1, 1, 1, 1));
    const mapped = driver.mapBuffer(back, USAGE.MAP_READ, 0, 4);
    fake.isAutomatic = true;
    fake.finish(driver.queue.submitted);
    await mapped;
    const bytes = new Uint8Array(4);
    driver.readMapped(back, 0, bytes);
    assert.deepEqual([...bytes], [1, 1, 1, 1]);
  });
});

test('memory that nothing has written is zeroed before its first use, and only then', async () => {
  await withFake(async (driver, fake) => {
    const { BYTES_PER_ELEMENT: WORD } = Uint32Array, copies = () => fake.records.filter((name) => name === 'COPY_BUFFER').length;
    const whole = bufferOf(driver, [1, 2, 3, 4]), target = createBuffer(driver, 16);
    submit(driver, C.COPY_BUFFER_TO_BUFFER, whole, 0, target, 0, 16);
    assert.equal(copies(), 2, 'overwriting all of a buffer needs no zeros');

    const entries = [{ buffer: createBuffer(driver, 16), type: 'read-only-storage' }, { buffer: target }];
    const { pipeline, group, createGroup } = computeSetup(driver, DOUBLE, entries);
    submit(driver, ...inPass(...dispatch(pipeline, group, [4])));
    const before = copies();
    submit(driver, ...inPass(...dispatch(pipeline, group, [4])));
    assert.equal(copies(), before);

    // One dispatch reads a buffer as arguments and as storage, and writes a new one. The zeros must not split its states.
    const both = bufferOf(driver, [3, 1, 1, 0]), fresh = createGroup([{ buffer: both }, { buffer: createBuffer(driver, 16) }]);
    submit(driver); // the writes get a list of their own
    submit(driver, ...inPass(C.SET_COMPUTE_PIPELINE, pipeline, C.SET_BIND_GROUP, 0, fresh, 0, C.DISPATCH_INDIRECT, both, 0));
    assert.deepEqual(fake.work.at(-1).values, [3, 1, 1]);

    for (const usage of [USAGE.MAP_READ | USAGE.COPY_DST, USAGE.MAP_WRITE | USAGE.COPY_SRC]) {
      const mapped = createBuffer(driver, 5 * WORD, usage), bytes = new Uint8Array(5 * WORD);
      await driver.mapBuffer(mapped, usage & (USAGE.MAP_READ | USAGE.MAP_WRITE), 0, bytes.length);
      driver.readMapped(mapped, 0, bytes);
      assert.deepEqual([...bytes], Array(bytes.length).fill(0));
    }
    const partly = createBuffer(driver, 16, USAGE.MAP_WRITE | USAGE.COPY_SRC);
    driver.writeMapped(partly, 4, Uint8Array.of(7, 7, 7, 7));
    assert.deepEqual([...await readBytes(driver, partly, 16)], [0, 0, 0, 0, 7, 7, 7, 7, 0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

test('the app maps only memory that the processor reads fast, because every mapping is copied out first', async () => {
  await withFake(async (driver, fake) => {
    const heapOf = (usage) => fake.objects.get(createBuffer(driver, 16, usage).handle).heap;
    assert.equal(heapOf(USAGE.MAP_WRITE | USAGE.COPY_SRC), HEAP.CACHED);
    assert.equal(heapOf(USAGE.MAP_READ | USAGE.COPY_DST), HEAP.READBACK);
    assert.equal(heapOf(USAGE.COPY_SRC | USAGE.COPY_DST), HEAP.DEFAULT);
  });
});

test('zeros recorded by a submission that fails are recorded again', async () => {
  await withFake(async (driver) => {
    const buffer = createBuffer(driver, 16), copied = createBuffer(driver, 16);
    assert.throws(() => submit(driver, C.CLEAR_BUFFER, buffer, 4, 4, C.COPY_BUFFER_TO_BUFFER, buffer, 0, copied, 0, 16, -1), /command/);
    assert.deepEqual([...await readBytes(driver, copied, 16)], Array(16).fill(0));
    assert.deepEqual([...await readBytes(driver, buffer, 16)], Array(16).fill(0));
  });
});

test('dispatches: descriptors, states and barriers between dependent work', async () => {
  await withFake(async (driver, fake) => {
    const source = bufferOf(driver, [1, 2, 3, 4]), target = createBuffer(driver, 16);
    const { pipeline, createGroup, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    const back = createGroup([{ buffer: target }, { buffer: source }]);
    submit(driver, ...inPass(...dispatch(pipeline, group, [4]), ...dispatch(pipeline, group, [2]), ...dispatch(pipeline, back, [3])),
      C.COPY_BUFFER_TO_BUFFER, target, 0, source, 0, 16);
    assert.deepEqual(fake.work.map(({ values }) => values), [[4, 1, 1], [2, 1, 1], [3, 1, 1]]);
    const views = (entry) => entry.bound[0].map(({ register, space, kind, handle, offset, size }) => [register, space, kind, handle, offset, size]);
    assert.deepEqual(views(fake.work[0]), [[0, 0, 'read', source.handle, 0, 16], [1, 0, 'write', target.handle, 0, 16]]);
    assert.deepEqual(views(fake.work[2]), [[0, 0, 'read', target.handle, 0, 16], [1, 0, 'write', source.handle, 0, 16]]);
    // The same group twice in one list keeps its table.
    assert.equal(fake.records.filter((name) => name === 'COMPUTE_TABLE').length, 2);
    assert.equal(fake.records.filter((name) => name === 'PIPELINE').length, 1);
    fake.records.length = 0;
    submit(driver, ...inPass(...dispatch(pipeline, group, [1])));
    assert.ok(!fake.records.includes('COPY_DESCRIPTORS'), 'descriptors stay in the visible heap');
  });
});

test('dynamic offsets get descriptors of their own', async () => {
  await withFake(async (driver, fake) => {
    const source = createBuffer(driver, 1024), target = createBuffer(driver, 1024);
    const { pipeline, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage', size: 256, isDynamic: true }, { buffer: target, size: 256, isDynamic: true }]);
    submit(driver, ...inPass(...dispatch(pipeline, group, [1], [0, 256]), ...dispatch(pipeline, group, [1], [512, 768]), ...dispatch(pipeline, group, [1], [512, 768])));
    assert.deepEqual(fake.work.map(({ bound }) => bound[0].map(({ offset }) => offset)), [[0, 256], [512, 768], [512, 768]]);
    assert.equal(fake.records.filter((name) => name === 'DESCRIBE').length, 2);
  });
});

test('visible descriptors are used again only when the GPU is done, and a full heap is replaced', async () => {
  await withFake(async (driver, fake) => {
    const target = createBuffer(driver, 16), source = createBuffer(driver, 16);
    const { pipeline, createGroup } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    const heaps = () => [...fake.objects.values()].filter(({ kind, isVisible, type }) => kind === 'heap' && isVisible && type === 0).length;
    const fill = (count) => { // each group takes two descriptors of 65536
      for (let i = 0; i < count; i += 1000) submit(driver, ...inPass(...Array.from({ length: Math.min(1000, count - i) }, () => dispatch(pipeline, createGroup())).flat()));
    };
    fill(40000);
    assert.equal(heaps(), 1, 'finished pages are used again');
    fake.isAutomatic = false;
    fill(40000);
    assert.ok(heaps() >= 2, 'busy pages are left alone');
    fake.isAutomatic = true;
    fake.finish(driver.queue.submitted);
    submit(driver, ...inPass(...dispatch(pipeline, createGroup())));
  });
});

test('indirect dispatch', async () => {
  await withFake(async (driver, fake) => {
    const args = bufferOf(driver, [9, 5, 6, 7]), target = createBuffer(driver, 16), source = createBuffer(driver, 16);
    const { pipeline, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    submit(driver, ...inPass(C.SET_COMPUTE_PIPELINE, pipeline, C.SET_BIND_GROUP, 0, group, 0, C.DISPATCH_INDIRECT, args, 4));
    assert.deepEqual(fake.work.map(({ values }) => values), [[5, 6, 7]]);
    // A shader that reads the workgroup count gets it as constants, from a record made of the same arguments.
    const counting = computeSetup(driver, `@group(0) @binding(0) var<storage, read_write> out: vec3u;
      @compute @workgroup_size(1) fn main(@builtin(num_workgroups) count: vec3u) { out = count; }`, [{ buffer: target }]);
    submit(driver, ...inPass(...dispatch(counting.pipeline, counting.group, [2, 3, 4]), C.DISPATCH_INDIRECT, args, 4, ...dispatch(counting.pipeline, counting.group, [2, 3, 4])));
    const counts = fake.work.slice(1).map(({ values, bound }) => [values, bound[counting.pipelineLayout.constants.workgroups]]);
    assert.deepEqual(counts, [[[2, 3, 4], [2, 3, 4]], [[5, 6, 7], [5, 6, 7]], [[2, 3, 4], [2, 3, 4]]]);
  });
});

for (const [name, body] of COPY_CASES) test(name, () => withFake(body));

test('WARP is used only when asked for, and never in place of a missing GPU', () => {
  const open = (options, change = {}) => createAdapter(Object.assign(new FakeD3D12(), change), { dxcPath: 'C:\\dxcompiler.dll', ...options });
  assert.equal(open({}).info.adapterType, 'hardware');
  assert.equal(open({ adapterType: 'software' }).info.vendor, 'microsoft');
  // Every adapter Windows lists is a software one, as on a machine without a GPU.
  const onlySoftware = { adapter(index) { return index ? 0 : this.add({ kind: 'adapter', preference: 3 }); } };
  assert.equal(open({}, onlySoftware), null);
  assert.equal(open({ adapterType: 'software' }, onlySoftware).info.adapterType, 'software');
});

test('DXC is the selected file, or the one beside the addon', () => {
  const folder = mkdtempSync(join(tmpdir(), 'doe-dxc-')), addon = join(folder, 'addon.node'), beside = join(folder, 'dxcompiler.dll');
  try {
    assert.throws(() => findDXC(addon, ''), { code: 'DOE_JS_LIBRARY_MISSING', message: /beside the addon or set DOE_JS_DXC_DLL/ });
    writeFileSync(beside, '');
    assert.equal(findDXC(addon, ''), beside);
    // A wrong selection is refused, not replaced by the one beside the addon.
    for (const path of [join(folder, 'other.dll'), 'dxcompiler.dll']) assert.throws(() => findDXC(addon, path), { code: 'DOE_JS_LIBRARY_MISSING' });
  } finally {
    rmSync(beside, { force: true });
    rmSync(folder, { recursive: true });
  }
});

// === Failures ===

test('a submission that fails leaves nothing recorded', async () => {
  await withFake(async (driver, fake) => {
    const source = bufferOf(driver, [1, 2]), target = createBuffer(driver, 8), texture = createTexture(driver, 'rgba8unorm', [2, 2]);
    const { pipeline, group } = computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    const copy = { texture, mipLevel: 0, aspect: 'all', x: 0, y: 0, z: 0, width: 1, height: 1, depth: 1, buffer: target, offset: 0, bytesPerRow: 256, rowsPerImage: 1 };
    assert.throws(() => submit(driver, ...inPass(...dispatch(pipeline, group)), C.COPY_BUFFER_TO_TEXTURE, copy, 9999), { code: 'DOE_JS_UNSUPPORTED' });
    assert.equal(fake.work.length, 0);
    submit(driver, ...inPass(...dispatch(pipeline, group)), C.COPY_TEXTURE_TO_BUFFER, copy);
    assert.deepEqual([fake.work.length, await readWords(driver, target, 1)], [1, [0]]);
    assert.deepEqual(await readWords(driver, source, 2), [1, 2]);
  });
});

test('a pipeline Direct3D cannot build is an error, and trying again leaks nothing', async () => {
  await withFake(async (driver, fake) => {
    const source = bufferOf(driver, [1]), target = createBuffer(driver, 4), create = fake.compute_pipeline;
    const setup = () => computeSetup(driver, DOUBLE, [{ buffer: source, type: 'read-only-storage' }, { buffer: target }]);
    fake.compute_pipeline = () => { fake.message = 'fake pipeline failure'; return 0; };
    assert.throws(setup, { code: 'DOE_JS_INTERNAL', message: /fake pipeline failure/ });
    // The compiled shader and the root signature are kept for the next pipeline that needs the same ones.
    const kept = fake.objects.size;
    assert.throws(setup, { code: 'DOE_JS_INTERNAL' });
    assert.equal(fake.objects.size, kept);
    fake.compute_pipeline = create;
    const { pipeline, group } = setup();
    submit(driver, ...inPass(...dispatch(pipeline, group)));
    assert.equal(fake.work.length, 1);
  });
});

test('a list the GPU refuses loses the device', async () => {
  await withFake(async (driver, fake) => {
    const buffer = createBuffer(driver, 4, GENERAL);
    fake.failsSubmit = true;
    assert.throws(() => submit(driver, C.CLEAR_BUFFER, buffer, 0, 4), { code: 'DOE_JS_INTERNAL' });
    assert.match(fake.lost, /fake submit failure/);
    await assert.rejects(driver.onSubmittedWorkDone(), { code: 'DOE_JS_DEVICE_LOST' });
  });
});

test('limits: buffers up to 2 GiB where the device has the addresses, and views as large', async () => {
  const limitsWith = bits => {
    const fake = new FakeD3D12(), { feature } = fake;
    fake.feature = (device, id, words, count) => (id === FEATURE.ADDRESS_BITS ? (words.set(bits), 0) : feature.call(fake, device, id, words, count));
    return createAdapter(fake, { dxcPath: 'dxcompiler.dll' }).limits;
  };
  for (const [bits, bytes] of [[[40, 48], 2 ** 31], [[31, 48], 2 ** 31], [[40, 30], 2 ** 30]]) {
    const { maxBufferSize, maxStorageBufferBindingSize } = limitsWith(bits);
    assert.deepEqual([maxBufferSize, maxStorageBufferBindingSize], [bytes, bytes]);
  }
  const words = [], item = { kind: 'buffer', range: 0 };
  describe(words, item, { buffer: { handle: 5 }, offset: 2 ** 32 + 256, size: 2 ** 31 }, 7, 3);
  assert.deepEqual([...Uint32Array.from(words)], [2, 7, 3, 5, 256, 1, 2 ** 31, 0]);
});
