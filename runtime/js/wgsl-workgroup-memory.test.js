import assert from 'node:assert/strict';
import test from 'node:test';
import { validateWGSL } from './wgsl.js';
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

for (const backend of ['spirv', 'hlsl']) {
  const canRun = process.env.DOE_JS_VULKAN_ADAPTER_TYPE === 'software' &&
    (backend === 'hlsl' ? !process.versions.bun && process.env.DOE_JS_GLSLANG && process.env.DOE_JS_VULKAN_NODE_ABI :
      process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI);
  const check = canRun ? test : test.skip;
  check(`${backend} initializes and synchronizes independently specialized workgroups`, async () => {
    const provider = backend === 'hlsl' ? await import('./tests/hlsl-vulkan.js') : await import('./provider.js');
    const device = await provider.requestRawDevice({ backend: 'vulkan', adapterType: 'software' });
    try {
      const module = device.createShaderModule({ code: workgroupMemory });
      for (const width of [3, 4]) {
        const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, constants: { width } } });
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
    } finally { device.destroy(); }
  });
}
