#!/usr/bin/env node
// After device.destroy() WebGPU makes the device inert: creation still returns
// objects of the right class, queue and encoder operations do nothing,
// popErrorScope resolves null, mapAsync rejects with AbortError, and nothing
// throws or generates an error. Whether those objects are valid cannot be
// observed (section 22), so these checks use them instead.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('device lost');
const {
  GPUBindGroupLayout, GPUBufferUsage, GPUCommandBuffer, GPUComputePipeline, GPUMapMode, GPURenderBundle, GPUShaderStage,
  GPUTextureUsage, GPUTextureView,
} = globalThis;

const code = '@compute @workgroup_size(1) fn main() {}\n'
  + '@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0); }\n'
  + '@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }';
const texture = device.createTexture({
  size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
});
const buffer = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
const readable = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
const recordedBefore = device.createCommandEncoder();
recordedBefore.copyBufferToBuffer(buffer, 0, buffer, 32, 16);

const events = [];
device.addEventListener('uncapturederror', (event) => events.push(event.error));
const lost = device.lost;
device.destroy();
assert.equal((await lost).reason, 'destroyed');

// The CTS pushes scopes before a test and pops them after it.
device.pushErrorScope('validation');
const created = {
  GPUBuffer: device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST }),
  GPUTexture: device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING }),
  GPUTextureView: texture.createView(),
  GPUSampler: device.createSampler(),
  GPUBindGroupLayout: device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: {} }] }),
  GPUPipelineLayout: device.createPipelineLayout({ bindGroupLayouts: [] }),
  GPUShaderModule: device.createShaderModule({ code }),
  GPUQuerySet: device.createQuerySet({ type: 'occlusion', count: 1 }),
  GPURenderBundleEncoder: device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] }),
};
const module = created.GPUShaderModule;
const compute = { layout: 'auto', compute: { module } };
created.GPUBindGroup = device.createBindGroup({ layout: created.GPUBindGroupLayout, entries: [] });
created.GPUComputePipeline = device.createComputePipeline(compute);
created.GPURenderPipeline = device.createRenderPipeline({
  layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] },
});
for (const [name, object] of Object.entries(created)) {
  assert(object instanceof globalThis[name], `creation on a lost device returns a ${name}`);
}
assert(await device.createComputePipelineAsync(compute) instanceof GPUComputePipeline, 'async creation resolves on a lost device');
assert(created.GPUTexture.createView() instanceof GPUTextureView);
assert(created.GPUComputePipeline.getBindGroupLayout(0) instanceof GPUBindGroupLayout);
console.log('ok: creation on a lost device returns objects that later calls accept');

const mapped = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
assert.equal(mapped.getMappedRange().byteLength, 16, 'mappedAtCreation still yields a mapping');
mapped.unmap();
// The refusal comes after the app's own code, and is the same for a range that could never be mapped.
for (const offset of [0, 3]) {
  const refusal = assert.rejects(readable.mapAsync(GPUMapMode.READ, offset), (error) => error.name === 'AbortError');
  assert.equal(readable.mapState, 'pending');
  await refusal;
  assert.equal(readable.mapState, 'unmapped');
}
console.log('ok: mappedAtCreation maps host memory and mapAsync rejects with AbortError');

const bundleEncoder = created.GPURenderBundleEncoder;
bundleEncoder.draw(3);
const bundle = bundleEncoder.finish();
assert(bundle instanceof GPURenderBundle);
const encoder = device.createCommandEncoder();
encoder.copyBufferToBuffer(buffer, 0, buffer, 32, 16);
encoder.clearBuffer(buffer);
const computePass = encoder.beginComputePass();
computePass.setPipeline(created.GPUComputePipeline);
computePass.setBindGroup(0, created.GPUBindGroup);
computePass.dispatchWorkgroups(1);
computePass.end();
const render = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
render.setViewport(0, 0, 1, 1, 0, 1);
render.draw(3);
render.executeBundles([bundle]);
render.end();
const commands = encoder.finish();
const before = recordedBefore.finish();
const again = recordedBefore.finish();
for (const finished of [commands, before, again]) assert(finished instanceof GPUCommandBuffer, 'finish() does not throw on a lost device');
computePass.end();
render.end();
device.queue.submit([commands, before, again]);
device.queue.writeBuffer(buffer, 0, new Uint32Array(4));
device.queue.writeTexture({ texture }, new Uint8Array(64), { bytesPerRow: 16 }, [4, 4]);
await device.queue.onSubmittedWorkDone();
console.log('ok: encoders and queue operations on a lost device do nothing');

assert.equal(await device.popErrorScope(), null);
assert.equal(await device.popErrorScope(), null, 'a pop past the stack resolves null on a lost device');
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(events.length, 0, `a lost device generates no errors, got ${events.map((error) => error.message)}`);
console.log('ok: a lost device generates no errors and pops resolve null');
