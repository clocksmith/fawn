// Compare every texel and untouched byte between rows after real Vulkan render passes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { openDevice } from './tests/open-device.js';

const mode = process.argv[2];
assert.ok(
  ['software', 'hardware', 'c-vulkan-software', 'c-vulkan-hardware'].includes(mode),
  'select a Vulkan adapter type or an explicit C control',
);
const control = mode.startsWith('c-vulkan-');
const fallback = mode === 'c-vulkan-software';
if (control) assert.ok(process.env.DOE_WEBGPU_LIB, 'select the C control library explicitly');
const provider = control ? await import('../../packages/doe-gpu/src/native.js') : null;
const device = control
  ? await provider.requestDevice({ adapterOptions: { backend: 'vulkan', forceFallbackAdapter: fallback } })
  : await openDevice({ backend: 'vulkan', adapterType: mode });
try {
  if (control) {
    assert.equal(provider.providerInfo().libraryFlavor, 'doe-c');
    assert.equal(device.adapterInfo.isFallbackAdapter, fallback, 'C control selected the wrong adapter class');
  }
  const width = 7,
    height = 3,
    pitch = 256,
    plane = pitch * height;
  const black = [0, 0, 0, 0];
  const orange = [255, 85, 17, 204];
  const blue = [17, 34, 255, 68];
  const oracle = [black, orange, orange, black, blue];
  const texture = device.createTexture({
    size: [width, height],
    format: 'rgba8unorm',
    usage: 16 | 1,
  });
  const view = texture.createView({ usage: 16 });
  const output = device.createBuffer({ size: plane * oracle.length, usage: 1 | 8 });
  const expected = new Uint8Array(output.size).fill(0xb7);
  device.queue.writeBuffer(output, 0, expected);
  device.pushErrorScope('validation');
  let encoder = device.createCommandEncoder();
  function pass(number, attachment) {
    const pass = encoder.beginRenderPass({ colorAttachments: [attachment] });
    pass.end();
    encoder.copyTextureToBuffer(
      { texture },
      { buffer: output, offset: number * plane, bytesPerRow: pitch },
      [width, height],
    );
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++)
        expected.set(oracle[number], number * plane + y * pitch + x * 4);
    }
  }
  pass(0, { view, loadOp: 'load', storeOp: 'store' });
  const clear = orange.map((n) => n / 255);
  pass(1, { view, loadOp: 'clear', storeOp: 'store', clearValue: clear });
  clear.fill(0);
  device.queue.submit([encoder.finish()]);
  encoder = device.createCommandEncoder();
  pass(2, { view: texture, loadOp: 'load', storeOp: 'store' });
  pass(3, { view, loadOp: 'load', storeOp: 'discard' });
  pass(4, {
    view,
    loadOp: 'clear',
    storeOp: 'store',
    clearValue: { r: 1 / 15, g: 2 / 15, b: 1, a: 4 / 15 },
  });
  device.queue.submit([encoder.finish()]);
  texture.destroy();
  await output.mapAsync(1);
  const actual = new Uint8Array(output.getMappedRange());
  assert.deepEqual(actual, expected);
  assert.equal(await device.popErrorScope(), null);
  console.log(
    JSON.stringify({
      provider: control ? 'doe-c' : 'doe-js',
      backend: 'vulkan',
      adapter: device.adapterInfo,
      width,
      height,
      renderPasses: oracle.length,
      bytes: actual.length,
      sha256: createHash('sha256').update(actual).digest('hex'),
    }),
  );
  output.unmap();
  output.destroy();
} finally {
  device.destroy();
}
