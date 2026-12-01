// Check ordering, resource hazards, and invocation clearing in the portable plan.
import assert from 'node:assert/strict';
import { planComputeProgram } from '../../src/compute-program.js';

const descriptor = {
  schemaVersion: 3,
  id: 'pipeline',
  buffers: [
    { id: 'input', type: 'uniform', role: 'input', size: 16 },
    { id: 'source', type: 'storage', role: 'input', size: 16 },
    { id: 'scratch', type: 'storage', role: 'scratch', size: 16 },
    { id: 'output', type: 'storage', role: 'output', size: 16, lifetime: 'program',
      stateFormat: 'u32x4' },
  ],
  shaders: [{ id: 'step', code: '@compute @workgroup_size(1) fn main() {}', entryPoint: 'main' }],
  steps: [
    { shader: 'step', workgroups: [2, 1, 1], bindings: [
      { binding: 0, buffer: 'input' }, { binding: 1, buffer: 'source' },
      { binding: 2, buffer: 'scratch' },
    ] },
    { shader: 'step', workgroups: [3, 1, 1], bindings: [
      { binding: 0, buffer: 'input' }, { binding: 1, buffer: 'output' },
    ] },
    { shader: 'step', workgroups: [1, 1, 1], bindings: [
      { binding: 0, buffer: 'scratch' }, { binding: 1, buffer: 'output' },
      { binding: 2, buffer: 'source' }, { binding: 3, buffer: 'source' },
    ] },
    { shader: 'step', workgroups: [4, 1, 1], bindings: [
      { binding: 0, buffer: 'scratch' },
    ] },
  ],
  output: 'output',
};
const plan = planComputeProgram(descriptor);
assert.deepEqual(plan.steps.map((step) => step.workgroups[0]), [2, 3, 1, 4]);
assert.deepEqual(plan.steps.map((step) => step.dependencies), [[], [], [0, 1], [2]]);
assert.deepEqual(plan.clearedBuffers.map((buffer) => buffer.id), ['scratch']);
assert.equal(plan.steps[0].bindings[1].buffer.id, 'source');
assert.deepEqual(plan, planComputeProgram(JSON.parse(JSON.stringify(descriptor))));
assert.throws(() => { plan.steps[2].dependencies.push(9); }, TypeError);
assert.throws(() => { plan.steps[0].bindings[1].buffer.size = 4; }, TypeError);
const invalid = structuredClone(descriptor);
invalid.steps[0].bindings[1].buffer = 'foreign';
assert.throws(() => planComputeProgram(invalid), { code: 'DOE_PROGRAM_INVALID' });
console.log('ok: ordered buffer plans retain conservative dependencies and immutable declarations');
