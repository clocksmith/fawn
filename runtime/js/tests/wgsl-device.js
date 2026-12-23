// Runs one compute shader on this machine's device, for the tests that compare what shaders write.
import assert from 'node:assert/strict';
import { createGPU } from '../provider.js';
import { skipReason } from './frontend-fixture.js';

const USAGE = Object.freeze({ mapRead: 0x1, copySource: 0x4, copyTarget: 0x8, uniform: 0x40, storage: 0x80 });
const MAP_READ_MODE = 1;

/** A device, or null when `skipReason()` says why there is none. */
async function openDevice() {
  return skipReason() ? null : (await createGPU().requestAdapter()).requestDevice();
}

/**
 * Dispatch one workgroup of `code` and return the words of the buffer at binding `result`. `buffers` has the
 * starting content of each binding of group 0, and `uniforms` the bindings that are uniform buffers.
 */
async function runCompute(device, code, buffers, { result = 0, uniforms = [] } = {}) {
  const module = device.createShaderModule({ code });
  assert.deepEqual((await module.getCompilationInfo()).messages, []);
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
  const made = buffers.map((content, binding) => {
    const use = uniforms.includes(binding) ? USAGE.uniform : USAGE.storage;
    const buffer = device.createBuffer({ size: content.byteLength, usage: use | USAGE.copySource | USAGE.copyTarget });
    device.queue.writeBuffer(buffer, 0, content);
    return buffer;
  });
  const size = buffers[result].byteLength;
  const read = device.createBuffer({ size, usage: USAGE.mapRead | USAGE.copyTarget });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: made.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(made[result], 0, read, 0, size);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(MAP_READ_MODE);
  const words = [...new Uint32Array(read.getMappedRange())];
  for (const buffer of [...made, read]) buffer.destroy();
  return words;
}

export { openDevice, runCompute };
