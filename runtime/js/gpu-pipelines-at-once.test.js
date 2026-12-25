// Many pipelines that an application asks for at the same time. Drivers may build them on other threads.
import assert from 'node:assert/strict';
import { GPUBufferUsage, GPUMapMode } from './gpu-constants.js';
import { createGPU } from './provider.js';
import { deviceTest } from './tests/frontend-fixture.js';

const COUNT = 200; // more than the native drivers keep shaders for
const SAME = 4; // calls that ask for the same shader

const addShader = (value) => `@group(0) @binding(0) var<storage, read_write> total: array<u32, 2>;
  @compute @workgroup_size(1) fn main() { total[0] += ${value}u; total[1] += total[0] % 7u; }`;

const describe = (device, value) => ({ layout: 'auto', compute: { module: device.createShaderModule({ code: addShader(value) }) } });

async function totalOf(device, pipelines) {
  const { STORAGE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
  const total = device.createBuffer({ size: 8, usage: STORAGE | COPY_SRC });
  const readback = device.createBuffer({ size: 8, usage: COPY_DST | MAP_READ });
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  for (const pipeline of pipelines) {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: total } }] }));
    pass.dispatchWorkgroups(1);
  }
  pass.end();
  encoder.copyBufferToBuffer(total, 0, readback, 0, 8);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  return new Uint32Array(readback.getMappedRange())[0];
}

deviceTest('pipelines asked for at once all work, also next to one that is made at once', async (device) => {
  const values = Array.from({ length: COUNT }, (_, i) => Math.floor(i / SAME) + 1);
  const waits = values.map((value) => device.createComputePipelineAsync(describe(device, value)));
  const last = device.createComputePipeline(describe(device, values.at(-1))); // its shader may be waiting for a thread
  const pipelines = await Promise.all(waits);
  assert.equal(await totalOf(device, [...pipelines, last]), values.reduce((sum, value) => sum + value) + values.at(-1));
});

deviceTest('pipelines with different shaders do not lose their code to each other', async (device) => {
  const values = Array.from({ length: COUNT }, (_, i) => i + 1);
  const pipelines = await Promise.all(values.map((value) => device.createComputePipelineAsync(describe(device, value))));
  assert.equal(await totalOf(device, pipelines), COUNT * (COUNT + 1) / 2);
});

deviceTest('a device that is destroyed meanwhile still answers every call', async () => {
  const device = await (await createGPU().requestAdapter()).requestDevice();
  const waits = Array.from({ length: COUNT }, (_, i) => device.createComputePipelineAsync(describe(device, i + 1)));
  setTimeout(() => device.destroy(), 1);
  const pipelines = await Promise.all(waits);
  assert.equal(pipelines.length, COUNT);
  assert.equal((await device.lost).reason, 'destroyed');
});
