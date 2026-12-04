// Run JS-emitted render records through the native Doe receiver and read back pixels.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_BATCH_VERSION_EXTENDED, encodeCommandBatch,
} from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-batch-wire.js';
import { createCommandRecording } from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-recording.js';
import { fuzzCommandBatch } from './command-batch-fuzz.mjs';

const [, , selectedLibrary] = process.argv;
assert(selectedLibrary, 'Pass the absolute path to the native Doe runtime library.');
const library = realpathSync(selectedLibrary);
const test = dirname(fileURLToPath(import.meta.url));
const root = realpathSync(join(test, '../../..'));
const bridge = join(test, '../bridge');

class Resource {
  constructor(id, kind) {
    this.id = id;
    this.kind = kind;
  }
}

const view = new Resource(1, 'GPUTextureView');
const pipeline = new Resource(2, 'GPURenderPipeline');
const group = new Resource(3, 'GPUBindGroup');
const texture = new Resource(4, 'GPUTexture');
const readback = new Resource(5, 'GPUBuffer');
const depth = new Resource(6, 'GPUTextureView');
const vertex = new Resource(7, 'GPUBuffer');
const index = new Resource(8, 'GPUBuffer');
const indirect = new Resource(9, 'GPUBuffer');
const indexedIndirect = new Resource(10, 'GPUBuffer');
const bundle = new Resource(11, 'GPURenderBundle');
const occlusion = new Resource(12, 'GPUQuerySet');
const timestamps = new Resource(13, 'GPUQuerySet');
const queryResult = new Resource(14, 'GPUBuffer');
const queryReadback = new Resource(15, 'GPUBuffer');

function record(colorAttachment, descriptor = {}) {
  const recording = createCommandRecording('command', { label: 'render packet' });
  const pass = recording.append(0, 'beginRenderPass', [{
    label: 'départ',
    colorAttachments: [colorAttachment],
    ...descriptor,
  }], 'render');
  recording.append(pass, 'setPipeline', [pipeline]);
  recording.append(pass, 'setBindGroup', [0, group]);
  recording.append(pass, 'setScissorRect', [1, 1, 2, 2]);
  recording.append(pass, 'draw', [3]);
  recording.append(pass, 'end', []);
  const load = recording.append(0, 'beginRenderPass', [{
    colorAttachments: [{ view, loadOp: 'load', storeOp: 'store' }],
  }], 'render');
  recording.append(load, 'end', []);
  recording.append(0, 'copyTextureToBuffer', [
    { texture }, { buffer: readback, bytesPerRow: 256, rowsPerImage: 4 }, [4, 4, 1],
  ]);
  return recording.seal({ label: 'pixel control' });
}
const color = { view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 1, 1] };
const resourceId = (value, kind) => {
  assert.equal(value.kind, kind);
  return value.id;
};
const options = { version: COMMAND_BATCH_VERSION_EXTENDED };
assert.throws(() => encodeCommandBatch(record(color), resourceId),
  /command family is unavailable/);
assert.throws(() => encodeCommandBatch(record(color, { maxDrawCount: 100 }), resourceId, options),
  /supported in this descriptor/);
assert.throws(() => encodeCommandBatch(record({ ...color, clearValue: [0, 0, Infinity, 1] }),
  resourceId, options), /four finite color components/);
const packet = encodeCommandBatch(record(color), resourceId, options);
const depthStencilAttachment = {
  view: depth, depthLoadOp: 'clear', depthStoreOp: 'store', depthClearValue: 0.5,
  stencilLoadOp: 'clear', stencilStoreOp: 'store', stencilClearValue: 7,
};

function extendedRecord(mutate = () => {}) {
  const recorder = createCommandRecording('command', { label: 'indexed and indirect draws' });
  const pass = recorder.append(0, 'beginRenderPass', [{
    colorAttachments: [color], depthStencilAttachment,
  }], 'render');
  const append = (name, ...args) => recorder.append(pass, name, args);
  append('setPipeline', pipeline);
  append('setBindGroup', 0, group);
  append('setVertexBuffer', 0, vertex, 8, 24);
  append('setIndexBuffer', index, 'uint16', 4);
  append('setBlendConstant', { r: 1, g: 1, b: 1, a: 1 });
  append('setStencilReference', 7);
  append('setViewport', 0, 0, 2, 4, 0, 1);
  append('setScissorRect', 0, 0, 4, 1);
  append('drawIndexed', 3, 1, 0, -1, 0);
  append('setViewport', 2, 0, 2, 4, 0, 1);
  append('setScissorRect', 0, 1, 4, 1);
  append('drawIndirect', indirect, 4);
  append('setViewport', 0, 0, 4, 4, 0, 1);
  append('setScissorRect', 0, 2, 4, 1);
  append('drawIndexedIndirect', indexedIndirect, 4);
  append('setScissorRect', 0, 3, 4, 1);
  append('setViewport', 0, 0, 2, 4, 0, 1);
  append('setStencilReference', 9);
  append('drawIndexed', 3, 1, 0, -1, 0);
  append('setViewport', 2, 0, 2, 4, 0.75, 1);
  append('setStencilReference', 7);
  append('drawIndexed', 3, 1, 0, -1, 0);
  mutate(append);
  append('end');
  recorder.append(0, 'copyTextureToBuffer', [
    { texture }, { buffer: readback, bytesPerRow: 256, rowsPerImage: 4 }, [4, 4, 1],
  ]);
  return recorder.seal();
}

assert.throws(() => encodeCommandBatch(extendedRecord(append =>
  append('drawIndexed', 3, 1, 0, 0x8000_0000)), resourceId, options), /signed 32-bit/);
assert.throws(() => encodeCommandBatch(extendedRecord(append =>
  append('setViewport', 0, 0, 4, 4, 0, Number.MAX_VALUE)), resourceId, options), /finite float32/);
assert.throws(() => encodeCommandBatch(extendedRecord(append =>
  append('setIndexBuffer', index, 'uint8')), resourceId, options), /uint16 or uint32/);
const extended = encodeCommandBatch(extendedRecord(), resourceId, options);
function queryRecording({ leaveOpen = false, bundles = [bundle], timestamp = undefined } = {}) {
  const recorder = createCommandRecording('command', { label: 'bundles and render queries' });
  recorder.append(0, 'writeTimestamp', [timestamps, 0]);
  recorder.append(0, 'pushDebugGroup', ['root ✦']);
  recorder.append(0, 'insertDebugMarker', ['root marker']);
  const compute = recorder.append(0, 'beginComputePass', [{}], 'compute');
  recorder.append(compute, 'pushDebugGroup', ['compute ✦']);
  recorder.append(compute, 'insertDebugMarker', ['compute marker']);
  recorder.append(compute, 'popDebugGroup', []);
  recorder.append(compute, 'end', []);
  const pass = recorder.append(0, 'beginRenderPass', [{
    colorAttachments: [color], occlusionQuerySet: occlusion,
    timestampWrites: timestamp ?? {
      querySet: timestamps, beginningOfPassWriteIndex: 1, endOfPassWriteIndex: 2,
    },
  }], 'render');
  recorder.append(pass, 'setScissorRect', [1, 1, 2, 2]);
  recorder.append(pass, 'pushDebugGroup', ['render ✦']);
  recorder.append(pass, 'insertDebugMarker', ['render marker']);
  recorder.append(pass, 'beginOcclusionQuery', [0]);
  recorder.append(pass, 'executeBundles', [bundles]);
  if (!leaveOpen) {
    recorder.append(pass, 'endOcclusionQuery', []);
    recorder.append(pass, 'beginOcclusionQuery', [1]);
    recorder.append(pass, 'endOcclusionQuery', []);
  }
  recorder.append(pass, 'popDebugGroup', []);
  recorder.append(pass, 'end', []);
  recorder.append(0, 'popDebugGroup', []);
  recorder.append(0, 'writeTimestamp', [timestamps, 3]);
  recorder.append(0, 'resolveQuerySet', [occlusion, 0, 2, queryResult, 0]);
  recorder.append(0, 'resolveQuerySet', [timestamps, 0, 4, queryResult, 256]);
  recorder.append(0, 'copyBufferToBuffer', [queryResult, 0, queryReadback, 0, 16]);
  recorder.append(0, 'copyBufferToBuffer', [queryResult, 256, queryReadback, 16, 32]);
  recorder.append(0, 'copyTextureToBuffer', [
    { texture }, { buffer: readback, bytesPerRow: 256, rowsPerImage: 4 }, [4, 4, 1],
  ]);
  return recorder.seal();
}
assert.throws(() => encodeCommandBatch(queryRecording({ bundles: new Array(17).fill(bundle) }),
  resourceId, options), /at most 16 render bundles/);
assert.throws(() => encodeCommandBatch(queryRecording({ timestamp: { querySet: timestamps } }),
  resourceId, options), /expected at least one timestamp index/);
const queries = encodeCommandBatch(queryRecording(), resourceId, options);
const unclosed = encodeCommandBatch(queryRecording({ leaveOpen: true }), resourceId, options);



function rawPacket(commands) {
  const words = [0x42435746, COMMAND_BATCH_VERSION_EXTENDED, 0, commands.length, 0, 0];
  for (const [opcode, ...payload] of commands) words.push(opcode, payload.length, ...payload);
  const result = Buffer.alloc(words.length * 4);
  words[2] = result.length;
  for (const [i, word] of words.entries()) result.writeUInt32LE(word, i * 4);
  return result;
}

const malformed = [
  rawPacket([[15, 0], [1, 0], [16], [2], [16]]), // Pop a root group from a compute pass.
  rawPacket([[15, 0]]), // Finish the encoder with an open group.
  rawPacket([[1, 0], [15, 0], [2]]), // End a pass with an open group.
  rawPacket([[14, 1, 0xff]]), // Invalid UTF-8.
  rawPacket([[1, 0], [13, 13, 0], [2]]), // Root timestamp used inside a pass.
];
const invalidContext = createCommandRecording('command');
invalidContext.append(0, 'pushDebugGroup', ['root']);
const compute = invalidContext.append(0, 'beginComputePass', [{}], 'compute');
invalidContext.append(compute, 'popDebugGroup', []);
assert.throws(() => encodeCommandBatch(invalidContext.seal(), resourceId, options),
  /debug group is not open in this scope/);
const invalidLabel = createCommandRecording('command');
invalidLabel.append(0, 'insertDebugMarker', [42]);
assert.throws(() => encodeCommandBatch(invalidLabel.seal(), resourceId, options),
  /expected a debug label string/);

function run(command, args, env = process.env) {
  const result = spawnSync(command, args, { env, stdio: 'inherit' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} exited with ${result.status ?? result.signal}`);
}

const scratch = mkdtempSync(join(tmpdir(), 'fawn-render-batch-'));
try {
  const fixture = join(scratch, 'packet.bin');
  const extendedFixture = join(scratch, 'extended.bin');
  const queryFixture = join(scratch, 'queries.bin');
  const unclosedFixture = join(scratch, 'unclosed.bin');
  const binary = join(scratch, 'controls');
  writeFileSync(fixture, packet);
  writeFileSync(extendedFixture, extended);
  writeFileSync(queryFixture, queries);
  writeFileSync(unclosedFixture, unclosed);
  const invalidPaths = malformed.map((data, index) => {
    const path = join(scratch, `invalid-${index}.bin`);
    writeFileSync(path, data);
    return path;
  });
  fuzzCommandBatch(scratch, [fixture, extendedFixture, queryFixture, unclosedFixture, ...invalidPaths]);
  run(process.env.CC || 'cc', [
    '-std=c11', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
    '-I', join(root, 'runtime/vendor/webgpu-headers'),
    '-I', join(root, 'runtime/c/native/tests'), '-I', bridge,
    join(test, 'fawn-render-batch-controls.c'), join(bridge, 'fawn-command-batch.c'),
    join(bridge, 'fawn-command-render.c'),
    library, '-Wl,-rpath,' + dirname(library), '-o', binary,
  ]);
  run(binary, [fixture]);
  run(binary, [extendedFixture, '--extended']);
  const receipt = join(scratch, 'native.jsonl');
  run(binary, [queryFixture, '--queries', unclosedFixture, ...invalidPaths], {
    ...process.env, DOE_RUNTIME_RECEIPT: receipt,
  });
  const observed = readFileSync(receipt, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(({ event }) => /_(push_debug_group|insert_debug_marker)$/.test(event))
    // Receipt JSON escapes non-ASCII labels one UTF-8 byte at a time.
    .map(({ event, label, accepted }) => [event, Buffer.from(label, 'latin1').toString('utf8'), accepted]);
  assert.deepEqual(observed, [
    ['command_encoder_push_debug_group', 'root ✦', true],
    ['command_encoder_insert_debug_marker', 'root marker', true],
    ['compute_pass_push_debug_group', 'compute ✦', true],
    ['compute_pass_insert_debug_marker', 'compute marker', true],
    ['render_pass_push_debug_group', 'render ✦', true],
    ['render_pass_insert_debug_marker', 'render marker', true],
  ]);
  console.log('PASS Doe receipt preserved debug label and scope across nested command recording');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
