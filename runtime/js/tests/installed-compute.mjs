// Copy this file into a project that has the two packed npm packages. DOE_JS_ADAPTER_TYPE=software selects a CPU device.
import assert from 'node:assert/strict';
import { createGPU } from 'doe-gpu/js';

const adapter = await createGPU().requestAdapter();
assert.equal(adapter.info.isFallbackAdapter, process.env.DOE_JS_ADAPTER_TYPE === 'software');
const device = await adapter.requestDevice();
try {
  const expected = Uint32Array.from({ length: 29 }, (_, i) => i * 21 + 9);
  const values = device.createBuffer({ size: expected.byteLength, usage: 128 | 4, mappedAtCreation: true });
  const read = device.createBuffer({ size: expected.byteLength, usage: 1 | 8 });
  new Uint32Array(values.getMappedRange()).set(expected);
  values.unmap();
  const module = device.createShaderModule({ code: `
    @group(0) @binding(3) var<storage, read_write> a: array<u32>;
    @compute @workgroup_size(7) fn times(@builtin(global_invocation_id) id: vec3u) {
      if (id.x < arrayLength(&a)) { a[id.x] = a[id.x] * 5u + 1u; }
    }` });
  const entry = { binding: 3, visibility: 4, buffer: { type: 'storage', minBindingSize: expected.byteLength } };
  const declared = device.createBindGroupLayout({ entries: [entry] });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [declared] });
  const pipeline = device.createComputePipeline({ layout, compute: { module, entryPoint: 'times' } });
  const group = device.createBindGroup({ layout: device.createBindGroupLayout({ entries: [entry] }),
    entries: [{ binding: 3, resource: { buffer: values } }] });
  for (let round = 0; round < 3; round++) {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(5);
    pass.end();
    encoder.copyBufferToBuffer(values, 0, read, 0, expected.byteLength);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(1);
    for (let i = 0; i < expected.length; i++) expected[i] = expected[i] * 5 + 1;
    assert.deepEqual(new Uint32Array(read.getMappedRange()), expected);
    read.unmap();
  }
  console.log(JSON.stringify({ host: process.versions.electron ?? process.versions.bun ?? process.versions.deno ?? process.version,
    processType: process.type, adapter: adapter.info.description, wordsChecked: 87 }));
} finally {
  device.destroy();
}
