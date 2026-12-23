#!/usr/bin/env node
// A validation error that no error scope and no uncapturederror listener sees
// still does not throw. WebGPU section 22.3 (dispatch error) gives an error two
// ways out, the current scope or an uncapturederror event, and section 13.1 and
// the creation algorithms only ever "generate a validation error".

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('unobserved errors');
const { GPUBufferUsage, GPUTextureUsage } = globalThis;
const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
const depth = device.createTexture({ size: [1, 1], format: 'depth24plus-stencil8', usage: GPUTextureUsage.TEXTURE_BINDING });
const buffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST });
const module = device.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
const encoder = device.createCommandEncoder();
const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
pass.end();
encoder.finish();

const cases = {
  'createBuffer without a usage': () => device.createBuffer({ size: 16, usage: 0 }),
  'createTexture without a usage': () => device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: 0 }),
  'createSampler with crossed LOD clamps': () => device.createSampler({ lodMinClamp: 5, lodMaxClamp: 1 }),
  'createShaderModule with bad WGSL': () => device.createShaderModule({ code: 'not a shader' }),
  'createComputePipeline with a missing entry point': () => device.createComputePipeline({
    layout: 'auto', compute: { module, entryPoint: 'missing' },
  }),
  'createView of one aspect in the combined format': () => depth.createView({ aspect: 'depth-only', format: 'depth24plus-stencil8' }),
  'writeBuffer past the end': () => device.queue.writeBuffer(buffer, 12, new Uint32Array(4)),
  'draw on an ended pass': () => pass.draw(1),
  'a command on a finished encoder': () => encoder.clearBuffer(buffer),
};
const thrown = [];
for (const [name, action] of Object.entries(cases)) {
  device.pushErrorScope('validation');
  action();
  assert(await device.popErrorScope(), `${name} is a validation error`);
  try {
    action();
  } catch (error) {
    thrown.push(`${name}: ${error.message}`);
  }
}
assert.deepEqual(thrown, [], 'no validation error throws');
console.log(`ok: ${Object.keys(cases).length} unobserved validation errors do not throw`);
device.destroy();
