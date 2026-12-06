import assert from 'node:assert/strict';
import test from 'node:test';
import { compileWGSL, validateWGSL } from './wgsl.js';

import { storageValues as code } from './tests/wgsl-vector-values.js';

test('direct scalar and vector storage preserves type, access and byte size', () => {
  assert.deepEqual(compileWGSL(code).bindings.map(b => [b.type, b.access, b.minBindingSize]),
    [['i32', 'read', 12], ['i32', 'read_write', 12], ['u32', 'read_write', 4]]);
  for (const invalid of [
    code.replace('dst = src', 'src = dst'),
    code.replace('dst = src', 'src.x = 0'),
    code.replace('dst = src', 'dst = 1i'),
    code.replace('dst[index]', 'dst[3]'),
    code.replace('dst[index]', 'index[0]'),
    code.replace('dst.z =', 'vec3i(dst).z ='),
    code.replace('dst.z = value', 'dst = vec3i(i32(arrayLength(&src)))'),
    code.replace('vec3<i32>', 'vec3<bool>'),
    code.replace('dst.z = value;', 'put(value);'),
    code.replace('put(-5);', 'put(true);'),
    code.replace('put(-5);', 'let x = put(-5);'),
    code.replace('return values[lane];', 'return values;'),
    code.replace('return values[lane];', ''),
    code.replace('return values[lane];', 'return u32(main());'),
  ]) assert.throws(() => validateWGSL(invalid), { name: 'WGSLError' }, invalid);
});

const native = process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI;
const storageTest = native && process.env.DOE_JS_VULKAN_ADAPTER_TYPE === 'software' ? test : test.skip;
storageTest('a vector self-swizzle snapshots its input and leaves trailing bytes untouched', async () => {
  const { requestRawDevice } = await import('./provider.js');
  const device = await requestRawDevice({ backend: 'vulkan', adapterType: 'software' });
  try {
    const pipeline = await device.createComputePipelineAsync({
      layout: 'auto', compute: { module: device.createShaderModule({ code }) },
    });
    const input = device.createBuffer({ size: 12, usage: 128 | 8 });
    const output = device.createBuffer({ size: 16, usage: 128 | 4 | 8 });
    const index = device.createBuffer({ size: 4, usage: 128 | 4 | 8 });
    const read = device.createBuffer({ size: 20, usage: 8 | 1 });
    device.queue.writeBuffer(input, 0, Int32Array.of(107, 2, 93));
    device.queue.writeBuffer(output, 0, Int32Array.of(0, 0, 0, 427));
    device.queue.writeBuffer(index, 0, Uint32Array.of(1));
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [input, output, index].map((buffer, binding) => ({ binding, resource: { buffer } })) });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, read, 0, 16);
    encoder.copyBufferToBuffer(index, 0, read, 16, 4);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(1);
    assert.deepEqual([...new Int32Array(read.getMappedRange())], [93, -2, -5, 427, 93]);
    read.unmap();
  } finally { device.destroy(); }
});
