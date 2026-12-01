// Run and replay the same portable record over a real native WebGPU device.
import assert from 'node:assert/strict';
import {
  capturedWebGpuCommands, enableWebGpuCommandRecording, replayWebGpuCommandRecording,
} from '../../src/browser.js';
import { globals } from '../../src/vendor/webgpu/webgpu-constants.js';
import { nativeTestBackend } from './native-device-test-helper.js';

const runtime = process.versions.bun
  ? await import('../../src/vendor/webgpu/bun.js')
  : await import('../../src/vendor/webgpu/index.js');
const { GPUBufferUsage: U, GPUMapMode: M, GPUShaderStage: S } = globals;
const device = await runtime.requestDevice({ backend: nativeTestBackend() });
const buffers = [];
const buffer = (usage) => {
  const resource = device.createBuffer({ size: 4, usage });
  buffers.push(resource);
  return resource;
};

try {
  enableWebGpuCommandRecording(device);
  const output = buffer(U.STORAGE | U.COPY_SRC);
  const readback = buffer(U.COPY_DST | U.MAP_READ);
  const layout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: S.COMPUTE, buffer: { type: 'storage' } },
  ] });
  const group = device.createBindGroup({
    layout, entries: [{ binding: 0, resource: { buffer: output } }],
  });
  const pipeline = device.createComputePipeline({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
    compute: { entryPoint: 'main', module: device.createShaderModule({ code: `
      @group(0) @binding(0) var<storage, read_write> output: u32;
      @compute @workgroup_size(1) fn main() { output += 17u; }
    ` }) },
  });
  const encoder = device.createCommandEncoder({ label: 'native-portable-recording' });
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, readback, 0, 4);
  const original = encoder.finish({ label: 'readback' });
  const recording = capturedWebGpuCommands(original);
  assert.deepEqual(recording.commands.map(command => command.method), [
    'beginComputePass', 'setPipeline', 'setBindGroup', 'dispatchWorkgroups', 'end', 'copyBufferToBuffer',
  ]);
  assert.equal(recording.finishDescriptor.label, 'readback');
  const readValue = async (commands) => {
    device.queue.submit([commands]);
    await readback.mapAsync(M.READ);
    try { return new Uint32Array(readback.getMappedRange())[0]; }
    finally { readback.unmap(); }
  };
  assert.equal(await readValue(original), 17);
  assert.equal(await readValue(replayWebGpuCommandRecording(device, recording)), 34);
  console.log(`PASS: ${process.versions.bun ? 'Bun' : 'Node'} native command recording and replay`);
} finally {
  for (const resource of buffers) resource.destroy();
  device.destroy();
}
