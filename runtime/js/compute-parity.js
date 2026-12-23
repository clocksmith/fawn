// One unmodified compute and readback workload for both explicitly selected providers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { vectorValuesCase } from './tests/wgsl-vector-values.js';
import { bitwiseCase } from './tests/wgsl-bitwise.js';
import { integerDivisionCase } from './tests/wgsl-integer-division.js';
import { workgroupCase } from './tests/wgsl-workgroup-inputs.js';
import { uniformArrayCase } from './tests/wgsl-uniform-array.js';
import { dotProduct } from './tests/wgsl-dot-product.js';

const scope = process.argv[2];
const READ = 1;
const COPY_SRC = 4;
const COPY_DST = 8;
const STORAGE = 128;
const cases = [
  {
    type: 'f32', workgroup: 8, formula: 'src[id.x] * 2.0',
    input: new Float32Array([1, -2, 3.5, -0.25, 4, 0, -8, 9, 2]),
    expected: new Float32Array([2, -4, 7, -0.5, 8, 0, -16, 18, 4]),
  },
  {
    type: 'u32', workgroup: 4, formula: 'src[id.x] * 3u + id.x',
    input: new Uint32Array([5, 1, 12, 0, 4294967295]),
    expected: new Uint32Array([15, 4, 38, 3, 1]),
  },
  {
    type: 'i32', workgroup: 2, formula: 'src[id.x] - 7i',
    input: new Int32Array([-5, 0, 7, 9, -20]),
    expected: new Int32Array([-12, -7, 0, 2, -27]),
  },
  {
    code: dotProduct, workgroup: 4,
    input: new Float32Array([1, 2, 3, 4, 5, -1, 2, 3, -2, 4, 0, 0.5, 3, 2, -7, 8]),
    expected: new Float32Array([21, 6]),
  },
  workgroupCase(),
  integerDivisionCase(),
  bitwiseCase(),
  vectorValuesCase(),
  uniformArrayCase(),
];

async function exercise(device, item) {
  const bytes = item.expected.byteLength;
  const code = item.code ?? `
@group(0) @binding(0) var<storage, read> src: array<${item.type}>;
@group(0) @binding(1) var<storage, read_write> dst: array<${item.type}>;
@compute @workgroup_size(${item.workgroup})
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&src)) { return; }
  dst[id.x] = ${item.formula};
}`;
  const module = device.createShaderModule({ code });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const src = device.createBuffer({ size: item.input.byteLength, usage: (item.inputUsage ?? STORAGE) | COPY_DST });
  const dst = device.createBuffer({ size: bytes, usage: STORAGE | COPY_SRC });
  const readback = device.createBuffer({ size: bytes, usage: READ | COPY_DST });
  try {
    device.queue.writeBuffer(src, 0, item.input);
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: src } }, { binding: 1, resource: { buffer: dst } }],
    });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, group);
    pass.setPipeline(pipeline);
    pass.dispatchWorkgroups(...(item.dispatch ?? [Math.ceil(item.expected.length / item.workgroup)]));
    pass.end();
    encoder.copyBufferToBuffer(dst, 0, readback, 0, bytes);
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(READ);
    try {
      const result = new Uint8Array(readback.getMappedRange());
      assert.deepEqual(result, new Uint8Array(item.expected.buffer));
      return createHash('sha256').update(result).digest('hex');
    } finally { readback.unmap(); }
  } finally {
    src.destroy();
    dst.destroy();
    readback.destroy();
  }
}

const entries = {
  js: typeof Bun === 'undefined' ? './node-metal.js' : './bun-metal.js',
  c: '../../packages/doe-gpu/src/native.js',
  'c-vulkan-software': '../../packages/doe-gpu/src/native.js',
  'vulkan-software': './provider.js',
  'vulkan-hardware': './provider.js',
  'hlsl-vulkan-software': './tests/hlsl-vulkan.js',
  'd3d12-warp': './provider.js',
  'd3d12-hardware': './provider.js',
};
assert.ok(Object.hasOwn(entries, scope), `select one of ${Object.keys(entries).join(', ')}`);
const provider = await import(entries[scope]);
const cControl = scope === 'c' || scope === 'c-vulkan-software';
if (cControl) assert.ok(process.env.DOE_WEBGPU_LIB, 'select the C control library explicitly');
let options;
if (scope === 'c-vulkan-software') options = { adapterOptions: { backend: 'vulkan', forceFallbackAdapter: true } };
if (scope.startsWith('vulkan-')) options = { backend: 'vulkan', adapterType: scope.slice('vulkan-'.length) };
if (scope.startsWith('d3d12-')) {
  assert.ok(process.env.DOE_JS_DXC_DLL, 'select an absolute DXC DLL path');
  options = { backend: 'd3d12', adapterKind: scope.slice('d3d12-'.length), dxcPath: process.env.DOE_JS_DXC_DLL };
}
const device = await provider.requestRawDevice(options);
try {
  if (scope === 'c-vulkan-software') {
    assert.equal(device.adapterInfo.backendType, 6);
    assert.equal(device.adapterInfo.isFallbackAdapter, true);
  }
  if (cControl) assert.equal(provider.providerInfo().libraryFlavor, 'doe-c');
  const digests = [];
  for (const item of cases) digests.push(await exercise(device, item));
  await device.queue.onSubmittedWorkDone();
  console.log(JSON.stringify({ provider: scope, backend: device.adapterInfo?.backend ?? (scope === 'c-vulkan-software' ? 'vulkan' : 'requested-metal'),
    adapter: device.adapterInfo, digests }));
} finally { device.destroy(); }
