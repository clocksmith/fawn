// device.destroy() releases what the device still has, instead of leaving it to the garbage collector, and a mapped
// range that the program transferred away does not break unmap().
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const code = `
  @group(0) @binding(0) var<storage, read_write> words: array<u32>;
  @compute @workgroup_size(1) fn main() { words[0] += 5u; }`;

// Every state in which commands can wait when the device goes: open, finished, and submitted but not done.
for (const state of ['open', 'finished', 'submitted']) {
  const device = await requestNativeDeviceOrSkip('device release'), U = GPUBufferUsage;
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }) } });
  const layout = pipeline.getBindGroupLayout(0);
  const storage = device.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC });
  const readback = device.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });
  const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
  const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: storage } }] });
  const view = texture.createView(), sampler = device.createSampler();
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(storage, 0, readback, 0, 16);
  let commands = state === 'open' ? null : encoder.finish();
  if (state === 'submitted') device.queue.submit([commands]);
  const map = state === 'submitted' ? readback.mapAsync(GPUMapMode.READ).then(() => 'mapped', error => error.name) : null;

  device.destroy();
  if ('_native' in storage) {
    for (const object of [storage, readback, texture, view, sampler, layout, group, pipeline]) {
      assert.equal(object._native, null, `${state}: ${object.constructor.name} is released with its device`);
    }
  }
  // What is left still answers, and does nothing.
  commands ??= encoder.finish();
  device.queue.submit([commands]);
  storage.destroy();
  texture.destroy();
  device.destroy();
  if (map) assert.ok(['AbortError', 'mapped'].includes(await map), 'a map ends with its device');
  assert.equal((await device.lost).reason, 'destroyed');
}

{
  const device = await requestNativeDeviceOrSkip('transferred range'), U = GPUBufferUsage;
  const source = device.createBuffer({ size: 16, usage: U.COPY_SRC, mappedAtCreation: true });
  const kept = source.getMappedRange(0, 8), gone = source.getMappedRange(8, 8);
  new Uint32Array(kept).set([1, 2]);
  new Uint32Array(gone).set([3, 4]);
  // Sending a range to a worker may be refused, and so is its own transfer(). The method of the prototype still moves it.
  const { transfer } = ArrayBuffer.prototype;
  if (transfer) transfer.call(gone);
  else structuredClone(gone, { transfer: [gone] });
  assert.equal(gone.byteLength, 0, 'the range is gone');
  device.pushErrorScope('validation');
  source.unmap();
  const error = await device.popErrorScope();
  assert.ok(error instanceof GPUValidationError, 'bytes that are lost are an error');
  const readback = device.createBuffer({ size: 16, usage: U.MAP_READ | U.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, readback, 0, 16);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  assert.deepEqual([...new Uint32Array(readback.getMappedRange())].slice(0, 2), [1, 2]);
  device.destroy();
}
console.log('ok: a destroyed device keeps nothing, and a transferred range is one validation error');
