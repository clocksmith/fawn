// Exercise the compiled receiver on a real Doe device using the package's JS emitter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COMMAND_BATCH_VERSION_EXTENDED, encodeCommandBatch,
} from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-batch-wire.js';
import { createCommandRecording } from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-recording.js';
import { fuzzCommandBatch } from './command-batch-fuzz.mjs';

const [, , selectedLibrary, ...options] = process.argv;
assert(selectedLibrary, 'Pass the absolute path to the native Doe runtime library.');
assert(options.every(option => option === '--extended'), 'Unknown test option.');
const extended = options.includes('--extended');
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

const pipeline = new Resource(1, 'GPUComputePipeline');
const group = new Resource(2, 'GPUBindGroup');
const output = new Resource(3, 'GPUBuffer');
const indirect = new Resource(4, 'GPUBuffer');
const readback = new Resource(5, 'GPUBuffer');
const recording = createCommandRecording('command', { label: 'émetteur' });
const pass = recording.append(0, 'beginComputePass', [{ label: 'compute' }], 'compute');
recording.append(pass, 'setPipeline', [pipeline]);
recording.append(pass, 'setBindGroup', [0, group, []]);
recording.append(pass, 'dispatchWorkgroups', [4]);
recording.append(pass, 'dispatchWorkgroupsIndirect', [indirect, 4]);
recording.append(pass, 'end', []);
recording.append(0, 'clearBuffer', [output, 12]);
recording.append(0, 'copyBufferToBuffer', [output, readback]);
const resourceId = (resource, kind) => {
  assert.equal(kind, resource.kind);
  return resource.id;
};
const packet = encodeCommandBatch(recording.seal({ label: 'readback' }), resourceId);

function extendedPacket() {
  const upload = new Resource(6, 'GPUBuffer');
  const textureA = new Resource(7, 'GPUTexture');
  const textureB = new Resource(8, 'GPUTexture');
  const querySet = new Resource(9, 'GPUQuerySet');
  const queryResult = new Resource(10, 'GPUBuffer');
  const imageResult = new Resource(11, 'GPUBuffer');
  const recorder = createCommandRecording('command');
  recorder.append(0, 'copyBufferToTexture', [
    { buffer: upload, offset: 4, bytesPerRow: 256 }, { texture: textureA }, [2, 2],
  ]);
  recorder.append(0, 'copyTextureToTexture', [
    { texture: textureA, origin: [1, 0] }, { texture: textureB }, [1, 2],
  ]);
  recorder.append(0, 'copyTextureToBuffer', [
    { texture: textureB }, { buffer: imageResult, offset: 4, bytesPerRow: 256 }, [1, 2],
  ]);
  const timed = recorder.append(0, 'beginComputePass', [{ timestampWrites: {
    querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1,
  } }], 'compute');
  recorder.append(timed, 'setPipeline', [pipeline]);
  recorder.append(timed, 'setBindGroup', [0, group]);
  recorder.append(timed, 'dispatchWorkgroups', [4]);
  recorder.append(timed, 'end', []);
  const oneSided = recorder.append(0, 'beginComputePass', [{ timestampWrites: {
    querySet, endOfPassWriteIndex: 2,
  } }], 'compute');
  recorder.append(oneSided, 'end', []);
  recorder.append(0, 'resolveQuerySet', [querySet, 1, 2, queryResult, 256]);
  recorder.append(0, 'resolveQuerySet', [querySet, 0, 1, queryResult, 0]);
  recorder.append(0, 'copyBufferToBuffer', [queryResult, 0, readback, 0, 8]);
  recorder.append(0, 'copyBufferToBuffer', [queryResult, 256, readback, 8, 16]);
  recorder.append(0, 'copyBufferToBuffer', [output, 0, readback, 24, 16]);
  return encodeCommandBatch(recorder.seal(), resourceId, { version: COMMAND_BATCH_VERSION_EXTENDED });
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} exited with ${result.status ?? result.signal}`);
}

const scratch = mkdtempSync(join(tmpdir(), 'fawn-command-batch-'));
try {
  const fixture = join(scratch, 'packet.bin');
  const binary = join(scratch, 'controls');
  writeFileSync(fixture, packet);
  const extendedFixture = join(scratch, 'extended-packet.bin');
  if (extended) writeFileSync(extendedFixture, extendedPacket());
  fuzzCommandBatch(scratch, extended ? [fixture, extendedFixture] : [fixture]);
  run(process.env.CC || 'cc', [
    '-std=c11', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
    '-I', join(root, 'runtime/vendor/webgpu-headers'),
    '-I', join(root, 'runtime/c/native/tests'), '-I', bridge,
    join(test, 'fawn-command-batch-controls.c'), join(bridge, 'fawn-command-batch.c'),
    join(bridge, 'fawn-command-render.c'),
    library, '-Wl,-rpath,' + dirname(library), '-o', binary,
  ]);
  const args = [fixture];
  if (extended) args.push(extendedFixture);
  run(binary, args);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
