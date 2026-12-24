// An invocation's loads and stores of one texel in a read_write storage texture stay in order. Metal needs a fence
// before and after each store for that. A small texture seldom shows a missing one.
import assert from 'node:assert/strict';
import { GPUBufferUsage, GPUMapMode, GPUTextureUsage } from './gpu-constants.js';
import { deviceTest, skipReasonOf } from './tests/frontend-fixture.js';

const SIZE = 256;
const RUNS = 8;
const ROUNDS = 4;
const TIER2 = 'texture-formats-tier2';

/** Each texel is stored and loaded ROUNDS times. The sum of the loads is right only when each one saw just its store. */
const shader = format => `
@group(0) @binding(0) var image: texture_storage_2d<${format}, read_write>;
@group(0) @binding(1) var<storage, read_write> sums: array<vec4f>;
@compute @workgroup_size(4, 4) fn main(@builtin(global_invocation_id) id: vec3u) {
  var sum = vec4f();
  for (var round = 1u; round <= ${ROUNDS}; round++) {
    textureStore(image, id.xy, vec4f(f32((id.x + round) % 2), f32(id.y % 2), 1, 1));
    sum += textureLoad(image, id.xy);
  }
  sums[id.x + id.y * ${SIZE}] = sum;
}`;

async function loadsInOrder(device, format, channels) {
  const module = device.createShaderModule({ code: shader(format) });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  for (let run = 0; run < RUNS; run++) await runOnce(device, pipeline, format, channels);
}

async function runOnce(device, pipeline, format, channels) {
  const texture = device.createTexture({ size: [SIZE, SIZE], format, usage: GPUTextureUsage.STORAGE_BINDING });
  const bytes = SIZE * SIZE * 16;
  const sums = device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: texture.createView() }, { binding: 1, resource: { buffer: sums } }],
  }));
  pass.dispatchWorkgroups(SIZE / 4, SIZE / 4);
  pass.end();
  encoder.copyBufferToBuffer(sums, 0, read, 0, bytes);
  device.queue.submit([encoder.finish()]);
  await read.mapAsync(GPUMapMode.READ);
  const loaded = new Float32Array(read.getMappedRange());
  let wrong = 0;
  for (let i = 0; i < loaded.length; i++) {
    const channel = i % 4, y = Math.floor(i / 4 / SIZE);
    // Missing color channels read as 0 and missing alpha as 1.
    const stored = channel < channels ? [ROUNDS / 2, (y % 2) * ROUNDS, ROUNDS, ROUNDS][channel] : channel === 3 ? ROUNDS : 0;
    if (loaded[i] !== stored) wrong++;
  }
  assert.equal(wrong, 0, 'sums of loads that missed a store or saw a later one');
}

deviceTest('an invocation loads and stores an r32float texel in order', device => loadsInOrder(device, 'r32float', 1));

const noTier2 = await skipReasonOf(({ features }) => !features.has(TIER2) && `this adapter lacks ${TIER2}`);
deviceTest('an invocation loads and stores an rgba8unorm texel in order', device => loadsInOrder(device, 'rgba8unorm', 4),
  { requiredFeatures: [TIER2] }, { unless: noTier2 });
