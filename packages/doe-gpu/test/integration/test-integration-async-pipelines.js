#!/usr/bin/env node
// Many compute pipelines requested at once: each promise gives its own pipeline, and a wrong one rejects without an error
// at the device. A worker that ends, and a device that is destroyed, while pipelines are still being created do no harm.

import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const COUNT = 48;
const FACTOR = 1000;

const device = await requestNativeDeviceOrSkip('async pipelines');
const { GPUBufferUsage: B, GPUMapMode: M } = globalThis;

const request = (i, constants = { factor: FACTOR }, layout = 'auto') => device.createComputePipelineAsync({
  label: `pipeline ${i}`,
  layout,
  compute: {
    module: device.createShaderModule({ code: `
      override factor: u32 = 0;
      @group(0) @binding(0) var<storage, read_write> words: array<u32>;
      @compute @workgroup_size(1) fn entry${i}() { words[${i}] = ${i} + factor; }` }),
    entryPoint: `entry${i}`,
    constants,
  },
});

if (!isMainThread) {
  for (let i = 0; i < COUNT; i++) request(i).catch(() => {});
  parentPort.postMessage('started');
} else {
  const uncaptured = [];
  device.onuncapturederror = event => uncaptured.push(event.error.message);
  device.pushErrorScope('internal');
  device.pushErrorScope('validation');
  const refused = assert.rejects(request(COUNT, { missing: 1 }), { name: 'GPUPipelineError', reason: 'validation' });
  const pipelines = await Promise.all(Array.from({ length: COUNT }, (_, i) => request(i)));
  await refused;
  await assert.rejects(request(COUNT, {}, device.createPipelineLayout({ bindGroupLayouts: [] })),
    { name: 'GPUPipelineError', reason: 'validation' });

  const words = device.createBuffer({ size: COUNT * 4, usage: B.STORAGE | B.COPY_SRC });
  const result = device.createBuffer({ size: COUNT * 4, usage: B.COPY_DST | B.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pipelines.forEach((pipeline, i) => {
    assert.equal(pipeline.label, `pipeline ${i}`);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: words } }],
    }));
    pass.dispatchWorkgroups(1);
  });
  pass.end();
  encoder.copyBufferToBuffer(words, 0, result, 0, COUNT * 4);
  device.queue.submit([encoder.finish()]);
  await result.mapAsync(M.READ);
  assert.deepEqual([...new Uint32Array(result.getMappedRange())], pipelines.map((_, i) => i + FACTOR));
  for (const kind of ['validation', 'internal']) assert.equal((await device.popErrorScope())?.message, undefined, kind);

  for (const end of ['by itself', 'terminated']) {
    const worker = new Worker(fileURLToPath(import.meta.url));
    const exited = new Promise(resolve => { worker.once('exit', resolve); });
    worker.once('error', error => { throw error; });
    await new Promise(resolve => { worker.once('message', resolve); });
    if (end === 'terminated') await worker.terminate(); // Its exit code is 1 in Node and 0 in Bun.
    else assert.equal(await exited, 0);
    await exited;
  }

  const late = Array.from({ length: COUNT }, (_, i) => request(i));
  device.destroy();
  assert.equal((await Promise.all(late)).length, COUNT); // A lost device gives invalid pipelines, not errors.
  assert.deepEqual(uncaptured, []);
  for (let i = 0; i < COUNT; i++) request(i).catch(() => {}); // The program ends meanwhile.
  console.log(`ok: ${COUNT} pipelines requested at once`);
}
