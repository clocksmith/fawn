// The choice of a backend, and how an adapter gives out its one device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createGPUObject } from './gpu-adapter.js';
import { createGPU, interfaces, isDevice, releaseAdapter, releaseBindGroup, resolveHost } from './provider.js';
import { gpuWithDriver, skipReason, validationError } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';

test('an unknown backend or adapter type is refused before anything opens', () => {
  for (const options of [{ backend: 'opengl' }, { adapterType: 'cpu' }, { backend: 'metal', adapterType: 'software' }]) {
    assert.throws(() => createGPU(options), TypeError, JSON.stringify(options));
  }
  assert.throws(() => createGPU({ abiPath: '/missing/library.node' }), { code: 'DOE_JS_LIBRARY_MISSING' });
});

testUnless(skipReason())('an adapter checks the request and gives out one device', async () => {
  const gpu = createGPU();
  await assert.rejects(gpu.requestAdapter('invalid'), TypeError);
  await assert.rejects(gpu.requestAdapter({ powerPreference: 'bad' }), TypeError);
  assert.equal(await gpu.requestAdapter({ featureLevel: 'unknown' }), null);

  const adapter = await gpu.requestAdapter();
  assert.ok(adapter instanceof interfaces.GPUAdapter);
  assert.ok(adapter.info.description);
  assert.ok(adapter.limits.maxTextureDimension2D >= 8192, 'the default limit of WebGPU');
  await assert.rejects(adapter.requestDevice('bad'), TypeError);
  await assert.rejects(adapter.requestDevice({ requiredFeatures: ['no-such-feature'] }), TypeError);
  await assert.rejects(adapter.requestDevice({ requiredLimits: { minUniformBufferOffsetAlignment: 255 } }), { name: 'OperationError' });
  await assert.rejects(adapter.requestDevice({ requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize + 1 } }), { name: 'OperationError' });

  const first = adapter.requestDevice({ label: 'candidate', defaultQueue: { label: 'main queue' } });
  const second = adapter.requestDevice();
  const device = await first;
  try {
    await assert.rejects(second, { name: 'OperationError' });
    assert.ok(isDevice(device));
    assert.equal(device.label, 'candidate');
    assert.equal(device.queue.label, 'main queue');
    const extra = [...device.features].filter(name => name !== 'core-features-and-limits');
    assert.deepEqual(extra, [], 'features the app did not ask for stay off');
  } finally { device.destroy(); }
});

testUnless(skipReason())('an unused adapter closes once when it is released, and a used one stays with its device', async () => {
  const { module, libraryPath, adapterType } = resolveHost();
  const { openAdapter } = await import(`./${module}`);
  let closes = 0;
  const gpu = createGPUObject(async () => {
    const adapter = await openAdapter({ abiPath: libraryPath, adapterType });
    return { ...adapter, close() { closes++; adapter.close(); } };
  });
  const unused = await gpu.requestAdapter();
  assert.equal('destroy' in unused, false, 'WebGPU has no such method; doe-gpu adds it to its own adapters');
  releaseAdapter(unused);
  releaseAdapter(unused);
  assert.equal(closes, 1);
  await assert.rejects(unused.requestDevice(), { name: 'OperationError', message: /destroyed/ });

  const used = await gpu.requestAdapter();
  const opening = used.requestDevice();
  releaseAdapter(used);
  const device = await opening;
  releaseAdapter(used);
  device.createBuffer({ size: 4, usage: 8 });
  await device.queue.onSubmittedWorkDone();
  device.destroy();
  assert.equal(closes, 1, 'the driver closes the native side of a used adapter');
});

testUnless(skipReason())('a released bind group goes back to the driver once, and work that is running keeps it', async () => {
  let returned = 0;
  const adapter = await gpuWithDriver(driver => {
    const release = driver.releaseBindGroup;
    driver.releaseBindGroup = group => { returned++; release?.call(driver, group); };
  }).requestAdapter();
  const device = await adapter.requestDevice();
  try {
    const module = device.createShaderModule({ code: `@group(0) @binding(0) var<storage, read_write> out: array<u32>;
      @compute @workgroup_size(1) fn main() { out[0] += 1; }` });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
    const buffer = device.createBuffer({ size: 4, usage: 0x80 | 0x4 }), read = device.createBuffer({ size: 4, usage: 0x8 | 0x1 });
    const encode = group => {
      const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(buffer, 0, read, 0, 4);
      return encoder.finish();
    };
    const ROUNDS = 200; // more than the driver makes at a time, so that released ones are used again
    let last;
    for (let round = 0; round < ROUNDS; round++) {
      last = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });
      device.queue.submit([encode(last)]);
      releaseBindGroup(last);
      releaseBindGroup(last);
    }
    assert.equal(returned, ROUNDS);
    assert.ok(await validationError(device, () => encode(last)));
    const late = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });
    const unused = encode(late);
    device.queue.submit([encode(late)]);
    releaseBindGroup(late);
    assert.match(await validationError(device, () => device.queue.submit([unused])) ?? '', /released/);
    await read.mapAsync(1);
    assert.equal(new Uint32Array(read.getMappedRange())[0], ROUNDS + 1);
  } finally { device.destroy(); }
});

testUnless(skipReason())('destroying a buffer releases the bind groups that the engine made for it', async () => {
  let made = 0, returned = 0;
  const adapter = await gpuWithDriver(driver => {
    const create = driver.createBindGroup, release = driver.releaseBindGroup;
    driver.createBindGroup = options => { made++; return create.call(driver, options); };
    driver.releaseBindGroup = group => { returned++; release?.call(driver, group); };
  }).requestAdapter();
  const device = await adapter.requestDevice();
  try {
    const module = device.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
    const ROUNDS = 5;
    for (let round = 0; round < ROUNDS; round++) {
      const counts = device.createBuffer({ size: 12, usage: 0x100 | 0x8 });
      const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.dispatchWorkgroupsIndirect(counts, 0); // checked by a pass of the engine, which binds the buffer
      pass.end();
      device.queue.submit([encoder.finish()]);
      counts.destroy();
    }
    await device.queue.onSubmittedWorkDone();
    assert.equal(made, ROUNDS);
    assert.equal(returned, ROUNDS);
  } finally { device.destroy(); }
});
