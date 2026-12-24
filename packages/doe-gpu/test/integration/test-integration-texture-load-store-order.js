#!/usr/bin/env node
// An invocation's loads and stores of one texel in a read_write storage texture take effect in the order of the
// program. The texture is large, because a small one hides stores that overtake a load or reach it late.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const SIZE = 256;
const ROUNDS = 4;
const RUNS = 12;
const WORKGROUP_SIZE = 4;

const CODE = `
@group(0) @binding(0) var image: texture_storage_2d<r32uint, read_write>;
@group(0) @binding(1) var<storage, read_write> sums: array<u32>;
@compute @workgroup_size(${WORKGROUP_SIZE}, ${WORKGROUP_SIZE}) fn main(@builtin(global_invocation_id) id: vec3u) {
  var sum = 0u;
  for (var round = 1u; round <= ${ROUNDS}; round++) {
    textureStore(image, id.xy, vec4u(id.x + round));
    sum = sum * 3 + textureLoad(image, id.xy).x - id.x;
  }
  sums[id.x + id.y * ${SIZE}] = sum;
}`;

const device = await requestNativeDeviceOrSkip('texture load and store order');
const module = device.createShaderModule({ code: CODE });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
let expected = 0;
for (let round = 1; round <= ROUNDS; round++) expected = expected * 3 + round;

const size = SIZE * SIZE * Uint32Array.BYTES_PER_ELEMENT;
for (let run = 0; run < RUNS; run++) {
  const texture = device.createTexture({ size: [SIZE, SIZE], format: 'r32uint', usage: GPUTextureUsage.STORAGE_BINDING });
  const sums = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: { buffer: sums } }],
  }));
  pass.dispatchWorkgroups(SIZE / WORKGROUP_SIZE, SIZE / WORKGROUP_SIZE);
  pass.end();
  encoder.copyBufferToBuffer(sums, 0, read, 0, size);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const wrong = new Uint32Array(read.getMappedRange()).reduce((count, sum) => count + (sum !== expected), 0);
  assert.equal(wrong, 0, `texels with a wrong load in run ${run}`);
  read.unmap();
  for (const resource of [texture, sums, read]) resource.destroy();
}
device.destroy();
console.log('ok: loads and stores of a read_write storage texture stay in order');
