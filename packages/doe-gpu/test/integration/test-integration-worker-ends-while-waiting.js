#!/usr/bin/env node
// A worker thread may end while its GPU work runs and it waits for that work: the provider's own thread
// notices the end later, when the worker's environment is gone. That must reach nobody and harm nothing,
// and other threads keep their devices. In the first round only the worker has loaded the package, so Node
// unloads the addon with it.

import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';

const ROUNDS = 6;
const WORDS = 64 * 1024;
const BYTES = WORDS * Uint32Array.BYTES_PER_ELEMENT;
const DISPATCHES = 40; // Some milliseconds of work on a fast GPU.
const LOOPS = 1000; // In one dispatch, so that a software driver also ends soon.
const AFTERWARDS_MS = 500; // For the GPU to end the work of a worker that is gone.

/** False when the worker ended by itself: it has no device to test with. */
async function endWaitingWorker() {
  const worker = new Worker(new URL(import.meta.url));
  const isWaiting = await new Promise((resolve, reject) => {
    worker.once('message', () => resolve(true));
    worker.once('error', reject);
    worker.once('exit', () => resolve(false));
  });
  await worker.terminate();
  return isWaiting;
}

if (isMainThread && await endWaitingWorker()) await new Promise(resolve => { setTimeout(resolve, AFTERWARDS_MS); });
const { requestNativeDeviceOrSkip } = await import('./native-device-test-helper.js'); // Loads the package.

const device = await requestNativeDeviceOrSkip('worker ends while waiting');
const usage = GPUBufferUsage;
const storage = device.createBuffer({ size: BYTES, usage: usage.STORAGE | usage.COPY_SRC });
const readback = device.createBuffer({ size: BYTES, usage: usage.COPY_DST | usage.MAP_READ });
const module = device.createShaderModule({
  code: `@group(0) @binding(0) var<storage, read_write> values: array<u32>;
    @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      var x = values[id.x] + id.x + 1u;
      for (var i = 0u; i < ${LOOPS}u; i++) { x = x * 1664525u + 1013904223u; }
      values[id.x] = x;
    }`,
});
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
const bindGroup = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: storage } }],
});

function submit() {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  for (let i = 0; i < DISPATCHES; i += 1) pass.dispatchWorkgroups(WORDS / 64);
  pass.end();
  encoder.copyBufferToBuffer(storage, 0, readback, 0, BYTES);
  device.queue.submit([encoder.finish()]);
}

if (isMainThread) {
  for (let round = 0; round < ROUNDS; round += 1) {
    assert.ok(await endWaitingWorker());
    submit();
    await device.queue.onSubmittedWorkDone();
  }
  await readback.mapAsync(GPUMapMode.READ);
  let expected = 0;
  for (let pass = 0; pass < DISPATCHES * ROUNDS; pass += 1) {
    expected = (expected + 1) >>> 0;
    for (let i = 0; i < LOOPS; i += 1) expected = (Math.imul(expected, 1664525) + 1013904223) >>> 0;
  }
  assert.equal(new Uint32Array(readback.getMappedRange())[0], expected);
  console.log(`ok: ${ROUNDS + 1} workers ended while they waited for the GPU`);
} else {
  submit();
  void device.queue.onSubmittedWorkDone();
  void readback.mapAsync(GPUMapMode.READ);
  parentPort.postMessage('waiting');
}
