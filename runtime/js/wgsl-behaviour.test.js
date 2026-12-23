// Runs compiled shaders on a device and compares every word they write. Needs a native library: the one
// build-host-library.js makes, or DOE_JS_VULKAN_ABI (Bun) or DOE_JS_VULKAN_NODE_ABI (Node) with
// DOE_JS_VULKAN_ADAPTER_TYPE=software.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import * as provider from './provider.js';
import { BEHAVIOURS, DATA, FILL } from './tests/wgsl-behaviour.js';

const USAGE = Object.freeze({ mapRead: 0x1, copySource: 0x4, copyTarget: 0x8, storage: 0x80 });
const MAP_READ_MODE = 1;
const INPUT_BINDING = /\bdata\b/;

async function openDevice() {
  const library = process.versions.bun ? process.env.DOE_JS_VULKAN_ABI : process.env.DOE_JS_VULKAN_NODE_ABI;
  if (library && process.env.DOE_JS_VULKAN_ADAPTER_TYPE === 'software') {
    return provider.requestRawDevice({ backend: 'vulkan', adapterType: 'software' });
  }
  if (!provider.createHostGPU) return null;
  try { if (!provider.resolveHost().isShared) return null; } catch { return null; }
  return (await provider.createHostGPU().requestAdapter()).requestDevice();
}

const device = await openDevice();
after(() => device?.destroy());

async function run(code, words) {
  const module = device.createShaderModule({ code });
  assert.deepEqual((await module.getCompilationInfo()).messages, []);
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module } });
  const size = words * Uint32Array.BYTES_PER_ELEMENT;
  const out = device.createBuffer({ size, usage: USAGE.storage | USAGE.copySource | USAGE.copyTarget });
  const data = device.createBuffer({ size: DATA.byteLength, usage: USAGE.storage | USAGE.copyTarget });
  const read = device.createBuffer({ size, usage: USAGE.mapRead | USAGE.copyTarget });
  device.queue.writeBuffer(out, 0, new Uint32Array(words).fill(FILL));
  device.queue.writeBuffer(data, 0, DATA);
  const body = code.slice(code.indexOf('array<u32>;') + 'array<u32>;'.length);
  const buffers = INPUT_BINDING.test(body) ? [out, data] : [out];
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(out, 0, read, 0, size);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(MAP_READ_MODE);
  const result = [...new Uint32Array(read.getMappedRange())];
  for (const buffer of [out, data, read]) buffer.destroy();
  return result;
}

for (const { name, code, expected } of BEHAVIOURS) {
  test(name, { skip: device ? false : 'no native library for this machine' }, async () => {
    assert.deepEqual(await run(code, expected.length), expected);
  });
}
