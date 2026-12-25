#!/usr/bin/env node
// Many render pipelines requested at once: each promise gives its own pipeline, which draws with its own entry points,
// constants, vertex layout and blending. A wrong one rejects without an error at the device, and the end of a worker or
// of the device while pipelines are still being created does no harm.

import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const COUNT = 48;
const HEIGHT = 1;
const FORMAT = 'rgba8unorm';
const ROW_BYTES = 256;
const CLEAR = 51; // 0.2 in the red channel, to which every pipeline adds.
const GREEN = 102;

const device = await requestNativeDeviceOrSkip('async render pipelines');
const { GPUBufferUsage: B, GPUMapMode: M, GPUTextureUsage: T } = globalThis;

const ADD = { operation: 'add', srcFactor: 'one', dstFactor: 'one' };
const request = (i, constants = { green: GREEN / 255 }, format = FORMAT) => device.createRenderPipelineAsync({
  label: `pipeline ${i}`,
  layout: 'auto',
  vertex: {
    module: device.createShaderModule({ code: `
      override column: f32 = 0;
      @vertex fn vertex${i}(@location(${i % 8}) offset: f32) -> @builtin(position) vec4f {
        return vec4f((column + offset) / ${COUNT} * 2 - 1, 0, 0, 1);
      }` }),
    entryPoint: `vertex${i}`,
    constants: { column: i },
    buffers: [null, { arrayStride: 8, attributes: [{ shaderLocation: i % 8, offset: 4, format: 'float32' }] }],
  },
  fragment: {
    module: device.createShaderModule({ code: `
      override green: f32 = 0;
      @fragment fn fragment${i}() -> @location(0) vec4f { return vec4f(${i} / 255.0, green, 0, 0); }` }),
    entryPoint: `fragment${i}`,
    constants,
    targets: [{ format, blend: { color: ADD, alpha: ADD } }],
  },
  primitive: { topology: 'point-list' },
});

if (!isMainThread) {
  for (let i = 0; i < COUNT; i++) request(i).catch(() => {});
  parentPort.postMessage('started');
} else {
  const uncaptured = [];
  device.onuncapturederror = event => uncaptured.push(event.error.message);
  device.pushErrorScope('internal');
  device.pushErrorScope('validation');
  const refused = [request(COUNT, { missing: 1 }), request(COUNT, {}, 'rgba8uint')]
    .map(pipeline => assert.rejects(pipeline, { name: 'GPUPipelineError', reason: 'validation' }));
  const pipelines = await Promise.all(Array.from({ length: COUNT }, (_, i) => request(i)));
  await Promise.all(refused);

  const vertices = device.createBuffer({ size: 8, usage: B.VERTEX | B.COPY_DST });
  device.queue.writeBuffer(vertices, 0, new Float32Array([99, 0.5]));
  const target = device.createTexture({ size: [COUNT, HEIGHT], format: FORMAT, usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
  const result = device.createBuffer({ size: ROW_BYTES, usage: B.COPY_DST | B.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({
    colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [CLEAR / 255, 0, 0, 1] }],
  });
  pass.setVertexBuffer(1, vertices);
  pipelines.forEach((pipeline, i) => {
    assert.equal(pipeline.label, `pipeline ${i}`);
    pass.setPipeline(pipeline);
    pass.draw(1);
  });
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: result, bytesPerRow: ROW_BYTES }, [COUNT, HEIGHT]);
  device.queue.submit([encoder.finish()]);
  await result.mapAsync(M.READ);
  assert.deepEqual([...new Uint8Array(result.getMappedRange(), 0, COUNT * 4)],
    pipelines.flatMap((_, i) => [CLEAR + i, GREEN, 0, 255]));
  for (const kind of ['validation', 'internal']) assert.equal((await device.popErrorScope())?.message, undefined, kind);

  for (const end of ['by itself', 'terminated']) {
    const worker = new Worker(fileURLToPath(import.meta.url));
    const exited = new Promise(resolve => { worker.once('exit', resolve); });
    worker.once('error', error => { throw error; });
    await new Promise(resolve => { worker.once('message', resolve); });
    if (end === 'terminated') await worker.terminate(); // Its exit code is 1 in Node and 0 in Bun.
    else assert.equal(await exited, 0);
    await exited;
  }

  const late = Array.from({ length: COUNT }, (_, i) => request(i));
  device.destroy();
  assert.equal((await Promise.all(late)).length, COUNT); // A lost device gives invalid pipelines, not errors.
  assert.deepEqual(uncaptured, []);
  for (let i = 0; i < COUNT; i++) request(i).catch(() => {}); // The program ends meanwhile.
  console.log(`ok: ${COUNT} render pipelines requested at once`);
}
