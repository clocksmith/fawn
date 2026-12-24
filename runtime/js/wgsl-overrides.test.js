// Pipeline-overridable constants: defaults, per-entry specialization and conversion of API values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { GPUBufferUsage } from './gpu-constants.js';
import { compileWGSL, validateWGSL } from './wgsl.js';
import { compileWGSLToHLSL } from './wgsl-hlsl.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { deviceTest, readWords, submit, validationError } from './tests/frontend-fixture.js';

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
  const { msl } = compileWGSL(source, 'first', 'compute', { 7: 3, visible: 0 });
  assert.deepEqual([...msl.matchAll(/items\[\d+u?\] = (\d+)u;/g)].map(([, value]) => value), ['6', '0']);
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

deviceTest('pipeline constants are read as a WebIDL record of doubles', async device => {
  const code = `override fraction: f32; @group(0) @binding(0) var<storage, read_write> out: f32;
    @compute @workgroup_size(1) fn main() { out = fraction; }`;
  const module = device.createShaderModule({ code });
  const create = constants => device.createComputePipeline({ layout: 'auto', compute: { module, constants } });
  const constants = Object.create({ ignored: 10 }); // an inherited name would be an unknown constant
  let reads = 0;
  Object.defineProperty(constants, 'fraction', { enumerable: true, get() { reads++; return '3.75'; } });
  let pipeline;
  assert.equal(await validationError(device, () => { pipeline = create(constants); }), null);
  assert.equal(reads, 1);
  const buffer = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const layout = pipeline.getBindGroupLayout(0);
  const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer } }] });
  submit(device, encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
  });
  assert.deepEqual([...await readWords(device, buffer)], [...new Uint32Array(Float32Array.of(3.75).buffer)]);
  for (const invalid of [null, 123, { a: Infinity }, { b: NaN }, { c: 1n }, { [Symbol()]: 4 }]) {
    assert.throws(() => create(invalid), TypeError);
  }
});

deviceTest('specialized code runs with runtime casts and fixed-array bounds', async device => {
  const module = device.createShaderModule({ code: `
    override offset: u32;
    @group(0) @binding(0) var<storage> src: array<f32>;
    @group(0) @binding(1) var<storage, read_write> dst: array<u32, 3>;
    @compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i: u32) {
      dst[i] = u32(src[i]) + offset + u32(bool(src[i]));
    }` });
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, constants: { offset: 1 } },
  });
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
  const words = [...new Uint32Array(read.getMappedRange())];
  // The fourth invocation stores past the array. WGSL 6.5.7 lets that change an element of it or nothing, so its 6 may
  // replace one of them. The word after the array must stay as it was.
  const exact = [2, 1, 4294967042];
  exact.forEach((value, index) => assert.ok([value, 6].includes(words[index]), `word ${index} is ${words[index]}`));
  assert.ok(exact.filter((value, index) => words[index] !== value).length <= 1);
  assert.equal(words[3], 31415);
  read.unmap();
});
