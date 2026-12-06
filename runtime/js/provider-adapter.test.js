import assert from 'node:assert/strict';
import test from 'node:test';
import { createGPU } from './provider.js';

test('createGPU rejects invalid backend/adapterType and WebIDL option errors', async () => {
  assert.throws(() => createGPU({ backend: 'metal', adapterType: 'software' }), TypeError);
  const gpu = createGPU({ backend: 'vulkan', adapterType: 'software' });
  await assert.rejects(gpu.requestAdapter('invalid'), TypeError);
  await assert.rejects(gpu.requestAdapter({ powerPreference: 'bad' }), TypeError);
});

test('adapter negotiation keeps an explicit provider and consumes each successful adapter once', {
  skip: !(process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI) ||
    process.env.DOE_JS_VULKAN_ADAPTER_TYPE !== 'software',
}, async () => {
  const gpu = createGPU({ backend: 'vulkan', adapterType: 'software' });
  const adapter = await gpu.requestAdapter({ forceFallbackAdapter: true });
  assert.equal(adapter.info.isFallbackAdapter, true);
  assert.ok(adapter.info.description);
  assert.ok(adapter.limits.maxTextureDimension2D >= 4096);
  assert.equal(await gpu.requestAdapter({ featureLevel: 'unknown' }), null);
  await assert.rejects(adapter.requestDevice('bad'), TypeError);
  await assert.rejects(adapter.requestDevice({ requiredFeatures: ['timestamp-query'] }), TypeError);
  await assert.rejects(adapter.requestDevice({ requiredLimits: { minUniformBufferOffsetAlignment: 255 } }),
    { name: 'OperationError' });
  await assert.rejects(adapter.requestDevice({ requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize + 1 } }),
    { name: 'OperationError' });
  const first = adapter.requestDevice({ label: 'candidate', defaultQueue: { label: 'main queue' } });
  const second = adapter.requestDevice();
  const device = await first;
  try {
    await assert.rejects(second, { name: 'OperationError' });
    assert.equal(device.label, 'candidate');
    assert.equal(device.queue.label, 'main queue');
    assert.equal(device.features.size, 0);
  } finally { device.destroy(); }
});
