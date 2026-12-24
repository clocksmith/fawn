#!/usr/bin/env node
// A cube view may start at any array layer of its texture. Every layer of a
// texture holds its own number; sampling a view along the six axes must give
// the numbers of the six layers that the view covers, in WebGPU's face order.

import assert from 'node:assert/strict';
import { providerInfo, setupGlobals } from '../../src/index.js';

setupGlobals();
const adapter = await navigator.gpu.requestAdapter();
if (!adapter) {
  console.log('cube views: skipped (no adapter)');
  process.exit(0);
}
const device = await adapter.requestDevice();
device.addEventListener('uncapturederror', ({ error }) => { throw error; });
const LAYERS = 14, SIZE = 2;
const texture = device.createTexture({
  size: [SIZE, SIZE, LAYERS], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
});
for (let layer = 0; layer < LAYERS; layer += 1) {
  device.queue.writeTexture({ texture, origin: [0, 0, layer] }, new Uint8Array(SIZE * SIZE * 4).fill(layer * 10), { bytesPerRow: SIZE * 4 }, [SIZE, SIZE]);
}
const sampler = device.createSampler();
const output = device.createBuffer({ size: 64, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
const staging = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });

async function layersSeen(dimension, baseArrayLayer, cube) {
  const isArray = dimension === 'cube-array';
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var image: ${isArray ? 'texture_cube_array' : 'texture_cube'}<f32>;
    @group(0) @binding(1) var linear: sampler;
    @group(0) @binding(2) var<storage, read_write> output: array<u32>;
    @compute @workgroup_size(1) fn main() {
      var axes = array(vec3f(1, 0, 0), vec3f(-1, 0, 0), vec3f(0, 1, 0), vec3f(0, -1, 0), vec3f(0, 0, 1), vec3f(0, 0, -1));
      for (var i = 0; i < 6; i++) {
        output[i] = u32(round(textureSampleLevel(image, linear, axes[i], ${isArray ? `${cube}, ` : ''}0).r * 255 / 10));
      }
    }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  const view = texture.createView({ dimension, baseArrayLayer, arrayLayerCount: isArray ? 12 : 6 });
  const bindings = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: view }, { binding: 1, resource: sampler }, { binding: 2, resource: { buffer: output } }] });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindings);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, staging, 0, 24);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const seen = [...new Uint32Array(staging.getMappedRange(0, 24))];
  staging.unmap();
  return seen;
}

for (const [dimension, base, cube] of [
  ['cube', 0, 0], ['cube', 1, 0], ['cube', 6, 0], ['cube', 8, 0],
  ['cube-array', 0, 1], ['cube-array', 1, 0], ['cube-array', 2, 1],
]) {
  const first = base + cube * 6;
  assert.deepEqual(await layersSeen(dimension, base, cube), [0, 1, 2, 3, 4, 5].map(face => first + face),
    `cube ${cube} of a ${dimension} view from layer ${base}`);
}
device.destroy();
console.log(`ok: cube views start at any layer (${providerInfo().libraryFlavor ?? 'provider'})`);
