import assert from 'node:assert/strict';
import { createFawnCommandBackend } from '../../src/vendor/webgpu/fawn-native.js';
import {
  COMMAND_BATCH_VERSION, COMMAND_BATCH_VERSION_EXTENDED, encodeCommandBatch,
} from '../../src/vendor/webgpu/shared/command-batch-wire.js';
import { createCommandRecording } from '../../src/vendor/webgpu/shared/command-recording.js';

class Resource {}

const buffer = new Resource();
const resultBuffer = new Resource();
const sourceTexture = new Resource();
const targetTexture = new Resource();
const querySet = new Resource();
const pipeline = new Resource();
const bindGroup = new Resource();
const resources = new Map([
  [pipeline, { type: 'GPUComputePipeline', id: 5 }],
  [bindGroup, { type: 'GPUBindGroup', id: 7 }],
  [buffer, { type: 'GPUBuffer', id: 9 }],
  [resultBuffer, { type: 'GPUBuffer', id: 11 }],
  [sourceTexture, { type: 'GPUTexture', id: 13 }],
  [targetTexture, { type: 'GPUTexture', id: 15 }],
  [querySet, { type: 'GPUQuerySet', id: 17 }],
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

const extended = { version: COMMAND_BATCH_VERSION_EXTENDED };
const timedPass = { ...begin, args: [{ timestampWrites: {
  querySet, endOfPassWriteIndex: 1,
} }] };
const upload = { target: 0, method: 'copyBufferToTexture', args: [
  { buffer, offset: 4294967300, bytesPerRow: 256 }, { texture: sourceTexture, origin: [1] }, [2, 3],
] };
const copyImage = { target: 0, method: 'copyTextureToTexture', args: [
  { texture: sourceTexture, mipLevel: 3, aspect: 'depth-only' },
  { texture: targetTexture, origin: { z: 2 }, aspect: 'depth-only' },
  { width: 4, height: 5, depthOrArrayLayers: 1 },
] };
const download = { target: 0, method: 'copyTextureToBuffer', args: [
  { texture: targetTexture }, { buffer: resultBuffer, rowsPerImage: 2 }, [3],
] };
const resolveQueries = { target: 0, method: 'resolveQuerySet', args: [
  querySet, 1, 2, resultBuffer, 4294967552,
] };
const extendedRecording = withCommands([timedPass, end, upload, copyImage, download, resolveQueries]);
const extendedPacket = encodeCommandBatch(extendedRecording, resourceId, extended);
const extendedView = new DataView(extendedPacket.buffer);
assert.deepEqual(Array.from({ length: extendedPacket.length / 4 }, (_, index) =>
  extendedView.getUint32(index * 4, true)), [
  0x4243_5746, 2, extendedPacket.length, 6, 0, 0,
  1, 4, 0, 17, 0xffff_ffff, 1,
  2, 0,
  9, 14, 9, 4, 1, 256, 0xffff_ffff, 13, 0, 1, 0, 0, 1, 2, 3, 1,
  11, 15, 13, 3, 0, 0, 0, 3, 15, 0, 0, 0, 2, 3, 4, 5, 1,
  10, 14, 15, 0, 0, 0, 0, 1, 11, 0, 0, 0xffff_ffff, 2, 3, 1, 1,
  12, 6, 17, 1, 2, 11, 256, 1,
]);
for (const item of [upload, copyImage, download, resolveQueries]) {
  assert.throws(() => pack([item]), unsupported);
  assert.throws(() => encodeCommandBatch(withCommands([
    begin, { ...item, target: 1 }, end,
  ]), resourceId, extended), /match the open encoder or pass/);
}
assert.throws(() => encodeCommandBatch(withCommands([
  { ...timedPass, args: [{ timestampWrites: { querySet } }] }, end,
]), resourceId, extended), /at least one timestamp index/);
assert.throws(() => encodeCommandBatch(withCommands([
  { ...download, args: [{ texture: sourceTexture, aspect: 'constructor' }, download.args[1], [3]] },
]), resourceId, extended), /texture aspect/);
assert.throws(() => encodeCommandBatch(withCommands([
  { ...download, args: [{ texture: buffer }, download.args[1], [3]] },
]), resourceId, extended), /value must be an integer/);
assert.throws(() => encodeCommandBatch(withCommands([]), resourceId, { version: 3 }), unsupported);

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
assert.throws(() => createFawnCommandBackend(device, { commandBatchVersion: 3 }), unsupported);
assert.throws(() => createFawnCommandBackend({ queue: {
  fawnCommandBatchVersion: 0, fawnSubmitCommandBatch() {},
} }), unsupported);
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
const nativeV2 = createFawnCommandBackend(device, {
  commandBatchVersion: COMMAND_BATCH_VERSION_EXTENDED,
  resourceId(owner, resource, kind) {
    assert.equal(owner, device);
    return resourceId(resource, kind);
  },
  async submitCommandBatch(owner, bytes) {
    assert.equal(owner, device);
    assert.deepEqual(bytes, extendedPacket);
    return 'v2 command submitted';
  },
});
assert.deepEqual(nativeV2.encode(extendedRecording), extendedPacket);
assert.equal(await nativeV2.submit(extendedRecording), 'v2 command submitted');
const compiledV2 = createFawnCommandBackend({
  queue: { ...browserDevice.queue, fawnCommandBatchVersion: COMMAND_BATCH_VERSION_EXTENDED },
});
await compiledV2.submit(extendedRecording);
assert.deepEqual(submittedBatches[2].resources,
  [querySet, buffer, sourceTexture, targetTexture, resultBuffer]);
assert.equal(new DataView(submittedBatches[2].bytes).getUint32(4, true),
  COMMAND_BATCH_VERSION_EXTENDED);
console.log('command-batch-wire.test: ok');
