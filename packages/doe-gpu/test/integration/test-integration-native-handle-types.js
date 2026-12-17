import assert from 'node:assert/strict';
import { create, createNativeDirect, globals } from '../../src/native.js';
import { loadNativeAddon } from './native-addon-test-helper.js';

const usage = globals.GPUBufferUsage;
const mode = globals.GPUMapMode;
const payload = new Uint32Array([11, 22, 33, 44]);

// 1. Native-direct handles must reject mismatched Doe objects where a buffer or command buffer is required.
const ndGpu = createNativeDirect();
const ndAdapter = await ndGpu.requestAdapter();
const ndDevice = await ndAdapter.requestDevice();
const ndBuf = ndDevice.createBuffer({ size: payload.byteLength, usage: usage.STORAGE | usage.COPY_DST | usage.COPY_SRC });
const ndRead = ndDevice.createBuffer({ size: payload.byteLength, usage: usage.MAP_READ | usage.COPY_DST });
const ndShader = ndDevice.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
const ndLayout = ndDevice.createBindGroupLayout({ entries: [] });
try {
  ndDevice.queue.writeBuffer(ndBuf, 0, payload);
  const enc = ndDevice.createCommandEncoder();
  enc.copyBufferToBuffer(ndBuf, 0, ndRead, 0, payload.byteLength);
  ndDevice.queue.submit([enc.finish()]);
  await ndRead.mapAsync(mode.READ);
  assert.deepEqual([...new Uint32Array(ndRead.getMappedRange().slice(0))], [...payload]);
  ndRead.unmap();

  for (const [label, wrong] of [
    ['queue', ndDevice.queue],
    ['device', ndDevice],
    ['adapter', ndAdapter],
    ['shaderModule', ndShader],
    ['bindGroupLayout', ndLayout],
  ]) {
    assert.throws(() => ndDevice.queue.writeBuffer(wrong, 0, payload),
      /queue\.writeBuffer requires queue and buffer/, `nativeDirect writeBuffer accepted ${label}`);
    assert.throws(() => ndDevice.queue.writeBufferBatch([{ buffer: wrong, offset: 0, data: payload }]),
      /requires buffer/, `nativeDirect writeBufferBatch accepted ${label}`);
    const enc2 = ndDevice.createCommandEncoder();
    assert.throws(() => enc2.copyBufferToBuffer(wrong, 0, ndRead, 0, payload.byteLength),
      /copyBufferToBuffer requires encoder and buffers/, `nativeDirect copyBufferToBuffer accepted ${label}`);
    enc2.finish();
  }
  assert.throws(() => ndDevice.queue.submit([ndBuf]),
    /requires an unsubmitted command buffer/, 'nativeDirect queue.submit accepted buffer');
} finally {
  ndBuf.destroy();
  ndRead.destroy();
  ndDevice.destroy();
}

// 2. Raw addon boundary must reject mismatched Doe handle types and survive readback queue-wait timeouts.
const fsGpu = create();
const fsAdapter = await fsGpu.requestAdapter({ backend: process.platform === 'darwin' ? 'metal' : 'vulkan' });
const fsDevice = await fsAdapter.requestDevice();
const addon = await loadNativeAddon();
const rawBuf = addon.createBuffer(fsDevice._native, { size: payload.byteLength, usage: usage.MAP_READ | usage.COPY_DST });
const fsTex = fsDevice.createTexture({
  size: [4, 4, 1],
  format: 'rgba8unorm',
  usage: globals.GPUTextureUsage.COPY_DST | globals.GPUTextureUsage.TEXTURE_BINDING,
});
const unrelatedInstance = addon.createInstance();
try {
  assert.throws(() => addon.queueWriteBuffer(fsDevice.queue._native, fsTex._native, 0, payload),
    /queueWriteBuffer requires queue and buffer/, 'addon queueWriteBuffer accepted texture handle');
  assert.throws(() => addon.queueWriteBuffer(rawBuf, rawBuf, 0, payload),
    /queueWriteBuffer requires queue and buffer/, 'addon queueWriteBuffer accepted buffer as queue');
  assert.throws(() => addon.commandEncoderCopyBufferToBuffer(fsDevice.queue._native, rawBuf, 0, rawBuf, 0, payload.byteLength),
    /commandEncoderCopyBufferToBuffer requires encoder and buffers/, 'addon copyBufferToBuffer accepted queue as encoder');

  // Trigger a queue-wait timeout in bufferMapReadCopyUnmap by pumping an unrelated instance, then drain
  // the real instance so the late callback delivers after the timed-out C call frame has returned.
  addon.queueWriteBuffer(fsDevice.queue._native, rawBuf, 0, payload);
  addon.setTimeoutMs(1);
  assert.throws(
    () => addon.bufferMapReadCopyUnmap(unrelatedInstance, fsDevice.queue._native, rawBuf, mode.READ, 0, payload.byteLength, true),
    /timed out/i,
  );
  addon.setTimeoutMs(5000);
  const readback = addon.bufferMapReadCopyUnmap(fsDevice._instance, fsDevice.queue._native, rawBuf, mode.READ, 0, payload.byteLength, true);
  assert.deepEqual([...new Uint32Array(readback.bytes ?? readback)], [...payload]);
} finally {
  addon.setTimeoutMs(5000);
  addon.instanceRelease(unrelatedInstance);
  addon.bufferRelease(rawBuf);
  fsTex.destroy();
  fsDevice.destroy();
}

console.log('test-integration-native-handle-types: ok');
