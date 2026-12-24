#!/usr/bin/env node
// global_invocation_index and workgroup_index count over the whole dispatch, and never pass a u32.

import assert from 'node:assert/strict';
import { create, globals } from '../../src/index.js';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const { GPUBufferUsage, GPUMapMode } = globals;
const SIZE = [2, 3, 2], GROUPS = [3, 2, 2];
const INVOCATIONS = [...SIZE, ...GROUPS].reduce((a, b) => a * b);
const ROWS = `
requires linear_indexing;
struct Groups { @builtin(workgroup_index) index: u32, @builtin(num_workgroups) count: vec3u }
@group(0) @binding(0) var<storage, read_write> rows: array<vec4u>;
override width: u32;
@compute @workgroup_size(width, 3, 2) fn main(@builtin(global_invocation_index) index: u32, groups: Groups,
    @builtin(global_invocation_id) id: vec3u, @builtin(workgroup_id) group: vec3u) {
  let size = groups.count * vec3u(width, 3, 2);
  let expected = id.x + size.x * (id.y + size.y * id.z);
  let expectedGroup = group.x + groups.count.x * (group.y + groups.count.y * group.z);
  rows[expected] = vec4u(index, groups.index, expectedGroup, 1);
}`;
/** Writes a mark when the dispatch runs at all. An index bounds the dispatch even where, as here, nothing reads it. */
const marking = (builtin) => `
@group(0) @binding(0) var<storage, read_write> mark: array<u32>;
@compute @workgroup_size(2) fn main(@builtin(${builtin}) index: u32, @builtin(global_invocation_id) id: vec3u) {
  if (all(id == vec3u())) { mark[0] = 7; }
}`;

async function run(device, code, constants, bytes, encode) {
  const pipeline = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code }), constants },
  });
  const output = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const staging = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: output } }],
  }));
  encode(pass);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, staging, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const words = [...new Uint32Array(staging.getMappedRange())];
  output.destroy();
  staging.destroy();
  return words;
}

function indirect(device, counts) {
  const buffer = device.createBuffer({ size: 12, usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(buffer, 0, new Uint32Array(counts));
  return (pass) => pass.dispatchWorkgroupsIndirect(buffer, 0);
}

function checkRows(words, label) {
  for (let i = 0; i < INVOCATIONS; i += 1) {
    const [index, group, expectedGroup, ran] = words.slice(4 * i, 4 * i + 4);
    assert.deepEqual([index, group, ran], [i, expectedGroup, 1], `${label}: invocation ${i}`);
  }
  assert.equal(new Set(words.filter((_, i) => i % 4 === 1)).size, GROUPS.reduce((a, b) => a * b), label);
}

const device = await requestNativeDeviceOrSkip('linear indexing');
if (!create().wgslLanguageFeatures.has('linear_indexing')) {
  console.log('skip: linear_indexing is not reported');
  process.exit(0);
}
const bytes = INVOCATIONS * 16;
checkRows(await run(device, ROWS, { width: SIZE[0] }, bytes, (pass) => pass.dispatchWorkgroups(...GROUPS)), 'direct');
checkRows(await run(device, ROWS, { width: SIZE[0] }, bytes, indirect(device, GROUPS)), 'indirect');
console.log('ok: both indexes count over direct and indirect dispatches');

const most = device.limits.maxComputeWorkgroupsPerDimension;
assert.equal(most, 65535, 'the default limit');
// A u32 holds 65535 * 65535 * 1 workgroups of one, but not of two invocations.
for (const [builtin, counts] of [['global_invocation_index', [most, most, 1]], ['workgroup_index', [most, most, 2]]]) {
  assert.deepEqual(await run(device, marking(builtin), {}, 4, indirect(device, [3, 1, 1])), [7], `${builtin} in range`);
  assert.deepEqual(await run(device, marking(builtin), {}, 4, indirect(device, counts)), [0], `${builtin} out of range`);
  const pipeline = device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code: marking(builtin).replace('mark[0] = 7;', '') }) },
  });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.dispatchWorkgroups(...counts);
  device.pushErrorScope('validation');
  pass.end();
  let thrown = null;
  try { encoder.finish(); } catch (error) { thrown = error; }
  const reported = await device.popErrorScope();
  assert.ok(thrown ?? reported, `${builtin}: a direct dispatch out of range is refused`);
}
console.log('ok: a dispatch whose index would not fit is refused, or skipped when indirect');
device.destroy();
