// Live JS dispatch-policy swaps, A->B->A replay, and refusal semantics.
import assert from 'node:assert/strict';
import {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
  prepareComputeProgram,
} from '../../src/compute-program.js';

function makeFakeDevice() {
  let nextId = 1;
  const stats = {
    createdBuffers: 0,
    destroyedBuffers: 0,
    writeBufferCalls: 0,
    writeBufferBytes: 0,
    submitCalls: 0,
    passCount: 0,
    dispatchCount: 0,
    shaderOverrides: new Map(),
  };

  function makeBuffer({ label, size, usage }) {
    stats.createdBuffers += 1;
    const data = new Uint8Array(size);
    let destroyed = false;
    return {
      id: nextId++,
      label,
      size,
      usage,
      _data: data,
      get destroyed() { return destroyed; },
      mapAsync: async () => {},
      getMappedRange: () => data.buffer.slice(0),
      unmap: () => {},
      destroy: () => {
        if (!destroyed) {
          destroyed = true;
          stats.destroyedBuffers += 1;
        }
      },
    };
  }

  const device = {
    limits: { maxBufferSize: 1 << 24, maxComputeWorkgroupsPerDimension: 65535 },
    features: new Set(),
    lost: new Promise(() => {}),
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    createBuffer: makeBuffer,
    createShaderModule: ({ label, code }) => ({
      label,
      code,
      getCompilationInfo: async () => ({
        messages: code.includes('SYNTAX_ERROR')
          ? [{ type: 'error', message: 'invalid WGSL syntax' }]
          : [],
      }),
    }),
    createComputePipeline: ({ label, compute }) => ({
      label,
      code: compute.module.code,
      getBindGroupLayout: () => ({ label: `${label}:layout` }),
    }),
    createBindGroup: ({ layout, entries }) => ({ layout, entries }),
    createCommandEncoder: ({ label } = {}) => {
      const ops = [];
      return {
        label,
        clearBuffer: (buffer) => { ops.push({ kind: 'clear', buffer }); },
        copyBufferToBuffer: (src, srcOff, dst, dstOff, size) => {
          ops.push({ kind: 'copy', src, srcOff, dst, dstOff, size });
        },
        beginComputePass: () => {
          const passOps = [];
          ops.push({ kind: 'pass', passOps });
          let currentPipeline = null;
          let currentBindGroup = null;
          return {
            setPipeline: (pipeline) => { currentPipeline = pipeline; },
            setBindGroup: (_idx, bindGroup) => { currentBindGroup = bindGroup; },
            dispatchWorkgroups: (x, y, z) => {
              passOps.push({ pipeline: currentPipeline, bindGroup: currentBindGroup, workgroups: [x, y, z] });
            },
            end: () => {},
          };
        },
        finish: () => ({ label, ops }),
      };
    },
    queue: {
      writeBuffer: (buffer, offset, bytes) => {
        const view = bytes instanceof Uint8Array
          ? bytes
          : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        buffer._data.set(view, offset);
        stats.writeBufferCalls += 1;
        stats.writeBufferBytes += view.byteLength;
      },
      submit: (commandBuffers) => {
        stats.submitCalls += 1;
        for (const cmd of commandBuffers) {
          for (const op of cmd.ops) {
            if (op.kind === 'clear') {
              op.buffer._data.fill(0);
            } else if (op.kind === 'copy') {
              op.dst._data.set(op.src._data.subarray(op.srcOff, op.srcOff + op.size), op.dstOff);
            } else if (op.kind === 'pass') {
              stats.passCount += 1;
              for (const dispatch of op.passOps) {
                stats.dispatchCount += 1;
                const byBinding = new Map(dispatch.bindGroup.entries.map((entry) => [entry.binding, entry.resource.buffer]));
                const weights = new Uint32Array(byBinding.get(0)._data.buffer);
                const state = new Uint32Array(byBinding.get(1)._data.buffer);
                const delta = dispatch.pipeline.code.includes('BAD_OUTPUT') ? 99 : 1;
                for (let i = 0; i < state.length; i += 1) {
                  state[i] = (state[i] + weights[i] + delta) >>> 0;
                }
              }
            }
          }
        }
      },
      onSubmittedWorkDone: async () => {},
    },
  };
  return { device, stats };
}

function makeChainDescriptor({ stepCount = 16, stateFormat = 'u32-weights-v1', shaderTag = 'GOOD' } = {}) {
  return {
    schemaVersion: 3,
    id: 'policy_chain_test',
    buffers: [
      { id: 'weights', size: 64, role: 'input', type: 'storage', lifetime: 'program', stateFormat },
      { id: 'out', size: 64, role: 'output', type: 'storage', lifetime: 'invocation' },
    ],
    shaders: [
      { id: 'step_shader', entryPoint: 'main', code: `// ${shaderTag}\n@compute @workgroup_size(1) fn main() {}` },
    ],
    steps: Array.from({ length: stepCount }, () => ({
      shader: 'step_shader',
      bindings: [
        { binding: 0, buffer: 'weights' },
        { binding: 1, buffer: 'out' },
      ],
      workgroups: [1, 1, 1],
    })),
    output: 'out',
  };
}

// 1. Policy normalization & validation.
assert.equal(normalizeDispatchPolicy(undefined), DEFAULT_DISPATCH_POLICY);
assert.throws(
  () => normalizeDispatchPolicy({ id: 'bad-limit', maxDispatchesPerPass: 0 }),
  (error) => error.code === 'DOE_PROGRAM_INVALID',
);
assert.throws(
  () => normalizeDispatchPolicy({ id: 'bad-field', bogus: 1 }),
  (error) => error.code === 'DOE_PROGRAM_INVALID',
);

const fakeSteps = Array.from({ length: 4 }, (_, i) => ({ index: i }));
const chainDeps = [[], [0], [1], [2]];
assert.throws(
  () => planDispatchBatches(fakeSteps, chainDeps, {
    id: 'bad-order',
    groupSteps: () => [[[1, 0, 2, 3]]],
  }),
  (error) => error.code === 'DOE_PROGRAM_INVALID',
);
assert.throws(
  () => planDispatchBatches(fakeSteps, chainDeps, {
    id: 'missing-step',
    groupSteps: () => [[[0, 1, 2]]],
  }),
  (error) => error.code === 'DOE_PROGRAM_INVALID',
);

// 2. Live session A -> B -> A swap with resident buffers preserved and zero reuploads.
const { device, stats } = makeFakeDevice();
const policyA = { id: 'split-4x4', maxDispatchesPerPass: 4, maxPassesPerSubmit: 1 };
const policyB = { id: 'coalesced-1x16', maxDispatchesPerPass: null, maxPassesPerSubmit: null };

const program = await prepareComputeProgram(device, makeChainDescriptor({ stepCount: 16 }), {
  execution: 'webgpu',
  dispatchPolicy: policyA,
});
assert.equal(program.policy.id, 'split-4x4');
assert.deepEqual(program.policyStats, { policyId: 'split-4x4', submissionCount: 4, passCount: 4 });

const weights = new Uint32Array(16);
for (let i = 0; i < 16; i += 1) weights[i] = i + 3;

const createdAfterInit = stats.createdBuffers;
stats.submitCalls = 0;
stats.passCount = 0;
stats.dispatchCount = 0;

const runA1 = await program.run({ weights });
assert.equal(runA1.receipt.policyId, 'split-4x4');
assert.equal(runA1.receipt.submissionCount, 4);
assert.equal(runA1.receipt.passCount, 4);
assert.equal(stats.submitCalls, 4);
assert.equal(stats.passCount, 4);
assert.equal(stats.dispatchCount, 16);
assert.equal(runA1.receipt.uploadedBytes, 64);

// Warm Policy A run uses resident weights without reupload.
stats.submitCalls = 0;
stats.passCount = 0;
const runA2 = await program.run({});
assert.equal(runA2.receipt.uploadedBytes, 0);
assert.equal(runA2.receipt.outputHash, runA1.receipt.outputHash);
assert.equal(stats.submitCalls, 4);

// Live swap A -> B on the same session with verification and zero buffer creation/reupload.
const swapAB = await program.updatePolicy(policyB, {
  verifyInputs: {},
  expectedOutputHash: runA1.receipt.outputHash,
});
assert.equal(swapAB.previousPolicyId, 'split-4x4');
assert.equal(swapAB.policyId, 'coalesced-1x16');
assert.equal(swapAB.previousSubmissionCount, 4);
assert.equal(swapAB.submissionCount, 1);
assert.equal(swapAB.createdResources, 0);
assert.equal(swapAB.reuploadedBytes, 0);
assert.equal(swapAB.verified, true);
assert.equal(swapAB.verifiedOutputHash, runA1.receipt.outputHash);
assert.equal(stats.createdBuffers, createdAfterInit);
assert.equal(stats.destroyedBuffers, 0);

stats.submitCalls = 0;
stats.passCount = 0;
stats.dispatchCount = 0;
const runB = await program.run({});
assert.equal(runB.receipt.policyId, 'coalesced-1x16');
assert.equal(runB.receipt.submissionCount, 1);
assert.equal(runB.receipt.passCount, 1);
assert.equal(runB.receipt.uploadedBytes, 0);
assert.equal(runB.receipt.outputHash, runA1.receipt.outputHash);
assert.equal(stats.submitCalls, 1);
assert.equal(stats.passCount, 1);
assert.equal(stats.dispatchCount, 16);

// Live replay B -> A.
const swapBA = await program.updatePolicy(policyA);
assert.equal(swapBA.policyId, 'split-4x4');
assert.equal(swapBA.submissionCount, 4);
stats.submitCalls = 0;
const runAReplay = await program.run({});
assert.equal(runAReplay.receipt.policyId, 'split-4x4');
assert.equal(runAReplay.receipt.submissionCount, 4);
assert.equal(runAReplay.receipt.uploadedBytes, 0);
assert.equal(runAReplay.receipt.outputHash, runA1.receipt.outputHash);
assert.equal(stats.submitCalls, 4);

// 3. Refusal: invalid policy keeps Policy A running.
await assert.rejects(
  () => program.updatePolicy({ id: 'broken-policy', maxDispatchesPerPass: -1 }),
  (error) => error.code === 'DOE_PROGRAM_INVALID',
);
assert.equal(program.state, 'ready');
assert.equal(program.policy.id, 'split-4x4');

// 4. Refusal: candidate update that changes output is rejected and keeps A alive without reupload.
await assert.rejects(
  () => program.update(makeChainDescriptor({ stepCount: 16, shaderTag: 'BAD_OUTPUT' }), {
    verifyInputs: {},
    expectedOutputHash: runA1.receipt.outputHash,
  }),
  (error) => error.code === 'DOE_PROGRAM_POLICY_REJECTED',
);
assert.equal(program.state, 'ready');
const afterBadOutput = await program.run({});
assert.equal(afterBadOutput.receipt.outputHash, runA1.receipt.outputHash);
assert.equal(afterBadOutput.receipt.uploadedBytes, 0);

// 5. Refusal: ordinary configuration update changing resident stateFormat without reset approval is rejected.
await assert.rejects(
  async () => program.update(makeChainDescriptor({ stepCount: 16, stateFormat: 'u32-weights-v2' })),
  (error) => error.code === 'DOE_PROGRAM_RESET_REQUIRED',
);
assert.equal(program.state, 'ready');
const afterConfigRefusal = await program.run({});
assert.equal(afterConfigRefusal.receipt.outputHash, runA1.receipt.outputHash);
assert.equal(afterConfigRefusal.receipt.uploadedBytes, 0);

await program.close();

// 6. Coalesced close() and updatePolicy/update racing close() remain safe.
{
  const { device: raceDevice } = makeFakeDevice();
  const raceProgram = await prepareComputeProgram(raceDevice, makeChainDescriptor({ stepCount: 4 }), {
    execution: 'webgpu',
    dispatchPolicy: policyA,
  });
  await raceProgram.run({ weights });
  const c1 = raceProgram.close();
  const c2 = raceProgram.close();
  assert.equal(c1, c2);
  await Promise.all([c1, c2]);
  assert.equal(raceProgram.state, 'closed');
  await assert.rejects(
    () => raceProgram.updatePolicy(policyB),
    (error) => error.code === 'DOE_PROGRAM_INVALIDATED',
  );
}

console.log('ok: live dispatch policy swap, A->B->A replay, and update refusal preserve resident buffers');
