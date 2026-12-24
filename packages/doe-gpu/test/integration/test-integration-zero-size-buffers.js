#!/usr/bin/env node
// Zero-size buffers keep size 0 all the way to the provider: they map to empty
// ranges, unmap before submission, zero-byte copies validate their offsets,
// and an indexed draw reading past an empty index buffer is a validation error.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';

const target = {};
setupGlobals(target);
// A provider may offer its only adapter (lavapipe for the C runtime) as the fallback.
const adapter = await target.navigator.gpu.requestAdapter()
  ?? await target.navigator.gpu.requestAdapter({ forceFallbackAdapter: true });
if (!adapter) {
  console.log('zero-size buffers: skipped (GPU adapter unavailable)');
  process.exit(0);
}
const device = await adapter.requestDevice();
const { GPUBufferUsage, GPUMapMode, GPUTextureUsage, GPUValidationError } = target;

async function errorOf(action) {
  device.pushErrorScope('validation');
  action();
  return device.popErrorScope();
}

const empty = device.createBuffer({ size: 0, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
const target16 = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
assert.equal(empty.size, 0);
const mapped = device.createBuffer({ size: 0, usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
assert.equal(mapped.getMappedRange().byteLength, 0);
mapped.unmap();
assert.equal(await errorOf(() => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(mapped, 0, target16, 0, 0);
  device.queue.submit([encoder.finish()]);
}), null, 'a zero-size buffer created mapped is unmapped for submission');
const readable = device.createBuffer({ size: 0, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
await readable.mapAsync(GPUMapMode.READ);
assert.equal(readable.getMappedRange().byteLength, 0);
readable.unmap();
console.log('ok: zero-size buffers report size 0 and map to empty ranges');

assert.equal(await errorOf(() => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(empty, 0, target16, 0, 0);
  device.queue.submit([encoder.finish()]);
}), null, 'a zero-byte copy from a zero-size buffer is valid');
assert(await errorOf(() => {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(empty, 4, target16, 0, 0);
  encoder.finish();
}) instanceof GPUValidationError, 'a zero-byte copy past the end of a zero-size buffer is rejected at finish');
console.log('ok: zero-byte copies validate their offsets');

{
  const indices = device.createBuffer({ size: 0, usage: GPUBufferUsage.INDEX });
  const module = device.createShaderModule({
    code: `@vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }
           @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }`,
  });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: { module, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] },
  });
  const view = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
  async function drawIndexed(firstIndex) {
    return errorOf(() => {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setIndexBuffer(indices, 'uint32');
      pass.drawIndexed(0, 1, firstIndex);
      pass.end();
      encoder.finish();
    });
  }
  assert.equal(await drawIndexed(0), null, 'an empty draw from an empty index buffer is valid');
  assert(await drawIndexed(1) instanceof GPUValidationError, 'firstIndex past an empty index buffer is rejected');

  // An empty vertex buffer, at the end of a larger one: valid while no draw is known to read it. The GPU then skips
  // the draws that would, which only the GPU can tell.
  const vertexModule = device.createShaderModule({
    code: `@vertex fn vs(@location(0) corner: vec2f) -> @builtin(position) vec4f { return vec4f(corner, 0.0, 1.0); }
           @fragment fn fs() -> @location(0) vec4f { return vec4f(1.0); }`,
  });
  const vertexPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: vertexModule, buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] }] },
    fragment: { module: vertexModule, targets: [{ format: 'rgba8unorm' }] },
  });
  const dataBuffer = (usage, data) => {
    const buffer = device.createBuffer({ size: data.byteLength, usage: usage | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buffer, 0, data);
    return buffer;
  };
  const vertices = dataBuffer(GPUBufferUsage.VERTEX, Float32Array.of(-1, -1, 3, -1, -1, 3));
  const threeIndices = dataBuffer(GPUBufferUsage.INDEX, Uint32Array.of(0, 1, 2));
  const drawArguments = dataBuffer(GPUBufferUsage.INDIRECT, Uint32Array.of(3, 1, 0, 0, 0));
  const texture = device.createTexture({
    size: [1, 1], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const pixel = device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  /** Whether the draw reached the texture, or its validation error. */
  async function drawFrom(offset, record) {
    const error = await errorOf(() => {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(vertexPipeline);
      pass.setVertexBuffer(0, vertices, offset);
      pass.setIndexBuffer(threeIndices, 'uint32');
      record(pass);
      pass.end();
      encoder.copyTextureToBuffer({ texture }, { buffer: pixel }, [1, 1]);
      device.queue.submit([encoder.finish()]);
    });
    if (error) return error;
    await pixel.mapAsync(GPUMapMode.READ);
    const isDrawn = new Uint8Array(pixel.getMappedRange())[0] === 255;
    pixel.unmap();
    return isDrawn;
  }
  const draws = {
    drawIndexed: pass => pass.drawIndexed(3),
    drawIndirect: pass => pass.drawIndirect(drawArguments, 0),
    drawIndexedIndirect: pass => pass.drawIndexedIndirect(drawArguments, 0),
  };
  for (const [name, record] of Object.entries(draws)) {
    assert.equal(await drawFrom(0, record), true, `${name} from three vertices`);
    assert.equal(await drawFrom(vertices.size, record), false, `${name} from an empty vertex buffer`);
  }
  assert.equal(await drawFrom(vertices.size, pass => pass.draw(0)), false, 'draw(0) from an empty vertex buffer');
  assert(await drawFrom(vertices.size, pass => pass.draw(1)) instanceof GPUValidationError, 'draw(1) from an empty vertex buffer');
  console.log('ok: an empty vertex buffer is valid until a draw is known to read it');
  console.log('ok: indexed draws see the real zero size');
}
device.destroy();
