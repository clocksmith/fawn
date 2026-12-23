#!/usr/bin/env node
// Error routing has one ordered owner: provider errors reach the package
// through the native uncaptured-error callback and are delivered to the
// package's error scopes together with package-detected errors, in call
// order. Each section covers one review finding on 3c53dabc8/afc744561:
// finish() reports once (1), scopes keep the first error (2), deep scope
// stacks (3), lost devices discard errors (5), WebIDL failures throw TypeError
// (6), provider-reported objects are invalid (7), finish() never throws and
// listeners follow EventTarget rules (8). Review of 9b7f5819b: a throwing
// listener cannot break GPU calls or lose errors (R1), errors raised before
// destroy() are delivered (R2), and an error during finish() invalidates the
// command buffer (R4).

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip, submitError } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('error routing');
const { GPUBufferUsage, GPUTextureUsage, GPUValidationError } = globalThis;

const a = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
const b = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
const BAD_WGSL = '@compute @workgroup_size(1) fn main() { let x: u32 = 1.5; }';

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

// Two command buffers that copy from a buffer destroyed before submit: each
// submit is a validation error.
function destroyedSourceCommands(count) {
  const source = device.createBuffer({ size: 64, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
  const commands = [];
  for (let index = 0; index < count; index += 1) {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, b, 0, 4);
    commands.push(encoder.finish());
  }
  source.destroy();
  return commands;
}

async function popAfter(action) {
  device.pushErrorScope('validation');
  let value;
  let thrown = null;
  try {
    value = action();
  } catch (error) {
    thrown = error;
  }
  return { value, thrown, error: await device.popErrorScope() };
}
const invalidBuffer = (await popAfter(() => device.createBuffer({ size: 16, usage: 0 }))).value;

async function eventsDuring(action) {
  const events = [];
  const listener = (event) => events.push(event.error);
  device.addEventListener('uncapturederror', listener);
  let value;
  try {
    value = action();
    await device.queue.onSubmittedWorkDone();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    device.removeEventListener('uncapturederror', listener);
  }
  return { value, events };
}

// 1. One error per finish(), whatever else invalidated the encoder.
for (const [name, record] of [
  ['misaligned copy then invalid-object copy', (encoder) => {
    encoder.copyBufferToBuffer(a, 0, b, 0, 3);
    encoder.copyBufferToBuffer(invalidBuffer, 0, b, 0, 16);
  }],
  ['invalid-object copy alone', (encoder) => encoder.copyBufferToBuffer(invalidBuffer, 0, b, 0, 16)],
  ['render pass without RENDER_ATTACHMENT then invalid-object copy', (encoder) => {
    const sampled = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: sampled.createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.end();
    encoder.copyBufferToBuffer(invalidBuffer, 0, b, 0, 16);
  }],
]) {
  const { value, events } = await eventsDuring(() => {
    const encoder = device.createCommandEncoder();
    record(encoder);
    return encoder.finish();
  });
  assert.equal(events.length, 1, `${name}: finish() reports one error, got ${events.length}`);
  assert(await submitError(device, value) instanceof GPUValidationError, `${name}: finish() returns an invalid command buffer`);
}
console.log('ok: finish() reports exactly one error');

// 2. A scope keeps the first error across provider and package errors.
const misalignedSubmit = () => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(a, 0, b, 0, 3);
  device.queue.submit([encoder.finish()]);
};
const packageError = () => device.createSampler({ lodMinClamp: 5, lodMaxClamp: 1 });
const providerFirst = await popAfter(() => {
  misalignedSubmit();
  packageError();
});
assert(providerFirst.error instanceof GPUValidationError, 'the scope captured an error');
assert(!providerFirst.error.message.includes('lodMinClamp'), `the earlier provider error wins: ${providerFirst.error.message}`);
const packageFirst = await popAfter(() => {
  packageError();
  misalignedSubmit();
});
assert(packageFirst.error.message.includes('lodMinClamp'), `the earlier package error wins: ${packageFirst.error.message}`);
console.log('ok: scopes keep the first error in call order');

// 3. Deep scope stacks: the package pushes no native scopes of its own.
for (const depth of [62, 63, 100]) {
  for (let index = 0; index < depth; index += 1) device.pushErrorScope('out-of-memory');
  device.pushErrorScope('validation');
  device.createShaderModule({ code: BAD_WGSL });
  const popped = [];
  for (let index = 0; index <= depth; index += 1) popped.push(await device.popErrorScope());
  assert(popped[0] instanceof GPUValidationError, `depth ${depth + 1}: the validation scope captured the error`);
  assert(popped.slice(1).every((error) => error === null), `depth ${depth + 1}: outer scopes stay empty`);
}
console.log('ok: scope stacks of any depth keep their errors');

// 5. A lost device discards errors.
{
  const adapter = await navigator.gpu.requestAdapter();
  const lost = await adapter.requestDevice();
  const events = [];
  lost.addEventListener('uncapturederror', (event) => events.push(event.error));
  lost.destroy();
  const sampler = lost.createSampler();
  const buffer = lost.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(events.length, 0, 'no uncapturederror after device loss');
  assert(sampler instanceof globalThis.GPUSampler, 'creation on a lost device returns a sampler');
  assert(buffer instanceof globalThis.GPUBuffer, 'creation on a lost device returns a buffer');
}
console.log('ok: a lost device discards errors');

// 6. WebIDL conversion failures throw TypeError even inside a scope.
for (const [name, action] of [
  ['createBindGroup without a layout', () => device.createBindGroup({ entries: [] })],
  ['createTexture(undefined)', () => device.createTexture(undefined)],
  ['createSampler with a non-object descriptor', () => device.createSampler(7)],
]) {
  const { thrown, error } = await popAfter(action);
  assert(thrown instanceof TypeError, `${name} throws TypeError, got ${thrown}`);
  assert.equal(error, null, `${name} reports nothing to the scope`);
}
console.log('ok: WebIDL conversion failures throw TypeError');

// 7. An object the provider reported but returned is invalid.
{
  const { value: module, error } = await popAfter(() => device.createShaderModule({ code: BAD_WGSL }));
  assert(error instanceof GPUValidationError, 'the WGSL error is reported');
  const info = await module.getCompilationInfo();
  assert(info.messages.length > 0, 'its compilation info is still available');
  const pipeline = await popAfter(() => device.createComputePipeline({ layout: 'auto', compute: { module } }));
  assert(pipeline.error instanceof GPUValidationError, 'the module is invalid: a pipeline from it is a validation error');
}
console.log('ok: provider-reported objects are invalid');

// 8. finish() never throws; listeners follow EventTarget rules.
{
  const listener = () => {};
  device.addEventListener('uncapturederror', listener);
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(invalidBuffer, 0, b, 0, 16);
  device.removeEventListener('uncapturederror', listener);
  const commands = encoder.finish();
  assert(await submitError(device, commands) instanceof GPUValidationError, 'finish() without an observer returns an invalid command buffer');
  await settle(); // its queued uncapturederror fires to no listener

  const seen = [];
  const object = { handleEvent: (event) => seen.push(event.error) };
  device.addEventListener('uncapturederror', object);
  packageError();
  assert.equal(seen.length, 0, 'uncapturederror fires from a queued task, not inside the call');
  await settle();
  device.removeEventListener('uncapturederror', object);
  assert.equal(seen.length, 1, 'a handleEvent listener object receives the event');

  let calls = 0;
  device.addEventListener('uncapturederror', () => { calls += 1; }, { once: true });
  packageError();
  await settle();
  assert.equal(calls, 1, 'a once listener runs');
  const counting = () => { others += 1; };
  let others = 0;
  device.addEventListener('uncapturederror', counting);
  packageError();
  await settle();
  device.removeEventListener('uncapturederror', counting);
  assert.deepEqual([calls, others], [1, 1], 'after its single call the once listener is gone');
}
console.log('ok: finish() never throws and listeners follow EventTarget rules');

// R1. A listener that throws: no GPU call throws its exception, and no error
// is lost.
{
  const uncaught = [];
  const onUncaught = (error) => uncaught.push(error);
  process.on('uncaughtException', onUncaught);
  let calls = 0;
  const listener = () => {
    calls += 1;
    if (calls === 1) throw new Error('listener boom');
  };
  device.addEventListener('uncapturederror', listener);
  const [first, second] = destroyedSourceCommands(2);
  device.queue.submit([first]);
  device.queue.submit([second]);
  device.pushErrorScope('validation');
  assert.equal(await device.popErrorScope(), null, 'the scope pushed after the errors stays empty');
  device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(invalidBuffer, 0, b, 0, 16);
  encoder.finish();
  await settle();
  device.removeEventListener('uncapturederror', listener);
  process.off('uncaughtException', onUncaught);
  assert.equal(calls, 3, `every error reaches the listener (2 submits, 1 finish), got ${calls}`);
  assert.equal(uncaught.length, 1, 'the listener exception is reported as uncaught once');
  assert.equal(uncaught[0].message, 'listener boom');
}
console.log('ok: a throwing listener neither escapes GPU calls nor loses errors');

// R4. An error during finish() makes the command buffer invalid.
{
  const { value, error } = await popAfter(() => {
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(a, 0, b, 0, 3);
    return encoder.finish();
  });
  assert(error instanceof GPUValidationError, 'the misaligned copy is reported');
  assert(await submitError(device, value) instanceof GPUValidationError, 'the command buffer from a failed finish() is invalid');
}
console.log('ok: a failed finish() returns an invalid command buffer');

// R5. Remaining class-b sites: a writeBuffer past the buffer's end inside a
// scope is a validation error, a provider-reported uncaptured error has its
// GPUError class, a render bundle encoder finished twice and a command
// encoder finished with an open pass report validation errors.
{
  const range = await popAfter(() => device.queue.writeBuffer(b, 60, new Uint32Array(4)));
  assert.equal(range.thrown, null, 'writeBuffer out of range does not throw inside a scope');
  assert(range.error instanceof GPUValidationError, 'writeBuffer out of range is a validation error');

  const events = [];
  const listener = (event) => events.push(event.error);
  device.addEventListener('uncapturederror', listener);
  const [commands] = destroyedSourceCommands(1);
  device.queue.submit([commands]);
  await settle();
  device.removeEventListener('uncapturederror', listener);
  assert.equal(events.length, 1, 'the provider error is uncaptured once');
  assert(events[0] instanceof GPUValidationError, `an uncaptured provider error is a GPUValidationError, got ${events[0]?.constructor?.name}`);

  const bundleEncoder = device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] });
  const bundle = bundleEncoder.finish();
  const twice = await popAfter(() => bundleEncoder.finish());
  assert.equal(twice.thrown, null, 'a second bundle finish() does not throw');
  assert(twice.error instanceof GPUValidationError, 'a second bundle finish() is a validation error');
  const execute = async (candidate) => (await popAfter(() => {
    const target = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.executeBundles([candidate]);
    pass.end();
    return encoder.finish();
  })).error;
  assert.equal(await execute(bundle), null, 'the first bundle is valid');
  assert(await execute(twice.value) instanceof GPUValidationError, 'and returns an invalid bundle');

  const locked = await popAfter(() => {
    const encoder = device.createCommandEncoder();
    encoder.beginComputePass();
    return encoder.finish();
  });
  assert.equal(locked.thrown, null, 'finish() with an open pass does not throw');
  assert(locked.error instanceof GPUValidationError, 'finish() with an open pass is a validation error');
  assert(await submitError(device, locked.value) instanceof GPUValidationError, 'and returns an invalid command buffer');
}
console.log('ok: writeBuffer range, uncaptured error classes, bundle reuse and locked finish are validation errors');

// R2. Errors generated before destroy() are delivered.
{
  const events = [];
  device.addEventListener('uncapturederror', (event) => events.push(event.error));
  const [commands] = destroyedSourceCommands(1);
  device.queue.submit([commands]);
  device.destroy();
  await settle();
  assert.equal(events.length, 1, `the error raised before destroy() is delivered, got ${events.length}`);
}
console.log('ok: errors raised before destroy() are delivered');
