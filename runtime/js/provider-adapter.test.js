import assert from 'node:assert/strict';
import test from 'node:test';
import { createGPU } from './provider.js';

test('adapter negotiation keeps an explicit provider and consumes each successful adapter once', {
  skip: !(process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI) ||
    process.env.DOE_JS_VULKAN_ADAPTER_TYPE !== 'software',
}, async () => {
  const gpu = createGPU({ backend: 'vulkan', adapterType: 'software' });
  const adapter = await gpu.requestAdapter({ forceFallbackAdapter: true });
  assert.equal(adapter.info.isFallbackAdapter, true);
  assert.ok(adapter.info.description);
  await assert.rejects(adapter.requestDevice({ requiredFeatures: ['timestamp-query'] }), TypeError);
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
