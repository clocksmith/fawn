// Shared by the page and the shared worker: an ordinary WebGPU workload with one
// large read-only "weights" buffer and a small private state buffer per session.
// It makes no Fawn-specific calls.
export const STATE_WORDS = 4096;
export const STEP_WGSL = `
@group(0) @binding(0) var<storage, read> w: array<u32>;
@group(0) @binding(1) var<storage, read_write> st: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= arrayLength(&st)) { return; }
  let k = (st[i] ^ (i * 2654435761u)) % arrayLength(&w);
  st[i] = st[i] * 1664525u + w[k] + 1013904223u;
}`;

export function weightWord(i) {
  let x = (Math.imul(i, 2246822519) + 3266489917) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 2654435761) >>> 0; x ^= x >>> 13;
  return x >>> 0;
}

export async function openDevice() {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('no WebGPU adapter');
  const device = await adapter.requestDevice();
  const info = adapter.info ?? {};
  return { device, adapter: { vendor: info.vendor, architecture: info.architecture, fallback: adapter.isFallbackAdapter === true } };
}

export const wallMs = () => performance.timeOrigin + performance.now();

export const PROBE_WGSL = `
@group(0) @binding(0) var<storage, read> w: array<u32>;
@group(0) @binding(1) var<storage, read_write> out: array<u32>;
@group(0) @binding(2) var<uniform> idx: vec4u;
@compute @workgroup_size(1) fn main() {
  out[0] = w[idx.x];
}`;

// One full-size queue write, the way WebLLM uploads each weight tensor. marks records
// wall-clock times so a harness can place memory samples against each phase.
export async function uploadWeights(device, weightWords, marks = {}, options = {}) {
  const weights = device.createBuffer({ size: weightWords * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  marks.bufferCreated = wallMs();
  const host = new Uint32Array(weightWords);
  for (let i = 0; i < weightWords; i++) host[i] = weightWord(i);
  if (Number.isInteger(options.flipWord) && options.flipWord >= 0 && options.flipWord < weightWords) {
    host[options.flipWord] = (host[options.flipWord] ^ 1) >>> 0;
  }
  marks.hostFilled = wallMs();
  device.queue.writeBuffer(weights, 0, host);
  marks.writeReturned = wallMs();
  await device.queue.onSubmittedWorkDone();
  marks.uploadDone = wallMs();
  return weights;
}

export function openSession(device, weights, weightWords, seed, options = {}) {
  const overrides = new Map();
  if (Number.isInteger(options.flipWord) && options.flipWord >= 0 && options.flipWord < weightWords) {
    overrides.set(options.flipWord, (weightWord(options.flipWord) ^ 1) >>> 0);
  }
  const refWord = (i) => (overrides.has(i) ? overrides.get(i) : weightWord(i));
  const expected = new Uint32Array(STATE_WORDS);
  for (let i = 0; i < STATE_WORDS; i++) expected[i] = (seed ^ Math.imul(i, 40503)) >>> 0;
  const state = device.createBuffer({ size: STATE_WORDS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
  device.queue.writeBuffer(state, 0, expected);
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: STEP_WGSL }), entryPoint: 'main' } });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: weights } }, { binding: 1, resource: { buffer: state } }] });
  const probeOut = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const probeIdx = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const probePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: PROBE_WGSL }), entryPoint: 'main' } });
  // Created before any CoW mutation so readWeightWord verifies pre-existing bind groups follow private copies.
  const probeGroup = device.createBindGroup({
    layout: probePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: weights } },
      { binding: 1, resource: { buffer: probeOut } },
      { binding: 2, resource: { buffer: probeIdx } },
    ],
  });
  let steps = 0;
  return {
    // Runs count steps; after each, reads the state back and compares every word to a CPU reference.
    async step(count) {
      for (let n = 0; n < count; n++) {
        device.pushErrorScope('validation');
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline); pass.setBindGroup(0, group); pass.dispatchWorkgroups(STATE_WORDS / 64); pass.end();
        const readback = device.createBuffer({ size: STATE_WORDS * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
        encoder.copyBufferToBuffer(state, 0, readback, 0, STATE_WORDS * 4);
        device.queue.submit([encoder.finish()]);
        const error = await device.popErrorScope();
        if (error) return { ok: false, steps, reason: `validation: ${error.message}` };
        await readback.mapAsync(GPUMapMode.READ);
        const got = new Uint32Array(readback.getMappedRange().slice(0));
        readback.unmap(); readback.destroy();
        for (let i = 0; i < STATE_WORDS; i++) {
          const k = ((expected[i] ^ Math.imul(i, 2654435761)) >>> 0) % weightWords;
          expected[i] = (Math.imul(expected[i], 1664525) + refWord(k) + 1013904223) >>> 0;
        }
        for (let i = 0; i < STATE_WORDS; i++) if (got[i] !== expected[i]) return { ok: false, steps, reason: `word ${i} differs at step ${steps + 1}` };
        steps++;
      }
      let hash = 2166136261;
      for (let i = 0; i < STATE_WORDS; i++) hash = Math.imul(hash ^ expected[i], 16777619) >>> 0;
      return { ok: true, steps, stateHash: hash.toString(16) };
    },
    async readWeightWord(wordIndex) {
      device.pushErrorScope('validation');
      device.queue.writeBuffer(probeIdx, 0, new Uint32Array([wordIndex >>> 0, 0, 0, 0]));
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(probePipeline); pass.setBindGroup(0, probeGroup); pass.dispatchWorkgroups(1); pass.end();
      const readback = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      encoder.copyBufferToBuffer(probeOut, 0, readback, 0, 16);
      device.queue.submit([encoder.finish()]);
      const error = await device.popErrorScope();
      if (error) return { ok: false, reason: `validation: ${error.message}` };
      await readback.mapAsync(GPUMapMode.READ);
      const value = new Uint32Array(readback.getMappedRange().slice(0, 4))[0] >>> 0;
      readback.unmap(); readback.destroy();
      const exp = refWord(wordIndex) >>> 0;
      return { ok: value === exp, wordIndex, value, expected: exp };
    },
    async mutateWeight(wordIndex, value) {
      const word = value >>> 0;
      device.pushErrorScope('validation');
      device.queue.writeBuffer(weights, wordIndex * 4, new Uint32Array([word]));
      await device.queue.onSubmittedWorkDone();
      const error = await device.popErrorScope();
      if (error) return { ok: false, reason: `validation: ${error.message}` };
      overrides.set(wordIndex, word);
      return { ok: true, wordIndex, value: word };
    },
  };
}
