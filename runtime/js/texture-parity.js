// Upload two rows with source padding and copy a subregion; compare every output byte including untouched rows/gaps.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { requestRawDevice } from './provider.js';

const backend = process.argv[2], adapterType = process.argv[3] ?? 'software';
let device;
if (backend === 'c-vulkan') {
  assert.ok(['software', 'hardware'].includes(adapterType));
  assert.ok(process.env.DOE_WEBGPU_LIB, 'select the C control library explicitly');
  const control = await import('../../packages/doe-gpu/src/native.js');
  const fallback = adapterType === 'software';
  device = await control.requestRawDevice({ adapterOptions: { backend: 'vulkan', forceFallbackAdapter: fallback } });
  assert.equal(control.providerInfo().libraryFlavor, 'doe-c');
  assert.equal(device.adapterInfo.backendType, 6);
  assert.equal(device.adapterInfo.isFallbackAdapter, fallback);
} else {
  device = await requestRawDevice({ backend, adapterType });
}
try {
  device.pushErrorScope('validation');
  const texture = device.createTexture({ size: [5, 3], format: 'rgba8unorm', usage: 7 });
  const view = texture.createView(), sampler = device.createSampler();
  assert.ok(view && sampler);
  const input = Uint8Array.from({ length: 32 }, (_, i) => (37 * i + 9) & 255);
  const unchanged = input.slice();
  device.queue.writeTexture({ texture, origin: [1, 1] }, input, { offset: 4, bytesPerRow: 16 }, [3, 2]);
  input.fill(0);
  const src = device.createBuffer({ size: 256, usage: 4 | 8 });
  device.queue.writeBuffer(src, 0, Uint8Array.of(5, 6, 7, 8));
  const output = device.createBuffer({ size: 1024, usage: 1 | 8 });
  const sentinel = new Uint8Array(1024).fill(0xa5);
  device.queue.writeBuffer(output, 0, sentinel);
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToTexture({ buffer: src }, { texture, origin: [4, 0] }, [1, 1]);
  encoder.copyTextureToBuffer({ texture }, { buffer: output, offset: 256, bytesPerRow: 256 }, [5, 3]);
  device.queue.submit([encoder.finish()]);
  texture.destroy(); src.destroy();
  await output.mapAsync(1);
  const bytes = new Uint8Array(output.getMappedRange()).slice(), expected = sentinel.slice();
  for (let y = 0; y < 3; y++) expected.fill(0, 256 + y * 256, 276 + y * 256);
  expected.set([5, 6, 7, 8], 272);
  expected.set(unchanged.subarray(4,16), 516);
  expected.set(unchanged.subarray(20,32), 772);
  assert.deepEqual(bytes, expected);
  output.unmap(); output.destroy();
  assert.equal(await device.popErrorScope(), null);
  console.log(JSON.stringify({ backend, adapter: device.adapterInfo, format: 'rgba8unorm', texture: [5,3], bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') }));
} finally { device.destroy(); }
