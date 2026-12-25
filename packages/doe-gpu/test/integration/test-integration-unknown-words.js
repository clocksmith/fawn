#!/usr/bin/env node
// WebIDL: a word that an enumeration does not have is a TypeError at the call (a rejected promise from an asynchronous
// one), wherever it stands in a descriptor. It is no validation error, and reading goes no further.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const WORD = 'nonsense';
const TARGET_COUNT = 4;

const device = await requestNativeDeviceOrSkip('unknown words');
const { GPUBufferUsage: B, GPUShaderStage: S, GPUTextureUsage: T } = globalThis;

const uncaptured = [];
device.onuncapturederror = event => uncaptured.push(event.error.message);

const module = device.createShaderModule({ code: `
  @vertex fn v() -> @builtin(position) vec4f { return vec4f(); }
  @fragment fn f() -> @location(0) vec4f { return vec4f(); }` });
const texture = device.createTexture({ size: [1], format: 'rgba8unorm', usage: T.TEXTURE_BINDING | T.RENDER_ATTACHMENT });
const indices = device.createBuffer({ size: 4, usage: B.INDEX });

const pipeline = change => {
  const targets = Array.from({ length: TARGET_COUNT }, () => ({ format: 'rgba8unorm', writeMask: 0 }));
  const descriptor = { layout: 'auto', vertex: { module }, fragment: { module, targets } };
  change(descriptor, targets[0]);
  return descriptor;
};
const buffers = (stepMode, format) => [{ arrayStride: 4, stepMode, attributes: [{ format, offset: 0, shaderLocation: 0 }] }];
const depth = values => ({ format: 'depth24plus-stencil8', depthWriteEnabled: false, depthCompare: 'always', ...values });
const pipelines = {
  'blend factor': pipeline((_, target) => { target.blend = { color: { srcFactor: WORD }, alpha: {} }; }),
  'blend operation': pipeline((_, target) => { target.blend = { color: {}, alpha: { operation: WORD } }; }),
  'target format': pipeline((_, target) => { target.format = WORD; }),
  'member of every object': pipeline((_, target) => { target.blend = { color: { srcFactor: 'constructor' }, alpha: {} }; }),
  topology: pipeline(descriptor => { descriptor.primitive = { topology: WORD }; }),
  cullMode: pipeline(descriptor => { descriptor.primitive = { cullMode: WORD }; }),
  frontFace: pipeline(descriptor => { descriptor.primitive = { frontFace: WORD }; }),
  stripIndexFormat: pipeline(descriptor => { descriptor.primitive = { topology: 'line-strip', stripIndexFormat: WORD }; }),
  'step mode': pipeline(descriptor => { descriptor.vertex.buffers = buffers(WORD, 'float32'); }),
  'vertex format': pipeline(descriptor => { descriptor.vertex.buffers = buffers('vertex', WORD); }),
  'depth format': pipeline(descriptor => { descriptor.depthStencil = depth({ format: WORD }); }),
  depthCompare: pipeline(descriptor => { descriptor.depthStencil = depth({ depthCompare: WORD }); }),
  'stencil operation': pipeline(descriptor => { descriptor.depthStencil = depth({ stencilBack: { passOp: WORD } }); }),
};
for (const [name, descriptor] of Object.entries(pipelines)) {
  assert.throws(() => device.createRenderPipeline(descriptor), TypeError, name);
  await assert.rejects(device.createRenderPipelineAsync(descriptor), TypeError, name);
}

// Null in the place of a dictionary is an empty one: a blend component has defaults for every member, but a blend state
// needs both its components.
device.createRenderPipeline(pipeline((_, target) => { target.blend = { color: null, alpha: {} }; }));
device.createRenderPipeline(pipeline((_, target) => { target.blend = undefined; }));
for (const blend of [null, {}, { color: {} }, { alpha: {} }]) {
  const descriptor = pipeline((_, target) => { target.blend = blend; });
  assert.throws(() => device.createRenderPipeline(descriptor), TypeError, JSON.stringify(blend));
  await assert.rejects(device.createRenderPipelineAsync(descriptor), TypeError, JSON.stringify(blend));
}

const renderPass = values => device.createCommandEncoder().beginRenderPass({
  colorAttachments: [{ view: texture.createView(), loadOp: 'load', storeOp: 'store', ...values }],
});
const layout = entry => ({ entries: [{ binding: 0, visibility: S.COMPUTE, ...entry }] });
const calls = {
  'sampler address mode': () => device.createSampler({ addressModeV: WORD }),
  'sampler filter': () => device.createSampler({ mipmapFilter: WORD }),
  'sampler compare': () => device.createSampler({ compare: WORD }),
  'texture format': () => device.createTexture({ size: [1], format: WORD, usage: T.TEXTURE_BINDING }),
  'texture dimension': () => device.createTexture({ size: [1], format: 'rgba8unorm', dimension: WORD, usage: T.TEXTURE_BINDING }),
  'view dimension': () => texture.createView({ dimension: WORD }),
  'view aspect': () => texture.createView({ aspect: WORD }),
  'query type': () => device.createQuerySet({ type: WORD, count: 1 }),
  'buffer binding': () => device.createBindGroupLayout(layout({ buffer: { type: WORD } })),
  'sampler binding': () => device.createBindGroupLayout(layout({ sampler: { type: WORD } })),
  'texture binding': () => device.createBindGroupLayout(layout({ texture: { sampleType: WORD } })),
  'storage access': () => device.createBindGroupLayout(layout({ storageTexture: { access: WORD, format: 'rgba8unorm' } })),
  loadOp: () => renderPass({ loadOp: WORD }),
  storeOp: () => renderPass({ storeOp: WORD }),
  'index format': () => renderPass({}).setIndexBuffer(indices, WORD),
  'bundle format': () => device.createRenderBundleEncoder({ colorFormats: [WORD] }),
  'error filter': () => device.pushErrorScope(WORD),
};
for (const [name, call] of Object.entries(calls)) assert.throws(call, TypeError, name);

await device.queue.onSubmittedWorkDone();
assert.deepEqual(uncaptured, []);
console.log(`ok: ${Object.keys(pipelines).length + Object.keys(calls).length} unknown words are TypeErrors`);
device.destroy();
