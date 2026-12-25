#!/usr/bin/env node
// A worker thread that ends without destroying its device gives everything back: the memory of its buffers
// and textures and the device itself, also when it still encodes, waits for a map or keeps a mapped range.
// Linux shows the devices that a process holds; elsewhere this only checks that nothing breaks.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const ENDS = ['exit', 'last event', 'terminate'];
const SIZE = 1 << 20;
const VALUE = 5;
const WAIT_MS = 20;
const MAX_WAITS = 250; // The GPU first ends the work of the worker that is gone.

/** The GPU devices that this process has open, or null where the system does not tell. */
function openDevices() {
  if (process.platform !== 'linux') return null;
  const clients = new Set();
  for (const file of readdirSync('/proc/self/fdinfo')) {
    try {
      const client = /^drm-client-id:\s*(\d+)$/m.exec(readFileSync(`/proc/self/fdinfo/${file}`, 'utf8'));
      if (client) clients.add(client[1]);
    } catch { /* The file was closed in the meantime. */ }
  }
  return clients.size;
}

const pause = () => new Promise((resolve) => { setTimeout(resolve, WAIT_MS); });

/** One object of every kind, some of them still in use. */
async function makeObjects(device) {
  const module = device.createShaderModule({
    code: `@group(0) @binding(0) var<storage, read_write> values: array<u32>;
      @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { values[id.x] += 1u; }
      @vertex fn corner(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        return vec4f(f32(i % 2u) * 4.0 - 1.0, f32(i / 2u) * 4.0 - 1.0, 0.0, 1.0);
      }
      @fragment fn white() -> @location(0) vec4f { return vec4f(1.0); }`,
  });
  const usage = GPUBufferUsage;
  const storage = device.createBuffer({ size: SIZE, usage: usage.STORAGE | usage.COPY_SRC });
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
  });
  const compute = { module, entryPoint: 'main' };
  const pipeline = await device.createComputePipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute,
  });
  const bindGroup = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: storage } }] });
  const target = { format: 'rgba8unorm' };
  const texture = device.createTexture({ size: [64, 64], usage: GPUTextureUsage.RENDER_ATTACHMENT, ...target });
  const render = device.createRenderPipeline({
    layout: 'auto', vertex: { module, entryPoint: 'corner' }, fragment: { module, entryPoint: 'white', targets: [target] },
  });
  const bundles = device.createRenderBundleEncoder({ colorFormats: [target.format] });
  bundles.setPipeline(render);
  bundles.draw(3);
  const colorAttachments = [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }];

  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(1024);
  pass.end();
  const draw = encoder.beginRenderPass({ colorAttachments });
  draw.executeBundles([bundles.finish()]);
  draw.end();
  device.queue.submit([encoder.finish()]);

  const readback = device.createBuffer({ size: SIZE, usage: usage.MAP_READ | usage.COPY_DST });
  const written = device.createBuffer({ size: SIZE, usage: usage.COPY_SRC, mappedAtCreation: true });
  void device.queue.onSubmittedWorkDone();
  readback.mapAsync(GPUMapMode.READ).catch(() => {});
  return [
    storage, bindGroup, texture, render, bundles, readback, written, written.getMappedRange(), device.createSampler(),
    device.createQuerySet({ type: 'occlusion', count: 2 }), device.createCommandEncoder().finish(),
    device.createCommandEncoder().beginComputePass(), device.createCommandEncoder().beginRenderPass({ colorAttachments }),
    device.createRenderBundleEncoder({ colorFormats: [target.format] }),
  ];
}

if (isMainThread) {
  const device = await requestNativeDeviceOrSkip('worker releases device');
  const before = openDevices();
  for (const end of ENDS) {
    const worker = new Worker(new URL(import.meta.url), { workerData: end });
    await new Promise((resolve, reject) => {
      worker.once('error', reject);
      worker.once('exit', resolve);
      worker.once('message', () => { if (end === 'terminate') void worker.terminate(); });
    });
    for (let waits = 0; openDevices() > before && waits < MAX_WAITS; waits += 1) await pause();
    assert.equal(openDevices(), before, `devices after a worker ended by ${end}`);
  }
  const readback = device.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(readback, 0, new Uint32Array([VALUE]));
  await readback.mapAsync(GPUMapMode.READ);
  assert.equal(new Uint32Array(readback.getMappedRange())[0], VALUE);
  device.destroy();
  console.log(`ok: ${ENDS.length} workers left no device behind`);
} else {
  const device = await requestNativeDeviceOrSkip('worker releases device');
  device.addEventListener('uncapturederror', ({ error }) => { throw error; });
  void device.lost.then(() => {});
  globalThis.kept = await makeObjects(device);
  parentPort.postMessage('ready');
  if (workerData === 'exit') process.exit(0);
  if (workerData === 'terminate') setInterval(() => {}, WAIT_MS);
}
