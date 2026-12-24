// Barriers the Vulkan driver records between work of the frontend's own and the commands that depend on it.
//   node build-host-library.js && node --test vulkan-barriers.test.js
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUTextureUsage as T } from './gpu-constants.js';
import { resolveHost } from './provider.js';
import { gpuWithDriver, skipReason, submit } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';
import { OP } from './vulkan-stream.js';

const FORMAT = 'rgba8unorm';
const NAMES = new Map([[OP.BARRIER, 'barrier'], [OP.DISPATCH, 'dispatch'], [OP.DRAW_INDIRECT, 'drawIndirect']]);
const COUNTER = `
@group(0) @binding(0) var<storage, read_write> count: u32;
@compute @workgroup_size(1) fn main() { count += 1u; }`;
const TRIANGLE = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3))[i], 0, 1);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1); }`;

const reason = () => skipReason() || (resolveHost().backend === 'vulkan' ? false : 'needs Vulkan');

/** Log the barriers, dispatches and indirect draws that reach the native command stream. */
function logStream(stream, log) {
  for (const method of ['three', 'four', 'at']) {
    const write = stream[method];
    stream[method] = (op, ...operands) => {
      if (NAMES.has(op)) log.push(NAMES.get(op));
      return write.call(stream, op, ...operands);
    };
  }
}

testUnless(reason())('an indirect draw waits for the check of its arguments', async () => {
  const log = [];
  const adapter = await gpuWithDriver(driver => { logStream(driver.queue.stream, log); }).requestAdapter();
  const device = await adapter.requestDevice();
  const counter = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: COUNTER }) },
  });
  const count = device.createBuffer({ size: 4, usage: B.STORAGE });
  const group = device.createBindGroup({
    layout: counter.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: count } }],
  });
  const module = device.createShaderModule({ code: TRIANGLE });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module },
    fragment: { module, targets: [{ format: FORMAT }] },
  });
  const view = device.createTexture({ size: [4, 4], format: FORMAT, usage: T.RENDER_ATTACHMENT }).createView();
  const indirect = device.createBuffer({ size: 16, usage: B.INDIRECT });
  const bundleEncoder = device.createRenderBundleEncoder({ colorFormats: [FORMAT] });
  bundleEncoder.setPipeline(pipeline);
  bundleEncoder.drawIndirect(indirect, 0);
  const bundle = bundleEncoder.finish();

  const render = (encoder, loadOp, draw) => {
    const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    draw(pass);
    pass.end();
  };
  const record = draw => encoder => {
    render(encoder, 'clear', pass => pass.draw(3));
    // The second dispatch needs a barrier, and that one covers the target too. After it, only the check needs another.
    const compute = encoder.beginComputePass();
    compute.setPipeline(counter);
    compute.setBindGroup(0, group);
    compute.dispatchWorkgroups(1);
    compute.dispatchWorkgroups(1);
    compute.end();
    render(encoder, 'load', draw);
  };
  try {
    for (const draw of [pass => pass.drawIndirect(indirect, 0), pass => pass.executeBundles([bundle])]) {
      submit(device, record(draw)); // the first run also moves the target to its layout
      log.length = 0;
      submit(device, record(draw));
      assert.deepEqual(log.slice(-6), ['dispatch', 'barrier', 'dispatch', 'dispatch', 'barrier', 'drawIndirect']);
    }
    await device.queue.onSubmittedWorkDone();
  } finally {
    device.destroy();
  }
});
