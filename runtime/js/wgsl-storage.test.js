import assert from 'node:assert/strict';
import test from 'node:test';
import { compileWGSL, validateWGSL } from './wgsl.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';

import { storageStruct } from './tests/wgsl-storage-struct.js';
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


test('fixed storage structures reflect padded size and require typed writable members', () => {
  assert.deepEqual(compileWGSL(storageStruct).bindings.map(b => [b.access, b.minBindingSize]),
    [['read', 48], ['read_write', 48]]);
  for (const source of [
    storageStruct.replace('tag: u32', 'tag: bool'),
    storageStruct.replace('pair: vec2u', 'pair: vec2<bool>'),
    storageStruct.replace('dst.tag = src.tag', 'src.tag = dst.tag'),
    storageStruct.replace('dst.pair = src.pair', 'src.pair = dst.pair'),
    storageStruct.replace('dst.direction.x =', 'src.direction.x ='),
    storageStruct.replace('dst.tag = src.tag', 'dst.tag = src.missing'),
    storageStruct.replace('dst.tag = src.tag', 'dst.tag = src.weight'),
    storageStruct.replace('dst.tag = src.tag', 'dst.tag = arrayLength(&src)'),
    storageStruct.replace('dst.tag = src.tag', 'dst.tag = src[0]'),
  ]) assert.throws(() => validateWGSL(source), { name: 'WGSLError' }, source);
  for (const [tag, size] of [['@size(16) tag: u32', 48], ['tag: array<u32, 2>', 48], ['@size(20) tag: u32', 64]]) {
    assert.deepEqual(compileWGSLToSPIRV(storageStruct.replace('tag: u32', tag)).bindings.map(b => b.minBindingSize), [size, size]);
  }
});

storageTest('fixed storage member writes preserve the gaps and every byte beyond the structure', async () => {
  const { requestRawDevice } = await import('./provider.js');
  const device = await requestRawDevice({ backend: 'vulkan', adapterType: 'software' });
  try {
    const pipeline = await device.createComputePipelineAsync({ layout: 'auto',
      compute: { module: device.createShaderModule({ code: storageStruct }) } });
    const input = device.createBuffer({ size: 48, usage: 128 | 8 });
    const output = device.createBuffer({ size: 52, usage: 128 | 4 | 8 });
    const read = device.createBuffer({ size: 52, usage: 8 | 1 });
    const sentinel = 0xa1b2c3d4;
    device.queue.writeBuffer(input, 0, Uint32Array.of(
      0x01020304, 1, 2, 3, 0x3f800000, 0x80000000, 0xc0200000, 0xfffffffb, 18, 37, 0x3f000000, 4));
    device.queue.writeBuffer(output, 0, new Uint32Array(13).fill(sentinel));
    const layout = pipeline.getBindGroupLayout(0);
    const entries = [input, output].map((buffer, binding) => ({ binding, resource: { buffer } }));
    device.pushErrorScope('validation');
    const undersized = device.createBuffer({ size: 44, usage: 128 });
    device.createBindGroup({ layout, entries: [entries[0], { binding: 1, resource: { buffer: undersized } }] });
    assert.equal((await device.popErrorScope())?.name, 'GPUValidationError');
    const group = device.createBindGroup({ layout, entries });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(output, 0, read, 0, 52);
    device.queue.submit([encoder.finish()]);
    await read.mapAsync(1);
    const expected = Uint32Array.of(0x01020304, sentinel, sentinel, sentinel,
      0xc0200000, 0x80000000, 0xc0200000, 0xfffffffa, 37, 18, 0x3f000000, sentinel, sentinel);
    assert.deepEqual(new Uint8Array(read.getMappedRange()), new Uint8Array(expected.buffer));
    read.unmap();
  } finally {
    device.destroy();
  }
});
