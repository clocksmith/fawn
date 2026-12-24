// The choice of a backend, and how an adapter gives out its one device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createGPUObject } from './gpu-adapter.js';
import { createGPU, interfaces, isDevice, releaseAdapter, resolveHost } from './provider.js';
import { skipReason } from './tests/frontend-fixture.js';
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
