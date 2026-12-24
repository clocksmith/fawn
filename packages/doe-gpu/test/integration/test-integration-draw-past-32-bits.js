// WebGPU limits a draw only by the buffers it reads. Without one, first + count may pass 32 bits, and that is no error.
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('draws past 32 bits');
device.addEventListener('uncapturederror', event => assert.fail(event.error.message));
const LAST = 0xffffffff;
const module = device.createShaderModule({ code: `
  @vertex fn vertex(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index & 1u) * 4.0 - 1.0, f32((index >> 1u) & 1u) * 4.0 - 1.0, 0.0, 1.0);
  }
  @fragment fn fragment() -> @location(0) vec4f { return vec4f(0.0, 1.0, 0.0, 1.0); }` });
const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
const indices = device.createBuffer({ size: 12, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
device.queue.writeBuffer(indices, 0, Uint32Array.of(0, 1, 2));
const readback = device.createBuffer({ size: 1024, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

for (const [name, draw] of Object.entries({
  vertices: pass => pass.draw(2, 1, LAST, 0),
  instances: pass => pass.draw(1, 2, 0, LAST),
  'indexed instances': pass => pass.drawIndexed(3, 2, 0, 0, LAST),
})) {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.setIndexBuffer(indices, 'uint32');
  draw(pass);
  pass.draw(3); // The rest of the submission runs too.
  pass.end();
  encoder.copyTextureToBuffer({ texture }, { buffer: readback, bytesPerRow: 256 }, [4, 4]);
  device.pushErrorScope('validation');
  device.queue.submit([encoder.finish()]);
  assert.equal((await device.popErrorScope())?.message, undefined, name);
  await readback.mapAsync(GPUMapMode.READ);
  assert.deepEqual([...new Uint8Array(readback.getMappedRange(0, 4))], [0, 255, 0, 255], name);
  readback.unmap();
}
console.log('ok: draws may count past 32 bits');
device.destroy();
