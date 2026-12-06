import assert from 'node:assert/strict';
import test from 'node:test';
import { convertPipelineStage } from './pipeline-stage.js';
import { compileWGSL, validateWGSL } from './wgsl.js';
import { compileWGSLToHLSL } from './wgsl-hlsl.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { resolveWGSL } from './wgsl-resolve.js';

const source = `
  const base = 2;
  @id(7) override count: u32;
  override scale: f32 = f32(count * base);
  override visible: bool = true;
  override unused: i32;
  @group(0) @binding(0) var<storage, read_write> out: array<u32, base + 1>;
  @compute @workgroup_size(count) fn first() {
    out[0] = u32(scale);
    out[1] = u32(visible);
  }
  @compute @workgroup_size(1) fn second() { _ = unused; }`;

test('each pipeline specializes its selected entry, including transitive module defaults', () => {
  assert.deepEqual(validateWGSL(source), ['first', 'second']);
  for (const compile of [compileWGSL, compileWGSLToSPIRV, compileWGSLToHLSL]) {
    for (const count of [2, 4, 2]) {
      const shader = compile(source, 'first', 'compute', { 7: count });
      assert.deepEqual(shader.workgroupSize, [count, 1, 1]);
      assert.equal(shader.bindings[0].minBindingSize, 12);
    }
    assert.throws(() => compile(source, 'first', 'compute', { scale: 3 }), /missing pipeline constant '7'/);
    assert.throws(() => compile(source, 'first', 'compute', { count: 4 }), /unknown pipeline constant/);
    assert.throws(() => compile(source, 'first', 'compute', { 7: -1 }), /outside u32 range/);
    assert.doesNotThrow(() => compile(source, 'second', 'compute', { unused: -7 }));
  }
  const ir = resolveWGSL(source, 'first', 'compute', { 7: 3, visible: 0 });
  assert.deepEqual(ir.body.map(store => store.value.value), [6n, 0n]);
  const dependent = 'override a: u32; override b = a; @compute @workgroup_size(1) fn main() { _ = b; }';
  assert.throws(() => compileWGSL(dependent, 'main', 'compute', { b: 1 }), /missing pipeline constant 'a'/);
});

test('module validation is independent of pipeline input and runtime arguments', () => {
  for (const invalid of [
    'override a = b; override b = a;',
    '@id(1) override a = 2; @id(1) override b = 4;',
    'override a: bool = 3;',
    'override a: u32; const b = a;',
    'override count: u32; @group(0) @binding(0) var<storage> a: array<u32, count>;',
    '@compute @workgroup_size(id.x) fn main(@builtin(global_invocation_id) id: vec3u) {}',
    '@group(0) @binding(0) var<storage> a: array<u32, 0>;',
    source.replace('u32(scale)', 'arrayLength(&out)'),
    source.replace('out[0]', 'out[3]'),
  ]) assert.throws(() => validateWGSL(invalid), { name: 'WGSLError' });
});

test('API constants are finite WebIDL doubles before shader-specific conversion', () => {
  const constants = Object.create({ ignored: 10 });
  let reads = 0;
  Object.defineProperty(constants, 'fraction', { enumerable: true, get() { reads++; return '3.75'; } });
  const stage = convertPipelineStage({ constants });
  assert.deepEqual(Object.entries(stage.constants), [['fraction', 3.75]]);
  assert.equal(reads, 1);
  for (const invalid of [null, 123, { a: Infinity }, { b: NaN }, { c: 1n }, { [Symbol()]: 4 }])
    assert.throws(() => convertPipelineStage({ constants: invalid }), TypeError);
});

for (const backend of ['spirv', 'hlsl']) {
  const enabled = process.env.DOE_JS_VULKAN_ADAPTER_TYPE === 'software' &&
    (backend === 'hlsl' ? !process.versions.bun && process.env.DOE_JS_GLSLANG && process.env.DOE_JS_VULKAN_NODE_ABI :
      process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI);
  const driverTest = enabled ? test : test.skip;
  driverTest(`${backend} executes specialized code with runtime casts and fixed-array bounds`, async () => {
    const provider = backend === 'hlsl' ? await import('./tests/hlsl-vulkan.js') : await import('./provider.js');
    const device = await provider.requestRawDevice({ backend: 'vulkan', adapterType: 'software' });
    try {
      const module = device.createShaderModule({ code: `
        override offset: u32;
        @group(0) @binding(0) var<storage> src: array<f32>;
        @group(0) @binding(1) var<storage, read_write> dst: array<u32, 3>;
        @compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i: u32) {
          dst[i] = u32(src[i]) + offset + u32(bool(src[i]));
        }` });
      const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, constants: { offset: 1 } } });
      const input = device.createBuffer({ size: 16, usage: 128 | 8 });
      const output = device.createBuffer({ size: 16, usage: 128 | 4 | 8 });
      const read = device.createBuffer({ size: 16, usage: 8 | 1 });
      device.queue.writeBuffer(input, 0, Float32Array.of(-100, 0, 1e20, 4.5));
      device.queue.writeBuffer(output, 0, Uint32Array.of(0, 0, 0, 31415));
      const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } },
      ] });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(1);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, read, 0, 16);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(1);
      assert.deepEqual([...new Uint32Array(read.getMappedRange())], [2, 1, 4294967042, 31415]);
      read.unmap();
    } finally { device.destroy(); }
  });
}
