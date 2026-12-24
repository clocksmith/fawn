#!/usr/bin/env node
// A fragment shader reads the pixel center, the depth, and the interpolated 1/w of its vertices. The shader also has minus
// signs without spaces between them, which WGSL reads as two operators.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'fragment position', SIZE = 4, ROW = 256, DEPTH = 0.25, W = [1, 2, 4];

async function openDevice() {
  try {
    setupGlobals();
    return await (await navigator.gpu.requestAdapter())?.requestDevice() ?? null;
  } catch (error) {
    if (isSkippableNativeAvailabilityError(error)) return null;
    throw error;
  }
}

const device = await openDevice();
if (!device) {
  console.log(`${NAME}: skipped (no native device)`);
  process.exit(0);
}

const SHARED = `
struct Out { @builtin(position) position: vec4f, @location(0) corner: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let corner = vec2f(f32(i & 1u) * 4.0, f32(i >> 1u) * 4.0);
  let w = array(${W.map((w) => `${w}.0`)})[i];
  return Out(vec4f(vec2f(corner--1.0 - 2.0) * w, ${DEPTH} * w, w), corner);
}`;
const FRAGMENTS = {
  parameter: '@fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f { return p; }',
  member: '@fragment fn fs(in: Out) -> @location(0) vec4f { return in.position; }',
};

async function draw(fragment) {
  const module = device.createShaderModule({ code: SHARED + fragment }), format = 'rgba32float';
  const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format }] } });
  const texture = device.createTexture({ size: [SIZE, SIZE], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  const out = device.createBuffer({ size: ROW * SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.draw(3);
  pass.end();
  encoder.copyTextureToBuffer({ texture }, { buffer: out, bytesPerRow: ROW }, [SIZE, SIZE]);
  device.queue.submit([encoder.finish()]);
  await out.mapAsync(GPUMapMode.READ);
  return new Float32Array(out.getMappedRange());
}

device.pushErrorScope('validation');
for (const [name, fragment] of Object.entries(FRAGMENTS)) {
  const texels = await draw(fragment);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const right = (x + 0.5) / SIZE / 2, up = (SIZE - y - 0.5) / SIZE / 2; // shares of the second and third vertex
      const perspective = (1 - right - up) / W[0] + right / W[1] + up / W[2];
      const actual = texels.subarray((y * ROW) / 4 + x * 4).subarray(0, 4);
      [x + 0.5, y + 0.5, DEPTH, perspective].forEach((expected, i) => {
        assert.ok(Math.abs(actual[i] - expected) < 1e-3, `${name}: pixel ${x},${y} is ${[...actual]}, not ${expected} in component ${i}`);
      });
    }
  }
}
const error = await device.popErrorScope();
assert.equal(error, null, error?.message);
device.destroy();
console.log(`${NAME}: ok`);
process.exit(0);
