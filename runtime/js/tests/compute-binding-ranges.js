// Subranges must be visible to WGSL arrayLength and shader indices. Check the
// complete destination, including the bytes outside the selected binding.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { requestRawDevice } from '../provider.js';
import { uniformArray } from './wgsl-uniform-array.js';

const route = process.argv[2];
assert.ok(['vulkan-software', 'vulkan-hardware', 'd3d12-warp', 'd3d12-hardware', 'metal'].includes(route));
const d3d = route.startsWith('d3d12-');
const options = d3d ? { backend: 'd3d12', adapterKind: route.slice(6), dxcPath: process.env.DOE_JS_DXC_DLL }
  : { backend: route.split('-')[0], adapterType: route.slice(7) };
const device = await requestRawDevice(options);
const used = [];
const hashes = [];
const storage = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(1) fn main() {
  let n = arrayLength(&src);
  dst[0u] = n;
  dst[1u] = arrayLength(&dst);
  dst[2u] = src[0u] + src[n - 1u];
}`;
function buffer(size, usage) {
  const b = device.createBuffer({ size, usage });
  used.push(b);
  return b;
}
async function pipeline(code) {
  const module = device.createShaderModule({ code });
  return device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
}
function bind(program, input, output) {
  return device.createBindGroup({ layout: program.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: input }, { binding: 1, resource: output }] });
}
async function expectError(run, pattern) {
  device.pushErrorScope('validation');
  run();
  const e = await device.popErrorScope();
  assert.equal(e?.name, 'GPUValidationError');
  assert.match(e.message, pattern);
}
const size = 1024;
const poison = 0xdeadbeef;
try {
  device.pushErrorScope('validation');
  const src = buffer(size, 128 | 64 | 8);
  const dst = buffer(size, 128 | 8 | 4);
  const read = buffer(size, 1 | 8);
  const input = Uint32Array.from({ length: 256 }, (_, i) => i * 11 + 5);
  const compute = await pipeline(storage);
  const uniforms = await pipeline(uniformArray);
  function recordDispatch(program, group) {
    const cmd = device.createCommandEncoder();
    const pass = cmd.beginComputePass();
    pass.setPipeline(program);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
    return cmd;
  }
  async function readAndCheck(cmd, expected) {
    cmd.copyBufferToBuffer(dst, 0, read, 0, size);
    device.queue.submit([cmd.finish()]);
    await read.mapAsync(1);
    try {
      const result = new Uint32Array(read.getMappedRange());
      assert.deepEqual(result, expected);
      hashes.push(createHash('sha256').update(new Uint8Array(result.buffer)).digest('hex'));
    } finally { read.unmap(); }
  }
  async function exercise(program, source, destination, values) {
    device.queue.writeBuffer(dst, 0, new Uint32Array(256).fill(poison));
    const group = bind(program, source, destination);
    const expected = new Uint32Array(256).fill(poison);
    expected.set(values, destination.offset / 4);
    // Caller mutation must not change the captured binding descriptors.
    source.offset = 0;
    destination.size = 0;
    await readAndCheck(recordDispatch(program, group), expected);
  }

  device.queue.writeBuffer(src, 0, input);
  await exercise(compute, { buffer: src, offset: 256, size: 20 }, { buffer: dst, offset: 512, size: 36 },
    [5, 9, input[64] + input[68]]);
  await exercise(compute, { buffer: src, offset: 768 }, { buffer: dst, offset: 256, size: 16 },
    [64, 4, input[192] + input[255]]);
  device.queue.writeBuffer(src, 256, Uint32Array.of(11, 12, 13, poison, 21, 22, 23, poison));
  await exercise(uniforms, { buffer: src, offset: 256, size: d3d ? 256 : 32 }, { buffer: dst, offset: 256, size: 8 },
    [74, 134]);
  const writable = await pipeline(`
    @group(0) @binding(0) var<storage, read_write> a: array<u32>;
    @group(0) @binding(1) var<storage, read_write> b: array<u32>;
    @compute @workgroup_size(1) fn main() {
      a[1u] = arrayLength(&b);
      b[1u] = arrayLength(&a);
    }`);
  const scoped = (offset, size) => ({ buffer: dst, offset, size });
  device.queue.writeBuffer(dst, 0, new Uint32Array(256).fill(poison));
  const aliased = bind(writable, scoped(256, 32), scoped(512, 16));
  const expected = new Uint32Array(256).fill(poison);
  expected[65] = 4;
  expected[129] = 8;
  await readAndCheck(recordDispatch(writable, aliased), expected);
  const overlap = bind(writable, scoped(256, 260), scoped(512, 16));
  await expectError(() => recordDispatch(writable, overlap).finish(), /overlapping/);

  const explicit = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: 4, buffer: { type: 'uniform' } },
    { binding: 1, visibility: 4, buffer: { type: 'storage' } },
  ] });
  const explicitUniform = await device.createComputePipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [explicit] }),
    compute: { module: device.createShaderModule({ code: uniformArray }), entryPoint: 'main' },
  });
  const tail = buffer(272, 64);
  const undersized = bind(explicitUniform, { buffer: tail, offset: 256 }, { buffer: dst, size: 8 });
  await expectError(() => recordDispatch(explicitUniform, undersized).finish(), /size/);
  for (const bad of [{ offset: 4 }, { offset: 256, size: 772 }, { offset: 1024 }, { offset: 256, size: 6 }]) {
    await expectError(() => bind(compute, { buffer: src, ...bad }, { buffer: dst }), /range|size|aligned/);
  }
  await expectError(() => bind(uniforms, { buffer: src, offset: 256, size: 16 }, { buffer: dst }), /size/);
  if (d3d) await expectError(() => bind(uniforms, { buffer: src, offset: 256, size: 32 }, { buffer: dst }), /CBV boundary/);
  const destroyed = buffer(128, 128);
  destroyed.destroy();
  const invalidAtSubmit = recordDispatch(compute, bind(compute, destroyed, { buffer: dst, size: 16 })).finish();
  await expectError(() => device.queue.submit([invalidAtSubmit]), /destroyed/);
  assert.equal(await device.popErrorScope(), null);
  console.log(JSON.stringify({ provider: route, adapter: device.adapterInfo, bytesChecked: hashes.length * size, hashes }));
} finally {
  for (const item of used) item.destroy();
  device.destroy();
}
