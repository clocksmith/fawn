// A buffer destroyed after a command named it: the submission is a validation error, not a crash, and leaves the
// queue as it was (https://gpuweb.github.io/gpuweb/#dom-gpuqueue-submit).
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('destroyed after recording');
const early = [];
device.addEventListener('uncapturederror', event => early.push(event.error.message));
const U = GPUBufferUsage;
const make = (words = [1, 2]) => {
  const buffer = device.createBuffer({ size: 8, usage: U.STORAGE | U.VERTEX | U.COPY_SRC | U.COPY_DST });
  device.queue.writeBuffer(buffer, 0, Uint32Array.from(words));
  return buffer;
};
const result = make();
const readback = device.createBuffer({ size: 8, usage: U.MAP_READ | U.COPY_DST });
const texture = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> words: array<u32>;
  @compute @workgroup_size(1) fn main() { words[0] += 5u; }` }) } });
const groupOf = buffer => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });

const vertices = `@vertex fn vs(@location(0) p: f32) -> @builtin(position) vec4f { return vec4f(p); }
  @fragment fn fs() -> @location(0) vec4f { return vec4f(1); }`;
const triangle = device.createRenderPipeline({
  layout: 'auto',
  vertex: { module: device.createShaderModule({ code: vertices }), buffers: [{ arrayStride: 0, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32' }] }] },
  fragment: { module: device.createShaderModule({ code: vertices }), targets: [{ format: 'rgba8unorm' }] },
});
const draw = (target, buffer) => {
  target.setPipeline(triangle);
  target.setVertexBuffer(0, buffer);
  target.draw(3);
};
const attachments = { colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] };

// Each records one use of the buffer; a returned function goes on after the buffer may be gone.
const record = {
  source(encoder, buffer) { encoder.copyBufferToBuffer(buffer, 0, result, 0, 8); },
  destination(encoder, buffer) { encoder.copyBufferToBuffer(result, 0, buffer, 0, 8); },
  binding(encoder, buffer) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, groupOf(buffer));
    pass.dispatchWorkgroups(1);
    pass.end();
  },
  'binding, dispatched later'(encoder, buffer) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, groupOf(buffer));
    return () => { pass.dispatchWorkgroups(1); pass.end(); };
  },
  'binding, set later'(encoder, buffer) {
    const group = groupOf(buffer);
    return () => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(1);
      pass.end();
    };
  },
  'binding in a render-first encoder'(encoder, buffer) {
    encoder.beginRenderPass(attachments).end();
    return record['binding, dispatched later'](encoder, buffer);
  },
  vertex(encoder, buffer) {
    const pass = encoder.beginRenderPass(attachments);
    draw(pass, buffer);
    pass.end();
  },
  bundle(encoder, buffer) {
    const recorder = device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] });
    draw(recorder, buffer);
    const bundle = recorder.finish();
    return () => {
      const pass = encoder.beginRenderPass(attachments);
      pass.executeBundles([bundle]);
      pass.end();
    };
  },
};
// What the encoder still does after the buffer is gone; a render pass and a clear are recorded at once.
const after = {
  nothing() {},
  clear(encoder) { encoder.clearBuffer(result); },
  render(encoder) {
    encoder.beginRenderPass(attachments).end();
  },
};
const other = make([70, 80]);
const valid = () => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(other, 0, result, 0, 8);
  return encoder.finish();
};

let cases = 0;
for (const use of Object.keys(record)) {
  for (const then of Object.keys(after)) {
    for (const when of ['before finish', 'after finish']) {
      const buffer = make();
      const encoder = device.createCommandEncoder();
      const rest = record[use](encoder, buffer);
      if (when === 'before finish') buffer.destroy();
      rest?.();
      after[then](encoder);
      const commands = encoder.finish();
      if (when === 'after finish') buffer.destroy();
      device.pushErrorScope('validation');
      device.queue.submit([valid(), commands]);
      const error = await device.popErrorScope();
      await Promise.resolve();
      assert.deepEqual(early, [], `${use}, ${then}, ${when}: encoding and finish() report nothing`);
      assert.ok(error instanceof GPUValidationError, `${use}, ${then}, ${when}: the submit is a validation error`);
      cases += 1;
    }
  }
}
const encoder = device.createCommandEncoder();
encoder.copyBufferToBuffer(result, 0, readback, 0, 8);
device.queue.submit([encoder.finish()]);
await readback.mapAsync(GPUMapMode.READ);
assert.deepEqual([...new Uint32Array(readback.getMappedRange())], [1, 2], 'a refused submission runs nothing');

// The same for a texture named by a copy and by an attachment.
for (const use of ['copy', 'attachment']) {
  const gone = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const wide = device.createBuffer({ size: 256, usage: U.COPY_DST });
  const commands = device.createCommandEncoder();
  if (use === 'copy') commands.copyTextureToBuffer({ texture: gone }, { buffer: wide, bytesPerRow: 256 }, [1, 1]);
  else commands.beginRenderPass({ colorAttachments: [{ view: gone.createView(), loadOp: 'clear', storeOp: 'store' }] }).end();
  gone.destroy();
  const finished = commands.finish();
  device.pushErrorScope('validation');
  device.queue.submit([finished]);
  assert.ok(await device.popErrorScope() instanceof GPUValidationError, `texture ${use}: the submit is a validation error`);
  cases += 1;
}

// A command that is invalid by itself still fails finish(), destroyed buffer or not.
{
  const buffer = make();
  const commands = device.createCommandEncoder();
  commands.copyBufferToBuffer(buffer, 0, result, 0, 8);
  commands.copyBufferToBuffer(result, 0, readback, 0, 6);
  buffer.destroy();
  device.pushErrorScope('validation');
  commands.finish();
  assert.ok(await device.popErrorScope() instanceof GPUValidationError, 'an invalid copy fails finish()');
}
assert.deepEqual(early, [], 'nothing was reported outside a submit');
device.destroy();
console.log(`ok: ${cases} submissions that name a destroyed buffer or texture are refused, and the queue goes on`);
