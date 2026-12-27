import assert from 'node:assert/strict';
import { bindAdapter, bindDevice, createBrowserRuntime, globals } from 'doe-gpu/browser';

const { GPUBufferUsage, GPUMapMode } = globals;
const runtime = createBrowserRuntime({ gpu: { requestAdapter: assert.fail } });
const limits = Object.freeze({ maxBufferSize: 512 * 1024 * 1024 });

// GPUDevice.limits is [SameObject]. A directly bound device has no requestDevice step to cache it.
for (const wrap of [bindDevice, runtime.bindDevice, native => new runtime.classes.DoeGPUDevice(native)]) {
  let reads = 0;
  let destroys = 0;
  const device = wrap({
    queue: {},
    get limits() {
      assert.equal(destroys, 0, 'limits must be read while the native device is live');
      reads++;
      return limits;
    },
    createBuffer: assert.fail,
    destroy() { destroys++; },
  });
  device.destroy();
  device.destroy();

  // A mapped-at-creation buffer gets its host mapping even when the device is lost.
  const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
  const range = buffer.getMappedRange();
  assert.equal(range.byteLength, 16);
  buffer.unmap();
  assert.equal(range.byteLength, 0);
  const retained = device.limits;
  assert.equal(retained, limits);

  const read = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  await assert.rejects(read.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
  assert.equal(device.limits, retained);
  assert.equal(reads, 1);
  assert.equal(destroys, 1);
}

// A device requested from an adapter keeps the negotiated limits, even if the adapter supports more.
const adapter = bindAdapter({
  limits: { maxBufferSize: 2 * limits.maxBufferSize },
  features: new Set(),
  async requestDevice() {
    return { queue: {}, get limits() { assert.fail('already supplied by the adapter'); }, destroy() {} };
  },
});
const requested = await adapter.requestDevice({ requiredLimits: limits });
const negotiated = requested.limits;
requested.destroy();
assert.equal(requested.limits, negotiated);
assert.equal(negotiated.maxBufferSize, limits.maxBufferSize);
console.log('ok: browser device limits survive destruction');
