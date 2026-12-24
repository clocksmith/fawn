// An invocation reads back its own store to a read_write storage texture. Metal needs a fence for that.
import assert from 'node:assert/strict';
import { GPUBufferUsage, GPUMapMode, GPUTextureUsage } from './gpu-constants.js';
import { createGPU } from './provider.js';
import { deviceTest, skipTest } from './tests/frontend-fixture.js';

const SIZE = 8;
const ROUNDS = 4;
const TIER2 = 'texture-formats-tier2';

/** Each texel is stored and loaded ROUNDS times. The sum of the loads is right only when each one saw its store. */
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

async function readsItsStores(device, format, channels) {
  const module = device.createShaderModule({ code: shader(format) });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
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
  const expected = Array.from({ length: SIZE * SIZE }, (_, i) => {
    const y = Math.floor(i / SIZE);
    const all = [ROUNDS / 2, (y % 2) * ROUNDS, ROUNDS, ROUNDS];
    // Missing color channels read as 0 and missing alpha as 1.
    return all.map((value, channel) => (channel < channels ? value : channel === 3 ? ROUNDS : 0));
  });
  assert.deepEqual(Array.from(new Float32Array(read.getMappedRange())), expected.flat());
}

deviceTest('an invocation reads its own store to an r32float texture', device => readsItsStores(device, 'r32float', 1));

deviceTest('an invocation reads its own store to an rgba8unorm texture', async (device, context) => {
  const adapter = await createGPU().requestAdapter();
  if (!adapter.features.has(TIER2)) {
    skipTest(context, `this adapter lacks ${TIER2}`);
    return;
  }
  const capable = await adapter.requestDevice({ requiredFeatures: [TIER2] });
  await readsItsStores(capable, 'rgba8unorm', 4);
  capable.destroy();
});
