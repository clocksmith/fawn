#!/usr/bin/env node
// Many render pipelines that share one fragment shader: each one draws with its own vertex shader, however many shaders
// the runtime has compiled since it first saw the shared one.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('many pipelines');
const { GPUBufferUsage: B, GPUMapMode: M, GPUTextureUsage: T } = globalThis;
const COUNT = 300; // pipeline i draws the value i to pixel i
const valueOf = i => i + 1;

device.pushErrorScope('internal');
device.pushErrorScope('validation');
const fragment = { module: device.createShaderModule({
  code: '@fragment fn fs(@location(0) @interpolate(flat, either) value: u32) -> @location(0) u32 { return value; }',
}), targets: [{ format: 'r32uint' }] };
const pipelines = Array.from({ length: COUNT }, (_, i) => device.createRenderPipeline({
  layout: 'auto', fragment, vertex: { module: device.createShaderModule({ code: `
    struct Out { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) value: u32 }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
      return Out(vec4f(f32(i == 1u) * 4.0 - 1.0, f32(i == 2u) * 4.0 - 1.0, 0.0, 1.0), ${valueOf(i)}u);
    }` }) },
}));
const texture = device.createTexture({ size: [COUNT, 1], format: 'r32uint', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
const bytesPerRow = Math.ceil(COUNT * 4 / 256) * 256;
const result = device.createBuffer({ size: bytesPerRow, usage: B.COPY_DST | B.MAP_READ });
const encoder = device.createCommandEncoder();
const pass = encoder.beginRenderPass({
  colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }],
});
pipelines.forEach((pipeline, i) => {
  pass.setPipeline(pipeline);
  pass.setScissorRect(i, 0, 1, 1);
  pass.draw(3);
});
pass.end();
encoder.copyTextureToBuffer({ texture }, { buffer: result, bytesPerRow }, [COUNT, 1]);
device.queue.submit([encoder.finish()]);
for (const kind of ['validation', 'internal']) assert.equal((await device.popErrorScope())?.message, undefined, kind);
await result.mapAsync(M.READ);
assert.deepEqual([...new Uint32Array(result.getMappedRange(), 0, COUNT)], pipelines.map((_, i) => valueOf(i)));
device.destroy();
console.log(`ok: ${COUNT} pipelines with one fragment shader each draw with their own vertex shader`);
