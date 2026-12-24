#!/usr/bin/env node
// A buffer is being mapped from the call of mapAsync on, also while the map waits for earlier work: a submission that
// uses it is a validation error, and a second mapAsync rejects at once. After unmap the buffer can be used again.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const NAME = 'map while busy';
const device = await requestNativeDeviceOrSkip(NAME);
const { queue } = device;
const { GPUBufferUsage: B, GPUMapMode: M, GPUTextureUsage: T, GPUValidationError } = globalThis;

const module = device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> state: array<u32>;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
    var x = state[id.x] + 1u;
    for (var i = 0u; i < 60000u; i++) { x ^= x << 13u; x ^= x >> 17u; x ^= x << 5u; }
    state[id.x] = x;
  }` });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const state = device.createBuffer({ size: 2 ** 16, usage: B.STORAGE });
const group = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: state } }],
});

function submit(record) {
  const encoder = device.createCommandEncoder();
  record(encoder);
  queue.submit([encoder.finish()]);
}

/** Work that takes much longer than a map waits before it lets the program go on. */
function keepBusy() {
  submit(encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    for (let i = 0; i < 4; i += 1) pass.dispatchWorkgroups(256);
    pass.end();
  });
}

const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.COPY_SRC | T.COPY_DST });
const other = device.createBuffer({ size: 16, usage: B.COPY_SRC | B.COPY_DST });
const uses = {
  'a buffer copy from it': [B.MAP_WRITE | B.COPY_SRC, (encoder, buffer) => encoder.copyBufferToBuffer(buffer, 0, other, 0, 16)],
  'a buffer copy to it': [B.MAP_READ | B.COPY_DST, (encoder, buffer) => encoder.copyBufferToBuffer(other, 0, buffer, 0, 16)],
  'a texture copy from it': [B.MAP_WRITE | B.COPY_SRC, (encoder, buffer) => encoder.copyBufferToTexture({ buffer }, { texture }, [1, 1])],
  'a texture copy to it': [B.MAP_READ | B.COPY_DST, (encoder, buffer) => encoder.copyTextureToBuffer({ texture }, { buffer }, [1, 1])],
};

for (const [name, [usage, record]] of Object.entries(uses)) {
  const buffer = device.createBuffer({ size: 16, usage });
  const mode = usage & B.MAP_READ ? M.READ : M.WRITE;
  const submitError = async () => {
    device.pushErrorScope('validation');
    submit(encoder => record(encoder, buffer));
    return device.popErrorScope();
  };
  keepBusy();
  const mapped = buffer.mapAsync(mode);
  assert(await submitError() instanceof GPUValidationError, `${name}, while the map waits`);
  await mapped;
  assert(await submitError() instanceof GPUValidationError, `${name}, while it is mapped`);
  assert.equal(buffer.getMappedRange().byteLength, 16);
  buffer.unmap();
  assert.equal(await submitError(), null, `${name}, after unmap`);

  keepBusy();
  const cancelled = buffer.mapAsync(mode);
  buffer.unmap();
  assert.equal(await submitError(), null, `${name}, after unmap ended the wait`);
  await assert.rejects(cancelled, { name: 'AbortError' });
  await buffer.mapAsync(mode);
  buffer.destroy();
  console.log(`ok: ${name} is refused from mapAsync to unmap`);
}

/** Whether `promise` was already rejected when the call that returned it ended. */
async function rejectsAtOnce(promise) {
  let isRejected = false;
  promise.catch(() => { isRejected = true; });
  let atOnce;
  queueMicrotask(() => { atOnce = isRejected; });
  await assert.rejects(promise, { name: 'OperationError' });
  return atOnce;
}

{
  const buffer = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
  device.pushErrorScope('validation');
  keepBusy();
  const mapped = buffer.mapAsync(M.READ);
  assert(await rejectsAtOnce(buffer.mapAsync(M.READ)), 'a second map rejects at once while the first waits');
  await mapped;
  assert(await rejectsAtOnce(buffer.mapAsync(M.READ)), 'a second map rejects at once while the buffer is mapped');
  buffer.unmap();
  assert(!await rejectsAtOnce(buffer.mapAsync(M.READ, 4)), 'an invalid range rejects later');
  assert(await device.popErrorScope() instanceof GPUValidationError);
  buffer.destroy();
  console.log('ok: a second map rejects at once');
}
device.destroy();
