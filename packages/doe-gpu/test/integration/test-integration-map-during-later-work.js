#!/usr/bin/env node
// A buffer can be mapped as soon as the last work that uses it has ended. Work that was submitted after that and still
// runs does not hold the map up, so a program can read one frame while the next one is made.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const NAME = 'map during later work';
const LONG_MS = 60;
const FEWEST_DISPATCHES = 16; // so that the first work is a small part of the whole also where one dispatch takes long
const MOST_DISPATCHES = 4096;
const ROUNDS = 4;
const WORKGROUPS = 64;
const BYTES = WORKGROUPS * 64 * 4;

const device = await requestNativeDeviceOrSkip(NAME);
const { queue } = device;
const { GPUBufferUsage: B, GPUMapMode: M } = globalThis;
const module = device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> state: array<u32>;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
    var x = state[id.x] + 1u;
    for (var i = 0u; i < 20000u; i++) { x ^= x << 13u; x ^= x >> 17u; x ^= x << 5u; }
    state[id.x] = x;
  }` });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const state = device.createBuffer({ size: BYTES, usage: B.STORAGE | B.COPY_SRC });
const readback = device.createBuffer({ size: BYTES, usage: B.COPY_DST | B.MAP_READ });
const group = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: state } }],
});

/** Every dispatch needs the result of the one before, so no two of them run at the same time. */
function submit(dispatches, target = null) {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  for (let i = 0; i < dispatches; i += 1) pass.dispatchWorkgroups(WORKGROUPS);
  pass.end();
  if (target) encoder.copyBufferToBuffer(state, 0, target, 0, BYTES);
  queue.submit([encoder.finish()]);
}

async function timeOf(dispatches) {
  const start = performance.now();
  submit(dispatches);
  await queue.onSubmittedWorkDone();
  return performance.now() - start;
}

let dispatches = FEWEST_DISPATCHES;
await timeOf(dispatches);
while (await timeOf(dispatches) < LONG_MS && dispatches < MOST_DISPATCHES) dispatches *= 2;

// The shares of the whole time after which the map came. One good round is enough: other programs use the GPU too.
const shares = [];
for (let round = 0; round < ROUNDS; round += 1) {
  const start = performance.now();
  submit(1, readback);
  submit(dispatches);
  let mapped = 0;
  const map = readback.mapAsync(M.READ).then(() => { mapped = performance.now() - start; });
  await queue.onSubmittedWorkDone();
  const all = performance.now() - start;
  assert(mapped > 0, 'the map settles before a later wait for all work');
  await map;
  assert.notEqual(new Uint32Array(readback.getMappedRange())[0], 0);
  readback.unmap();
  shares.push(mapped / all);
}
const best = Math.min(...shares);
assert(best < 0.5, `the map waited for work that does not use the buffer: ${shares.map((share) => share.toFixed(2)).join(', ')} of its time`);
device.destroy();
console.log(`ok: mapped after ${(best * 100).toFixed(0)} % of the time that all work took`);
