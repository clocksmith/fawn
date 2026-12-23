// What the speed command measures. Every workload is ordinary WebGPU code, runs
// the same on each runtime, and checks the bytes the GPU produced.
//
// prepare(gpu) returns run(): one timed round. It resolves to { callMs, totalMs }:
// the time spent inside WebGPU calls, and the time until the results were ready.
// The check comes after the clock stops.
import assert from 'node:assert/strict';

const KIB = 1024;
const MIB = KIB * KIB;
const WORD = Uint32Array.BYTES_PER_ELEMENT;
const WORKGROUP = 64;
const SMALL_BYTES = 4 * KIB;
const LARGE_BYTES = 16 * MIB;
const MAPPED_BYTES = MIB;
const SMALL_DISPATCHES = 1000;
const PASS_DISPATCHES = 2000;
const SMALL_WRITES = 1000;
const SMALL_READBACKS = 200;
const PIPELINES = 40;
const TARGET_SIDE = 64;
const TARGET_PIXELS = TARGET_SIDE * TARGET_SIDE;
const TARGET_BYTES_PER_ROW = TARGET_SIDE * WORD;
const CHANNEL_MAX = 255;

const incrementShader = step => `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(${WORKGROUP}) fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] = data[id.x] + ${step}u; }`;

// Instance i covers the centre of pixel i and of no other pixel. The WGSL is
// plain on purpose: this measures draws, not the compiler.
const DRAW_SHADER = `struct Varyings { @builtin(position) position: vec4f, @location(0) color: vec4f }
@vertex fn vertexMain(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Varyings {
  let x = (f32(instance % ${TARGET_SIDE}u) + f32(vertex % 2u) * 1.4) / ${TARGET_SIDE / 2}.0 - 1.0;
  let y = 1.0 - (f32(instance / ${TARGET_SIDE}u) + f32(vertex / 2u) * 1.4) / ${TARGET_SIDE / 2}.0;
  var out: Varyings;
  out.position = vec4f(x, y, 0.0, 1.0);
  out.color = vec4f(f32(instance % 256u) / 255.0, f32(instance / 256u) / 255.0, 0.0, 1.0);
  return out;
}
@fragment fn fragmentMain(in: Varyings) -> @location(0) vec4f { return in.color; }`;

/** Time `calls` alone and `calls` until its GPU work is done. */
async function timed(queue, calls) {
  const start = performance.now();
  calls();
  const callMs = performance.now() - start;
  await queue.onSubmittedWorkDone();
  return { callMs, totalMs: performance.now() - start };
}

function computePipeline(device, code) {
  return device.createComputePipeline({
    layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
  });
}

const bindBuffer = (device, pipeline, buffer) => device.createBindGroup({
  layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }],
});

/** A copy of `buffer`'s bytes, read through a buffer of its own. */
async function readBytes(device, buffer, size) {
  const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const bytes = new Uint8Array(staging.getMappedRange()).slice();
  staging.destroy();
  return bytes;
}

async function assertWords(device, buffer, size, expected, what) {
  const words = new Uint32Array((await readBytes(device, buffer, size)).buffer);
  const wrong = words.findIndex((word, index) => word !== expected(index));
  assert.equal(wrong, -1, `${what}: word ${wrong} is ${words[wrong]}, expected ${expected(wrong)}`);
}

const storageBuffer = (device, size) => device.createBuffer({
  size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
});

function smallDispatches({ device }) {
  const pipeline = computePipeline(device, incrementShader(1));
  const data = storageBuffer(device, WORKGROUP * WORD);
  const group = bindBuffer(device, pipeline, data);
  let done = 0;
  return async () => {
    const time = await timed(device.queue, () => {
      for (let index = 0; index < SMALL_DISPATCHES; index += 1) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(1);
        pass.end();
        device.queue.submit([encoder.finish()]);
      }
    });
    done += SMALL_DISPATCHES;
    await assertWords(device, data, WORKGROUP * WORD, () => done, 'dispatch count');
    return time;
  };
}

function manyDispatches({ device }) {
  const pipeline = computePipeline(device, incrementShader(1));
  const buffers = [storageBuffer(device, WORKGROUP * WORD), storageBuffer(device, WORKGROUP * WORD)];
  const groups = buffers.map(buffer => bindBuffer(device, pipeline, buffer));
  let done = 0;
  return async () => {
    const time = await timed(device.queue, () => {
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      for (let index = 0; index < PASS_DISPATCHES; index += 1) {
        pass.setBindGroup(0, groups[index % groups.length]);
        pass.dispatchWorkgroups(1);
      }
      pass.end();
      device.queue.submit([encoder.finish()]);
    });
    done += PASS_DISPATCHES / groups.length;
    for (const buffer of buffers) await assertWords(device, buffer, WORKGROUP * WORD, () => done, 'dispatch count');
    return time;
  };
}

function smallUploads({ device }) {
  const size = SMALL_WRITES * SMALL_BYTES;
  const data = storageBuffer(device, size);
  const page = new Uint32Array(SMALL_BYTES / WORD);
  let round = 0;
  return async () => {
    round += 1;
    const time = await timed(device.queue, () => {
      for (let index = 0; index < SMALL_WRITES; index += 1) {
        page.fill(round * SMALL_WRITES + index);
        device.queue.writeBuffer(data, index * SMALL_BYTES, page);
      }
    });
    await assertWords(device, data, size, word => round * SMALL_WRITES + Math.floor(word / page.length), 'uploaded page');
    return time;
  };
}

function largeUpload({ device }) {
  const data = storageBuffer(device, LARGE_BYTES);
  const words = new Uint32Array(LARGE_BYTES / WORD);
  let round = 0;
  return async () => {
    round += 1;
    for (let index = 0; index < words.length; index += 1) words[index] = index ^ round;
    const time = await timed(device.queue, () => device.queue.writeBuffer(data, 0, words));
    await assertWords(device, data, LARGE_BYTES, index => (index ^ round) >>> 0, 'uploaded word');
    return time;
  };
}

function mappedWrite({ device }) {
  const data = storageBuffer(device, MAPPED_BYTES);
  const staging = device.createBuffer({ size: MAPPED_BYTES, usage: GPUBufferUsage.MAP_WRITE | GPUBufferUsage.COPY_SRC });
  const words = new Uint32Array(MAPPED_BYTES / WORD);
  let round = 0;
  return async () => {
    round += 1;
    for (let index = 0; index < words.length; index += 1) words[index] = index ^ round;
    const start = performance.now();
    await staging.mapAsync(GPUMapMode.WRITE);
    const { callMs } = await timed(device.queue, () => {
      new Uint32Array(staging.getMappedRange()).set(words);
      staging.unmap();
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(staging, 0, data, 0, MAPPED_BYTES);
      device.queue.submit([encoder.finish()]);
    });
    const time = { callMs, totalMs: performance.now() - start };
    await assertWords(device, data, MAPPED_BYTES, index => (index ^ round) >>> 0, 'mapped word');
    return time;
  };
}

/** One readback: copy, map, take the bytes out, unmap. */
async function readBack(device, source, staging, size, target) {
  const start = performance.now();
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  const mapping = staging.mapAsync(GPUMapMode.READ);
  const requested = performance.now();
  await mapping;
  const mapped = performance.now();
  target.set(new Uint32Array(staging.getMappedRange()));
  staging.unmap();
  const end = performance.now();
  return { callMs: requested - start + (end - mapped), totalMs: end - start };
}

function readbacks({ device }, size, count) {
  const data = storageBuffer(device, size);
  const staging = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const words = new Uint32Array(size / WORD);
  const target = new Uint32Array(words.length);
  let round = 0;
  return async () => {
    const sum = { callMs: 0, totalMs: 0 };
    for (let index = 0; index < count; index += 1) {
      round += 1;
      words.forEach((_, word) => { words[word] = word ^ round; });
      device.queue.writeBuffer(data, 0, words);
      await device.queue.onSubmittedWorkDone();
      const { callMs, totalMs } = await readBack(device, data, staging, size, target);
      sum.callMs += callMs;
      sum.totalMs += totalMs;
      assert.deepEqual(target, words, `readback ${round}`);
    }
    return sum;
  };
}

function pipelines({ device, salt }) {
  const data = storageBuffer(device, WORKGROUP * WORD);
  let next = salt;
  let total = 0;
  return async () => {
    const steps = Array.from({ length: PIPELINES }, (_, index) => next + index);
    next += PIPELINES;
    const start = performance.now();
    const created = steps.map(step => computePipeline(device, incrementShader(step)));
    const callMs = performance.now() - start;
    // A runtime may compile later than the call, so each pipeline's first use counts.
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    for (const pipeline of created) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindBuffer(device, pipeline, data));
      pass.dispatchWorkgroups(1);
    }
    pass.end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
    const totalMs = performance.now() - start;
    total += steps.reduce((sum, step) => sum + step, 0);
    await assertWords(device, data, WORKGROUP * WORD, () => total % 2 ** 32, 'sum of all shaders');
    return { callMs, totalMs };
  };
}

function manyDraws({ device }) {
  const module = device.createShaderModule({ code: DRAW_SHADER });
  const format = 'rgba8unorm';
  const pipeline = device.createRenderPipeline({
    layout: 'auto', vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', targets: [{ format }] },
  });
  const texture = device.createTexture({
    size: [TARGET_SIDE, TARGET_SIDE], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const view = texture.createView();
  const pixels = device.createBuffer({
    size: TARGET_BYTES_PER_ROW * TARGET_SIDE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC,
  });
  return async () => {
    const time = await timed(device.queue, () => {
      const encoder = device.createCommandEncoder();
      const target = { view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 1, 1] };
      const pass = encoder.beginRenderPass({ colorAttachments: [target] });
      pass.setPipeline(pipeline);
      for (let pixel = 0; pixel < TARGET_PIXELS; pixel += 1) pass.draw(3, 1, 0, pixel);
      pass.end();
      device.queue.submit([encoder.finish()]);
    });
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer: pixels, bytesPerRow: TARGET_BYTES_PER_ROW }, [TARGET_SIDE, TARGET_SIDE]);
    device.queue.submit([encoder.finish()]);
    // Little-endian RGBA: red and green carry the instance number, alpha is full.
    await assertWords(device, pixels, TARGET_BYTES_PER_ROW * TARGET_SIDE,
      pixel => ((CHANNEL_MAX << 24) | pixel) >>> 0, 'drawn pixel');
    return time;
  };
}

/** `operations` divides a round's time; `unit` names one of them. */
const WORKLOADS = Object.freeze([
  { name: 'small dispatches', unit: 'submit of one dispatch', operations: SMALL_DISPATCHES, prepare: smallDispatches },
  { name: 'many dispatches', unit: 'dispatch in one pass', operations: PASS_DISPATCHES, prepare: manyDispatches },
  { name: 'small uploads', unit: 'writeBuffer of 4 KiB', operations: SMALL_WRITES, prepare: smallUploads },
  { name: 'large upload', unit: 'writeBuffer of 16 MiB', operations: 1, prepare: largeUpload },
  { name: 'mapped write', unit: 'map, fill and copy 1 MiB', operations: 1, prepare: mappedWrite },
  {
    name: 'small readback', unit: 'copy, map and read 4 KiB', operations: SMALL_READBACKS,
    prepare: gpu => readbacks(gpu, SMALL_BYTES, SMALL_READBACKS),
  },
  { name: 'large readback', unit: 'copy, map and read 16 MiB', operations: 1, prepare: gpu => readbacks(gpu, LARGE_BYTES, 1) },
  { name: 'pipelines', unit: 'new shader and pipeline', operations: PIPELINES, prepare: pipelines },
  { name: 'many draws', unit: 'draw in one pass', operations: TARGET_PIXELS, prepare: manyDraws },
]);

export { WORKLOADS };
