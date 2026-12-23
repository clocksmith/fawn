#!/usr/bin/env node

import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('overdispatch robust storage');

const module = device.createShaderModule({
  code: `
    @group(0) @binding(0) var<storage, read_write> output: array<u32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      output[id.x] = id.x + 1u;
    }
  `,
});
const pipeline = device.createComputePipeline({
  layout: 'auto',
  compute: { module, entryPoint: 'main' },
});
const output = device.createBuffer({
  size: 10 * Uint32Array.BYTES_PER_ELEMENT,
  usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
});
const readback = device.createBuffer({
  size: 10 * Uint32Array.BYTES_PER_ELEMENT,
  usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
});
const bindGroup = device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0),
  entries: [{ binding: 0, resource: { buffer: output } }],
});
const encoder = device.createCommandEncoder();
const pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
pass.setBindGroup(0, bindGroup);
pass.dispatchWorkgroups(1);
pass.end();
encoder.copyBufferToBuffer(output, 0, readback, 0, 40);
device.queue.submit([encoder.finish()]);
await readback.mapAsync(GPUMapMode.READ);
const actual = Array.from(new Uint32Array(readback.getMappedRange()));
readback.unmap();

output.destroy();
readback.destroy();
device.destroy();

// WGSL lets an out-of-bounds store be skipped or land anywhere in the bound
// buffer. Doe's compilers skip it or clamp the index, so only the last element
// may hold another invocation's value.
const expected = Array.from({ length: 10 }, (_, index) => index + 1);
const last = actual.at(-1);
const clamped = last > 10 && last <= 64;
if (actual.length !== expected.length || !(last === 10 || clamped)
    || actual.slice(0, -1).some((value, index) => value !== expected[index])) {
  throw new Error(`robust overdispatch produced [${actual.join(', ')}]; expected [${expected.join(', ')}] or a clamped last element`);
}
process.stdout.write(`robust storage overdispatch: out-of-bounds writes ${clamped ? 'clamped to the last element' : 'discarded'}\n`);
