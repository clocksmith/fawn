// Checked indirect draws through the whole frontend on the fake D3D12 device. The fake refuses a command whose buffer
// is in the wrong state, so this needs no GPU and runs on every machine. Shaders don't run on it: only order is tested.
//   node --test gpu-indirect-draws.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAdapter } from './d3d12-adapter.js';
import { createGPUObject } from './gpu-adapter.js';
import { GPUBufferUsage as B, GPUTextureUsage as T } from './gpu-constants.js';
import { FakeD3D12 } from './tests/d3d12-fake.js';
import { submit } from './tests/frontend-fixture.js';

const FORMAT = 'rgba8unorm';
const SHADER = `
@vertex fn vs() -> @builtin(position) vec4f { return vec4f(); }
@fragment fn fs() -> @location(0) vec4f { return vec4f(); }`;

async function openFakeDevice() {
  const fake = new FakeD3D12();
  const gpu = createGPUObject(() => createAdapter(fake, { dxcPath: 'C:\\dxcompiler.dll' }), new Set());
  const device = await (await gpu.requestAdapter()).requestDevice();
  const errors = [];
  device.addEventListener('uncapturederror', event => {
    event.preventDefault();
    errors.push(event.error.message);
  });
  return { device, errors };
}

const DRAWN_BY = {
  'in a pass': (pass, draw) => draw(pass),
  'in a bundle': (pass, draw, device) => {
    const encoder = device.createRenderBundleEncoder({ colorFormats: [FORMAT] });
    draw(encoder);
    pass.executeBundles([encoder.finish()]);
  },
};

for (const [where, record] of Object.entries(DRAWN_BY)) {
  test(`checked arguments are ready before an indirect draw ${where}`, async () => {
    const { device, errors } = await openFakeDevice();
    const module = device.createShaderModule({ code: SHADER });
    const pipeline = device.createRenderPipeline({
      layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: FORMAT }] },
    });
    const view = device.createTexture({ size: [4, 4], format: FORMAT, usage: T.RENDER_ATTACHMENT }).createView();
    const indirect = device.createBuffer({ size: 20, usage: B.INDIRECT });
    const index = device.createBuffer({ size: 4, usage: B.INDEX });
    submit(device, encoder => {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
      record(pass, target => {
        target.setPipeline(pipeline);
        target.setIndexBuffer(index, 'uint32');
        target.drawIndirect(indirect, 0);
        target.drawIndexedIndirect(indirect, 0);
      }, device);
      pass.end();
    });
    await new Promise(resolve => { setImmediate(resolve); }); // uncaptured errors arrive in a task of their own
    assert.deepEqual(errors, []);
    device.destroy();
  });
}
