import assert from 'node:assert/strict';
import { createFawnCommandBackend } from '../../src/vendor/webgpu/fawn-native.js';
import {
  COMMAND_BATCH_VERSION, encodeCommandBatch,
} from '../../src/vendor/webgpu/shared/command-batch-wire.js';
import { createCommandRecording } from '../../src/vendor/webgpu/shared/command-recording.js';

class Resource {}

const buffer = new Resource();
const resultBuffer = new Resource();
const pipeline = new Resource();
const bindGroup = new Resource();
const resources = new Map([
  [pipeline, { type: 'GPUComputePipeline', id: 5 }],
  [bindGroup, { type: 'GPUBindGroup', id: 7 }],
  [buffer, { type: 'GPUBuffer', id: 9 }],
  [resultBuffer, { type: 'GPUBuffer', id: 11 }],
]);
const resourceId = (resource, kind) => {
  const entry = resources.get(resource);
  return entry?.type === kind ? entry.id : undefined;
};
const recorder = createCommandRecording('command', { label: 'root' });
const pass = recorder.append(0, 'beginComputePass', [{ label: 'é' }], 'compute');
recorder.append(pass, 'setPipeline', [pipeline]);
const offsets = new Uint32Array([256, 512]);
recorder.append(pass, 'setBindGroup', [0, bindGroup, offsets]);
offsets.fill(0);
recorder.append(pass, 'dispatchWorkgroups', [3]);
recorder.append(pass, 'dispatchWorkgroupsIndirect', [buffer, 0x1_0000_0004]);
recorder.append(pass, 'end', []);
recorder.append(0, 'copyBufferToBuffer', [buffer, 0x1_0000_0004, resultBuffer, 0]);
recorder.append(0, 'copyBufferToBuffer', [buffer, 0, resultBuffer, 8, 0]);
recorder.append(0, 'clearBuffer', [resultBuffer, 0, 16]);
const recording = recorder.seal({ label: 'done' });
const packet = encodeCommandBatch(recording, resourceId);
const view = new DataView(packet.buffer);
const actual = Array.from({ length: packet.length / 4 }, (_, index) =>
  view.getUint32(index * 4, true));
assert.deepEqual(actual, [
  0x4243_5746, 1, packet.length, 9,
  4, 0x746f_6f72, 4, 0x656e_6f64,
  1, 2, 2, 0xa9c3,
  3, 1, 5,
  4, 5, 0, 7, 2, 256, 512,
  5, 3, 3, 1, 1,
  6, 3, 9, 4, 1,
  2, 0,
  7, 9, 9, 4, 1, 11, 0, 0, 0, 0, 0,
  7, 9, 9, 0, 0, 11, 8, 0, 1, 0, 0,
  8, 6, 11, 0, 0, 1, 16, 0,
]);

const withCommands = commands => ({ kind: 'command', commands });
const pack = commands => encodeCommandBatch(withCommands(commands), resourceId);
const unsupported = { code: 'DOE_UNSUPPORTED' };
const begin = { target: 0, method: 'beginComputePass', args: [], result: 1 };
const end = { target: 1, method: 'end', args: [] };

assert.throws(() => pack([{ target: 0, method: 'beginRenderPass', args: [], result: 1 }]),
  unsupported);
assert.throws(() => pack([{ ...begin, args: [{ timestampWrites: {} }] }, end]), unsupported);
assert.throws(() => pack([begin]), /open pass/);
assert.throws(() => pack([begin, end, begin, end]), /already used/);
assert.throws(() => pack([begin, { ...end, target: 2 }]), /match the open encoder or pass/);
assert.throws(() => pack([begin, { target: 1, method: 'setPipeline', args: [buffer] }, end]),
  /value must be an integer/);
assert.throws(() => pack([begin, { target: 1, method: 'setPipeline', args: [5] }, end]),
  /device-owned GPUComputePipeline/);
assert.throws(() => pack([begin, {
  target: 1, method: 'setBindGroup', args: [0, bindGroup, Array(65).fill(0)],
}, end]), /dynamic offsets/);
assert.throws(() => pack(Array(4097).fill(begin)), /at most 4096/);
assert.throws(() => pack(Array.from({ length: 1100 }, (_, index) => [
  { ...begin, result: index + 1, args: [{ label: 'a'.repeat(1024) }] },
  { ...end, target: index + 1 },
]).flat()), unsupported);

const device = {};
const completion = Promise.reject(new Error('native submission failed'));
let submissions = 0;
const backend = createFawnCommandBackend(device, {
  commandBatchVersion: COMMAND_BATCH_VERSION,
  resourceId(owner, resource, kind) {
    assert.equal(owner, device);
    return resourceId(resource, kind);
  },
  submitCommandBatch(owner, bytes) {
    assert.equal(owner, device);
    assert.deepEqual(bytes, packet);
    submissions += 1;
    return completion;
  },
});
assert.throws(() => createFawnCommandBackend(device), unsupported);
assert.throws(() => createFawnCommandBackend(device, { commandBatchVersion: 2 }), unsupported);
assert.deepEqual(backend.encode(recording), packet);
assert.throws(() => backend.submit(withCommands([begin])), /open pass/);
assert.equal(submissions, 0);
const submitted = backend.submit(recording);
assert.equal(submissions, 1);
assert.equal(submitted, completion);
await assert.rejects(submitted, /native submission failed/);
assert.equal(submissions, 1);
// The opt-in queue binding gets a fresh first-use resource list per packet.
const submittedBatches = [];
const browserDevice = { queue: { fawnSubmitCommandBatch(bytes, resources) {
  submittedBatches.push({ bytes, resources });
  return Promise.resolve();
} } };
const compiled = createFawnCommandBackend(browserDevice);
await compiled.submit(recording);
await compiled.submit(withCommands([
  { target: 0, method: 'clearBuffer', args: [resultBuffer] },
]));
assert.deepEqual(submittedBatches[0].resources, [pipeline, bindGroup, buffer, resultBuffer]);
assert.deepEqual(submittedBatches[1].resources, [resultBuffer]);
assert.equal(new DataView(submittedBatches[0].bytes).getUint32(0, true), 0x4243_5746);
assert.deepEqual(compiled.encode(recording), new Uint8Array(submittedBatches[0].bytes));
assert.throws(() => compiled.submit(withCommands([begin])), /open pass/);
assert.equal(submittedBatches.length, 2);
console.log('command-batch-wire.test: ok');
