// The choice of a backend, and how an adapter gives out its one device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createGPU, interfaces, isDevice } from './provider.js';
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
