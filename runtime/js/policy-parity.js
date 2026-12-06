// Exercise the existing managed-compute policy on a single independent JS device.
import assert from 'node:assert/strict';
import { prepareComputeProgram } from '../../packages/doe-gpu/src/compute-program.js';
import { requestRawDevice } from './provider.js';

const adapterType = process.argv[2];
assert.ok(['software', 'hardware'].includes(adapterType), 'select software or hardware explicitly');
const device = await requestRawDevice({ backend: 'vulkan', adapterType });
const weights = Uint32Array.from({ length: 16 }, (_, i) => i + 3);
const stepCount = 8;
const oracle = Uint32Array.from(weights, (x) => (x + 1) * stepCount);
const descriptor = {
  schemaVersion: 3,
  id: 'parallel_js_policy',
  buffers: [
    { id: 'weights', size: weights.byteLength, role: 'input', type: 'storage', lifetime: 'program', stateFormat: 'u32' },
    { id: 'out', size: oracle.byteLength, role: 'output', type: 'storage', lifetime: 'invocation' },
  ],
  shaders: [{ id: 'accumulate', entryPoint: 'main', code: `
@group(0) @binding(0) var<storage, read> weights: array<u32>;
@group(0) @binding(1) var<storage, read_write> state: array<u32>;
@compute @workgroup_size(16) fn main(@builtin(global_invocation_id) id: vec3u) {
  state[id.x] = state[id.x] + weights[id.x] + 1u;
}` }],
  steps: Array.from({ length: stepCount }, () => ({
    shader: 'accumulate', bindings: [{ binding: 0, buffer: 'weights' }, { binding: 1, buffer: 'out' }],
    workgroups: [1, 1, 1],
  })),
  output: 'out',
};

let allocations = 0;
let writes = 0;
let submits = 0;
for (const [owner, method, observe] of [
  [device, 'createBuffer', () => allocations++],
  [device.queue, 'writeBuffer', () => writes++],
  [device.queue, 'submit', () => submits++],
]) {
  const original = owner[method].bind(owner);
  owner[method] = (...args) => { observe(); return original(...args); };
}

let program;
try {
  const split = { id: 'split', maxDispatchesPerPass: 2, maxPassesPerSubmit: 1 };
  const grouped = { id: 'grouped' };
  program = await prepareComputeProgram(device, descriptor, {
    execution: 'webgpu', dispatchPolicy: split, readback: 'output', gpuTiming: 'off',
  });
  const observed = [];
  async function check(inputs, expectedSubmits) {
    const before = submits;
    const nativeBefore = device.doeDiagnostics().nativeSubmissions;
    const { output, receipt } = await program.run(inputs);
    assert.deepEqual(new Uint32Array(output.buffer, output.byteOffset, weights.length), oracle);
    assert.equal(submits - before, expectedSubmits);
    const native = device.doeDiagnostics().nativeSubmissions - nativeBefore;
    assert.equal(native, expectedSubmits);
    observed.push({ policy: receipt.policyId, submits: submits - before, nativeSubmissions: native, uploaded: receipt.uploadedBytes });
    return receipt.outputHash;
  }
  const hash = await check({ weights }, 4);
  const resident = { allocations, writes };
  await program.updatePolicy(grouped, { verifyInputs: {}, expectedOutputHash: hash });
  await check({}, 1);
  await assert.rejects(program.updatePolicy({ id: 'bad', maxDispatchesPerPass: -1 }));
  await check({}, 1);
  await program.updatePolicy(split);
  await check({}, 4);
  assert.deepEqual({ allocations, writes }, resident);
  console.log(JSON.stringify({ adapter: device.adapterInfo, observed, allocations, writes, outputHash: hash }));
} finally {
  try { await program?.close(); } finally { device.destroy(); }
}
