// Workgroup and private memory: where each is allowed, zero initialization and barriers on a device.
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateWGSL } from './wgsl.js';
import { deviceTest } from './tests/frontend-fixture.js';
import { workgroupMemory } from './tests/wgsl-workgroup-memory.js';

test('workgroup, private, pointer and barrier restrictions are checked before emission', () => {
  for (const invalid of [
    workgroupMemory.replace('var<workgroup> exchange', 'var<private> exchange'),
    workgroupMemory.replace('array<array<u32, 2>, 2>', 'array<array<u32, width>, 2>'),
    workgroupMemory.replace('write(sharedPointer,', 'write(&state,'),
    workgroupMemory.replace('let sharedPointer', 'var sharedPointer'),
    workgroupMemory.replace('workgroupBarrier();', 'if lane == 0u { workgroupBarrier(); }'),
    workgroupMemory.replace('workgroupBarrier();', 'if lane == 0u { return; } workgroupBarrier();'),
  ]) assert.throws(() => validateWGSL(invalid), { name: 'WGSLError' });
});

deviceTest('independently specialized workgroups are initialized and synchronized', async device => {
  const module = device.createShaderModule({ code: workgroupMemory });
  for (const width of [3, 4]) {
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto',
      compute: { module, constants: { width } },
    });
    const size = width * 2 * 4;
    const output = device.createBuffer({ size, usage: 128 | 4 });
    const read = device.createBuffer({ size, usage: 1 | 8 });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: output } },
    ] });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(2);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, read, 0, size);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(1);
    assert.deepEqual([...new Uint32Array(read.getMappedRange())], width === 3 ?
      [113, 112, 111, 123, 122, 121] : [114, 113, 112, 111, 124, 123, 122, 121]);
    read.unmap();
    output.destroy();
    read.destroy();
  }
});
