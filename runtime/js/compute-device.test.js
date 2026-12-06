// Check compile/record/bind/submit boundaries without simulating shader execution.
import assert from 'node:assert/strict';
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { compileWGSL } from './wgsl.js';

const code = `
@group(0) @binding(3) var<storage, read> input: array<u32>;
@group(0) @binding(7) var<storage, read_write> output: array<u32>;
@compute @workgroup_size(4)
fn main(@builtin(global_invocation_id) id: vec3u) { output[id.x] = input[id.x]; }`;
const calls = [];
const pending = [];
const driver = {
  compileShader: compileWGSL,
  allocate: () => ({}), release() {},
  createComputePipeline(shader) { calls.push(['pipeline', shader]); return { shader }; },
  dispatchCompute(program, buffers, lengths, dims) {
    calls.push(['dispatch', program, buffers, lengths, dims]);
    return new Promise((resolve) => pending.push(resolve));
  },
  releaseComputePipeline() { calls.push(['releasePipeline']); }, close() { calls.push(['closed']); },
};
const device = createBufferDevice(driver, createComputeSurface);
const other = createBufferDevice(driver, createComputeSurface);
const module = device.createShaderModule({ code });
async function expectValidation(target, action, match) {
  target.pushErrorScope('validation');
  const result = action();
  const error = await target.popErrorScope();
  assert.equal(error?.name, 'GPUValidationError');
  assert.match(error.message, match);
  return result;
}
const badPipeline = await expectValidation(other, () => other.createComputePipeline({ layout: 'auto', compute: { module } }), /on this device/);
await expectValidation(other, () => badPipeline.getBindGroupLayout(0), /invalid/);
other.pushErrorScope('validation');
await assert.rejects(other.createComputePipelineAsync({ layout: 'auto', compute: { module } }),
  { name: 'GPUPipelineError', reason: 'validation' });
assert.equal(await other.popErrorScope(), null);
const badModule = await expectValidation(device, () => device.createShaderModule({ code: '@compute broken' }), /./);
assert.equal((await badModule.getCompilationInfo()).messages[0].type, 'error');
const descriptor = { layout: 'auto', compute: { module } };
const pipeline = device.createComputePipeline(descriptor);
const layout = pipeline.getBindGroupLayout(0);
const source = device.createBuffer({ size: 16, usage: 128 });
const target = device.createBuffer({ size: 16, usage: 128 });
const entries = [{ binding: 3, resource: { buffer: source } }, { binding: 7, resource: { buffer: target } }];
await expectValidation(device, () => device.createBindGroup({ layout, entries: entries.slice(1) }), /missing/);
await expectValidation(device, () => device.createBindGroup({ layout, entries: [entries[0], entries[0]] }), /duplicate/);
await expectValidation(device, () => device.createBindGroup({ layout, entries: [{ binding: 3, resource: { buffer: source, size: 18 } }] }), /range/);
const group = device.createBindGroup({ layout, entries });
const invalidEncoder = device.createCommandEncoder();
const invalidPass = invalidEncoder.beginComputePass();
invalidPass.setPipeline(pipeline);
invalidPass.dispatchWorkgroups(2);
invalidPass.setBindGroup(0, group);
invalidPass.dispatchWorkgroups(65536);
invalidPass.dispatchWorkgroups(2);
invalidPass.end();
invalidPass.end();
const invalidRecording = await expectValidation(device, () => invalidEncoder.finish(), /group/);
const premature = device.createCommandEncoder();
premature.beginComputePass();
const unfinished = await expectValidation(device, () => premature.finish(), /pass/);
await expectValidation(device, () => device.queue.submit([unfinished]), /invalid/);

function validCommand() {
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(2);
  pass.end();
  return encoder.finish();
}
const consumed = validCommand();
await expectValidation(device, () => device.queue.submit([consumed, invalidRecording]), /invalid/);
await expectValidation(device, () => device.queue.submit([consumed]), /unsubmitted/);
await device.queue.onSubmittedWorkDone();
assert.deepEqual(calls.map(([name]) => name), ['pipeline']);
device.queue.submit([validCommand()]);
source.destroy();
await new Promise((resolve) => setImmediate(resolve));
assert.deepEqual(calls.map(([name]) => name), ['pipeline', 'dispatch']);
assert.deepEqual(calls[1][3], [16, 16]);
assert.deepEqual(calls[1][4], [2, 1, 1]);
pending.shift()();
await device.queue.onSubmittedWorkDone();
device.destroy();
other.destroy();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(calls.filter(([name]) => name === 'releasePipeline').length, 1);
assert.equal(calls.filter(([name]) => name === 'closed').length, 2);
console.log('compute-device.test: pass');


const nativeFailure = createBufferDevice({ ...driver,
  createComputePipeline() { throw new Error('native pipeline compilation failed'); },
}, createComputeSurface);
const raw = nativeFailure.createShaderModule({ code });
const desc = { layout: 'auto', compute: { module: raw } };
nativeFailure.pushErrorScope('internal');
nativeFailure.createComputePipeline(desc);
assert.equal((await nativeFailure.popErrorScope()).name, 'GPUInternalError');
nativeFailure.pushErrorScope('internal');
await assert.rejects(nativeFailure.createComputePipelineAsync(desc), { name: 'GPUPipelineError', reason: 'internal' });
assert.equal(await nativeFailure.popErrorScope(), null);
nativeFailure.destroy();

const configured = createBufferDevice(driver, createComputeSurface);
const configuredModule = configured.createShaderModule({ code });
const storage = { binding: 7, visibility: 4, buffer: { type: 'storage', minBindingSize: 8 } };
const readOnly = { binding: 3, visibility: 4, buffer: { type: 'read-only-storage' } };
const declared = configured.createBindGroupLayout({ entries: [storage, readOnly] });
const equivalent = configured.createBindGroupLayout({ entries: [readOnly, storage] });
const explicitPipeline = configured.createComputePipeline({
  layout: configured.createPipelineLayout({ bindGroupLayouts: [declared] }), compute: { module: configuredModule },
});
storage.buffer.minBindingSize = 32;
const inBuffer = configured.createBuffer({ size: 16, usage: 128 });
const outBuffer = configured.createBuffer({ size: 16, usage: 128 });
const configuredGroup = configured.createBindGroup({ layout: equivalent,
  entries: [{ binding: 3, resource: { buffer: inBuffer } }, { binding: 7, resource: { buffer: outBuffer } }] });
await expectValidation(configured, () => configured.createBindGroupLayout({ entries: [readOnly, readOnly] }), /duplicate/);
await expectValidation(configured, () => configured.createComputePipeline({
  layout: configured.createPipelineLayout({ bindGroupLayouts: [] }), compute: { module: configuredModule },
}), /incompatible/);
const unaligned = configured.createBuffer({ size: 19, usage: 128 });
await expectValidation(configured, () => configured.createBindGroup({ layout: equivalent,
  entries: [{ binding: 3, resource: { buffer: inBuffer } }, { binding: 7, resource: { buffer: unaligned } }] }),
  /binding size/);
const work = configured.createCommandEncoder();
const dispatch = work.beginComputePass();
dispatch.setPipeline(explicitPipeline);
dispatch.setBindGroup(0, configuredGroup);
dispatch.dispatchWorkgroups(1);
dispatch.end();
configured.queue.submit([work.finish()]);
await new Promise(resolve => setImmediate(resolve));
assert.equal(pending.length, 1);
pending.shift()();
await configured.queue.onSubmittedWorkDone();
configured.destroy();
