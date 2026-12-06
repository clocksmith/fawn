import assert from 'node:assert/strict';
import test from 'node:test';
import { makeD3D12BufferDriver } from './d3d12-buffer-driver.js';
import { createBufferDevice } from './buffer-device.js';

function fakeD3D({ onlySoftware = false } = {}) {
  const live = new Set(), heaps = [], barriers = [], executed = [];
  let submitted = 0n, completed = 0n, signals = 0, disposed = false, removed = false;
  const own = props => { live.add(props); return props; };
  const checkLive = resource => assert.ok(live.has(resource), 'resource was released while in use');
  const api = {
    factory: () => own({}),
    adapter: (_, i) => i === 0 ? own({ software: true }) : i === 1 && !onlySoftware ? own({ software: false }) : null,
    warp: () => own({ software: true }),
    info: a => ({ software: a.software, description: a.software ? 'Test software adapter' : 'Test GPU' }),
    device: () => own({}), queue: () => own({}), fence: () => own({}), allocator: () => own({}),
    list: () => own({ ops: [] }),
    release: object => assert.equal(live.delete(object), true),
    dispose() { assert.equal(live.size, 0); disposed = true; },
    buffer(_, length, heap, state) {
      heaps.push(heap);
      return own({ heap, state, bytes: new Uint8Array(Number(length)).fill(0xad) });
    },
    barrier(list, resource, before, after) {
      checkLive(resource);
      assert.equal(resource.heap, 1, 'staging heaps have fixed states');
      assert.equal(resource.state, before);
      resource.state = after;
      barriers.push([before, after]);
    },
    copy(list, src, srcOffset, dst, dstOffset, length) {
      assert.ok([0x800, 0xac3].includes(src.state));
      assert.equal(dst.state, 0x400);
      list.ops.push(() => {
        checkLive(src); checkLive(dst);
        dst.bytes.set(src.bytes.subarray(Number(srcOffset), Number(srcOffset + length)), Number(dstOffset));
      });
    },
    end: () => 0,
    execute(_, list) { executed.push(list); },
    signal(_, __, value) { signals++; submitted = value; return 0; },
    completed() {
      if (removed) return (1n << 64n) - 1n;
      if (!api.pause) {
        for (const list of executed.splice(0)) {
          checkLive(list);
          for (const op of list.ops) op();
        }
        completed = submitted;
      }
      return completed;
    },
    removed: () => removed ? -1 : 0,
    writeMapped(resource, bytes) { assert.equal(resource.heap, 2); resource.bytes.set(bytes); },
    readMapped(resource) { assert.equal(resource.heap, 3); return resource.bytes.slice(); },
  };
  return { api, heaps, barriers, live, get signals() { return signals; }, get disposed() { return disposed; },
    remove() { removed = true; } };
}

test('materializes bytes through upload, default, and readback heaps for the public device', async () => {
  const fake = fakeD3D();
  const backend = makeD3D12BufferDriver(fake.api);
  assert.deepEqual(backend.identity, { adapterKind: 'hardware', backend: 'd3d12', software: false, description: 'Test GPU' });
  const device = createBufferDevice(backend);
  const a = device.createBuffer({ size: 16, usage: 4 | 8 });
  const b = device.createBuffer({ size: 16, usage: 4 | 8 });
  const c = device.createBuffer({ size: 16, usage: 1 | 8 });
  const bytes = Uint8Array.of(7, 8, 9, 10);
  device.queue.writeBuffer(a, 4, bytes);
  bytes.fill(0);
  const cmd = device.createCommandEncoder();
  cmd.copyBufferToBuffer(a, 4, b, 0, 4);
  cmd.copyBufferToBuffer(b, 0, c, 8, 4);
  device.queue.submit([cmd.finish()]);
  await c.mapAsync(1);
  const expected = new Uint8Array(16);
  expected.set([7, 8, 9, 10], 8);
  assert.deepEqual(new Uint8Array(c.getMappedRange()), expected);
  c.unmap();
  assert.deepEqual(fake.heaps, [1, 1, 1, 2, 2, 2, 3]);
  assert.ok(fake.barriers.some(([before, after]) => before === 0x400 && after === 0x800));
  assert.equal(fake.signals, 3);
  for (const buffer of [a, b, c]) buffer.destroy();
  device.destroy();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fake.disposed, true);
});

test('software is opt-in and never substitutes for a missing hardware adapter', () => {
  const missing = fakeD3D({ onlySoftware: true });
  assert.throws(() => makeD3D12BufferDriver(missing.api), /hardware device/);
  assert.ok(missing.disposed);
  const fake = fakeD3D({ onlySoftware: true });
  const driver = makeD3D12BufferDriver(fake.api, 'warp');
  assert.equal(driver.identity.software, true);
  assert.equal(driver.identity.adapterKind, 'warp');
  driver.close();
  assert.ok(fake.disposed);
});

test('allocator, command list and staging remain live until the real fence and clean up after errors', async () => {
  const fake = fakeD3D();
  const driver = makeD3D12BufferDriver(fake.api);
  const buffer = driver.allocate(4);
  fake.api.pause = true;
  const upload = driver.write(buffer, 0, new Uint8Array(4));
  assert.equal(fake.live.size, 7); // Device, queue, fence, buffer, staging, allocator and list.
  fake.api.pause = false;
  await upload;
  assert.equal(fake.live.size, 4);
  fake.api.end = () => -1;
  await assert.rejects(driver.read(buffer, 0, 4), /close command list/);
  assert.equal(fake.live.size, 4);
  fake.api.end = () => 0;
  const signal = fake.api.signal;
  let failedOnce = false;
  fake.api.signal = (...args) => {
    if (!failedOnce) { failedOnce = true; return -1; }
    return signal(...args);
  };
  await assert.rejects(driver.read(buffer, 0, 4), /first queue signal/);
  assert.equal(fake.live.size, 4);
  await assert.rejects(driver.read(buffer, 0, 4), /signal failed/);
  driver.release(buffer);
  driver.close();
  assert.ok(fake.disposed);
});

test('a removed device fence rejects readback and releases command objects', async () => {
  const fake = fakeD3D();
  const driver = makeD3D12BufferDriver(fake.api);
  const buffer = driver.allocate(4);
  fake.remove();
  await assert.rejects(driver.read(buffer, 0, 4), /device removed/);
  assert.equal(fake.live.size, 4);
  driver.release(buffer);
  driver.close();
  assert.ok(fake.disposed);
});

test('independent HLSL bindings become bounded SRV/UAV views retained through completion', async () => {
  const { createComputeSurface } = await import('./compute-device.js');
  const fake = fakeD3D();
  const own = value => { fake.live.add(value); return value; };
  const layout = [], views = [], barriers = [], groups = [];
  const allocate = fake.api.buffer;
  const nativeFlags = [];
  const code = new Uint8Array([1,2,3,4]); // Injected finalizer boundary; no DXIL execution in this test.
  Object.assign(fake.api, {
    requireShaderModel() {}, viewStride: () => 32,
    buffer(dev, bytes, heap, state, flags) { nativeFlags.push([heap, flags]); return allocate(dev, bytes, heap, state); },
    finalize({ hlsl, entryPoint, targetProfile }) {
      assert.equal(entryPoint, 'doe_main');
      assert.equal(targetProfile, 'cs_6_0');
      assert.match(hlsl, /StructuredBuffer<uint> b0 : register\(t3, space1\)/);
      assert.match(hlsl, /RWStructuredBuffer<uint> b1 : register\(u7, space3\)/);
      assert.match(hlsl, /GetDimensions/);
      return code;
    },
    createRoot(_, slots) { layout.push([...slots]); return own({}); },
    createPSO(_, root, blob) { assert.ok(fake.live.has(root)); assert.strictEqual(blob, code); return own({}); },
    createViewHeap(_, count) { assert.equal(count, 2); return own({}); },
    cpuBase: () => 4096n, gpuBase: () => 65536n,
    srv(_, buffer, words, slot) { assert.equal(buffer.state, 0x40); views.push(['srv', words, slot]); },
    uav(_, buffer, words, slot) { assert.equal(buffer.state, 0x8); views.push(['uav', words, slot]); },
    setRoot(list, root) { list.root = root; }, setPSO(list, pso) { list.pso = pso; },
    setHeap(list, heap) { list.heap = heap; }, setTable(_, base) { assert.equal(base, 65536n); },
    dispatch(list, ...counts) {
      const { root, pso, heap } = list;
      list.ops.push(() => {
        for (const item of [root, pso, heap]) assert.ok(fake.live.has(item));
        groups.push(counts);
      });
    },
    uavBarrier(_, buffer) { assert.equal(buffer.state, 8); barriers.push(buffer); },
  });
  const device = createBufferDevice(makeD3D12BufferDriver(fake.api), createComputeSurface);
  device.pushErrorScope('validation');
  const shader = device.createShaderModule({ code:
    '@group(1) @binding(3) var<storage,read> src:array<u32>; @group(3) @binding(7) var<storage,read_write> dst:array<u32>; ' +
    '@compute @workgroup_size(4) fn go(@builtin(global_invocation_id) id:vec3u){ dst[id.x]=src[id.x]+3u; }' });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: shader, entryPoint: 'go' } });
  const a = device.createBuffer({ size: 20, usage: 128 });
  const b = device.createBuffer({ size: 16, usage: 128 });
  const commands = device.createCommandEncoder();
  const pass = commands.beginComputePass();
  pass.setPipeline(pipeline);
  for (const [group, binding, buffer] of [[1, 3, a], [3, 7, b]]) {
    pass.setBindGroup(group, device.createBindGroup({ layout: pipeline.getBindGroupLayout(group), entries: [{ binding, resource: { buffer } }] }));
  }
  pass.dispatchWorkgroups(2); pass.dispatchWorkgroups(1, 2, 1); pass.end();
  fake.api.pause = true;
  device.queue.submit([commands.finish()]);
  a.destroy(); b.destroy();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(groups.length, 0);
  fake.api.pause = false;
  await device.queue.onSubmittedWorkDone();
  assert.equal(await device.popErrorScope(), null);
  assert.deepEqual(layout, [[1,3,0,3,7,1]]);
  assert.deepEqual(views, [['srv',5,4096n],['uav',4,4128n],['srv',5,4096n],['uav',4,4128n]]);
  assert.deepEqual(groups, [[2,1,1],[1,2,1]]);
  assert.equal(barriers.length, 2);
  assert.deepEqual(nativeFlags.slice(0,2), [[1,4],[1,4]]);
  assert.equal(fake.signals, 1);
  device.destroy();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fake.disposed);
});

test('failed native compute pipeline construction releases the new root signature', () => {
  const fake = fakeD3D();
  let releasedRoot;
  Object.assign(fake.api, {
    requireShaderModel() {}, viewStride: () => 32,
    finalize: () => new Uint8Array(4),
    createRoot() {
      releasedRoot = {};
      fake.live.add(releasedRoot);
      return releasedRoot;
    },
    createPSO() { throw new Error('PSO allocation failed'); },
  });
  const driver = makeD3D12BufferDriver(fake.api);
  try {
    assert.throws(() => driver.createComputePipeline({ bindings: [] }), /PSO allocation failed/);
    assert.ok(releasedRoot);
    assert.equal(fake.live.has(releasedRoot), false);
  } finally {
    driver.close();
  }
  assert.ok(fake.disposed);
});
