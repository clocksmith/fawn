// Exercise the public Vulkan texture frontend on the explicitly selected adapter.
import assert from 'node:assert/strict';
import { requestRawDevice } from '../provider.js';

const device = await requestRawDevice({ backend: 'vulkan', adapterType: process.argv[2] });
try {
  for (const dimension of ['2d', '3d']) {
    device.pushErrorScope('validation');
    const texture = device.createTexture({ dimension, size: [8, 4, 4], mipLevelCount: 3, format: 'rgba16uint', usage: 7 });
    assert.equal(texture.mipLevelCount, 3);
    assert.equal(texture.depthOrArrayLayers, 4);
    const z = dimension === '2d' ? 1 : 0;
    const input = Uint8Array.from({ length: 160 }, (_, i) => (i * 7 + 11) & 255);
    const expected = new Uint8Array(1024).fill(0xa5);
    for (let layer = 0; layer < 2; layer++) {
      for (let y = 0; y < 2; y++) {
        const src = 3 + (layer * 3 + y) * 22;
        const dst = (layer * 2 + y) * 256;
        expected.fill(0, dst, dst + 32);
        expected.set(input.subarray(src, src + 16), dst + 8);
      }
    }
    device.queue.writeTexture({ texture, mipLevel: 1, origin: [1, 0, z] }, input,
      { offset: 3, bytesPerRow: 22, rowsPerImage: 3 }, [2, 2, 2]);
    input.fill(0);
    texture.createView({ baseMipLevel: 1, mipLevelCount: 1 });
    const readback = device.createBuffer({ size: 1024, usage: 1 | 8 });
    device.queue.writeBuffer(readback, 0, new Uint8Array(1024).fill(0xa5));
    const encoder = device.createCommandEncoder();
    const target = device.createTexture({ dimension, size: [4, 2, 2], format: 'rgba16uint', usage: 3 });
    encoder.copyTextureToTexture({ texture, mipLevel: 1, origin: [0, 0, z] }, { texture: target }, [4, 2, 2]);
    encoder.copyTextureToBuffer({ texture: target },
      { buffer: readback, bytesPerRow: 256, rowsPerImage: 2 }, [4, 2, 2]);
    device.queue.submit([encoder.finish()]);
    texture.destroy();
    target.destroy();
    await readback.mapAsync(1);
    assert.deepEqual(new Uint8Array(readback.getMappedRange()), expected);
    readback.unmap();
    readback.destroy();
    assert.equal(await device.popErrorScope(), null);
  }
  console.log(JSON.stringify({ adapter: device.adapterInfo, dimensions: ['2d-array', '3d'], bytesVerified: 2048 }));
} finally {
  device.destroy();
}
