// The globals of a host with its own WebGPU are replaced by the chosen runtime,
// and work: the device from navigator.gpu is an instance of the new GPUDevice.
import assert from 'node:assert/strict';
import { create, globals, providerInfo, setupGlobals } from '../../src/native.js';

const hostGpu = { requestAdapter: () => assert.fail('the WebGPU of the host was used') };
class HostDevice {}
const host = () => ({ navigator: { gpu: hostGpu }, GPUDevice: HostDevice });

const kept = host();
const messages = [];
const { warn } = console;
console.warn = message => messages.push(message);
setupGlobals(kept, { globals: 'install-missing' });
console.warn = warn;
assert.deepEqual([kept.navigator.gpu, kept.GPUDevice], [hostGpu, HostDevice]);
assert.equal(messages.length, 1, 'the app is told that navigator.gpu is not ours');
console.log('ok: the WebGPU of a host can be kept, with one message');

const replaced = host();
const gpu = setupGlobals(replaced, { globals: 'replace' });
assert.equal(replaced.navigator.gpu, gpu);
const adapter = await replaced.navigator.gpu.requestAdapter();
const device = await adapter.requestDevice();
assert.ok(device instanceof replaced.GPUDevice, 'the device comes from the runtime whose interfaces are installed');
const { STORAGE, COPY_SRC, COPY_DST, MAP_READ } = replaced.GPUBufferUsage;
const output = device.createBuffer({ size: 4, usage: STORAGE | COPY_SRC });
const readback = device.createBuffer({ size: 4, usage: COPY_DST | MAP_READ });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({
  code: '@group(0) @binding(0) var<storage, read_write> output: u32; @compute @workgroup_size(1) fn main() { output = 42u; }' }) } });
const encoder = device.createCommandEncoder();
const pass = encoder.beginComputePass();
pass.setPipeline(pipeline);
pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: output } }] }));
pass.dispatchWorkgroups(1);
pass.end();
encoder.copyBufferToBuffer(output, 0, readback, 0, 4);
device.queue.submit([encoder.finish()]);
await readback.mapAsync(replaced.GPUMapMode.READ);
assert.equal(new Uint32Array(readback.getMappedRange())[0], 42);
device.destroy();
console.log('ok: a replaced navigator.gpu computes on the chosen runtime');

// The way of the `webgpu` package, which libraries document: assign `globals`, then create().
const assigned = Object.assign({}, globals);
assert.deepEqual(Object.entries(assigned).filter(([, value]) => !value), []);
const plain = await (await create([]).requestAdapter()).requestDevice({ requiredFeatures: [['core-features-and-limits']] });
assert.ok(plain instanceof assigned.GPUDevice && plain.queue instanceof assigned.GPUQueue);
assert.ok(plain.createBuffer({ size: 4, usage: assigned.GPUBufferUsage.UNIFORM }) instanceof assigned.GPUBuffer);
plain.destroy();
console.log('ok: assigning globals gives the interface objects, and WebIDL turns a feature name into a string');

setupGlobals(globalThis, { globals: 'replace' });
assert.equal(providerInfo().navigatorGpu, 'doe');
console.log('ok: providerInfo() names the owner of navigator.gpu');
