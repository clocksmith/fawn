// Run on a deliberately selected Vulkan adapter. Exercises ordering across
// submissions, sparse descriptor sets and destruction while work is in flight.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { requestRawDevice } from './provider.js';

const adapterType = process.argv[2];
const device = await requestRawDevice({ backend: 'vulkan', adapterType });
try {
  const source = device.createBuffer({ size: 256, usage: 4 | 8 });
  const result = device.createBuffer({ size: 256, usage: 1 | 8 });
  const input = Uint8Array.from({ length: 256 }, (_, i) => (17 * i + 7) & 255);
  const expected = new Uint8Array(256);
  expected.set(input.subarray(12, 92), 32);
  expected.set(input.subarray(96, 144), 160);
  device.queue.writeBuffer(source, 0, input);
  const copy = device.createCommandEncoder();
  copy.copyBufferToBuffer(source, 12, result, 32, 80);
  copy.copyBufferToBuffer(source, 96, result, 160, 48);
  device.queue.submit([copy.finish()]);
  source.destroy();
  await result.mapAsync(1);
  const bytes = new Uint8Array(result.getMappedRange()).slice();
  assert.deepEqual(bytes, expected);
  result.unmap();

  const shader = device.createShaderModule({ code: `
    @group(1) @binding(3) var<storage, read> input: array<u32>;
    @group(3) @binding(7) var<storage, read_write> output: array<u32>;
    @compute @workgroup_size(4) fn main(@builtin(global_invocation_id) id: vec3u) {
      output[id.x] = input[id.x] * 3u + 1u;
    }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: shader } });
  const words = new Uint32Array([0, 1, 2, 3, 4]);
  const a = device.createBuffer({ size: words.byteLength, usage: 128 | 8 | 4 });
  const b = device.createBuffer({ size: words.byteLength, usage: 128 | 4 });
  device.queue.writeBuffer(a, 0, words);
  for (const [src, dst] of [[a, b], [b, a]]) {
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(pipeline);
    for (const [group, binding, buffer] of [[1, 3, src], [3, 7, dst]]) {
      pass.setBindGroup(group, device.createBindGroup({ layout: pipeline.getBindGroupLayout(group),
        entries: [{ binding, resource: { buffer } }] }));
    }
    pass.dispatchWorkgroups(2);
    pass.end();
    device.queue.submit([enc.finish()]);
  }
  const read = device.createCommandEncoder();
  read.copyBufferToBuffer(a, 0, result, 0, words.byteLength);
  device.queue.submit([read.finish()]);
  a.destroy();
  b.destroy();
  await result.mapAsync(1);
  const finalWords = [...new Uint32Array(result.getMappedRange(0, words.byteLength))];
  assert.deepEqual(finalWords, [4, 13, 22, 31, 40]);
  result.unmap();
  result.destroy();
  await device.queue.onSubmittedWorkDone();
  console.log(JSON.stringify({ adapter: device.adapterInfo,
    bufferSHA256: createHash('sha256').update(bytes).digest('hex'), chainedCompute: finalWords }));
} finally { device.destroy(); }
