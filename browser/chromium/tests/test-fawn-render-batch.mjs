// Run JS-emitted render records through the native Doe receiver and read back pixels.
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
assert.throws(() => encodeCommandBatch(record(color, { timestampWrites: {} }), resourceId, options),
  /only label, colorAttachments supported/);
assert.throws(() => encodeCommandBatch(record({ ...color, clearValue: [0, 0, Infinity, 1] }),
  resourceId, options), /four finite color components/);
const packet = encodeCommandBatch(record(color), resourceId, options);

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} exited with ${result.status ?? result.signal}`);
}

const scratch = mkdtempSync(join(tmpdir(), 'fawn-render-batch-'));
try {
  const fixture = join(scratch, 'packet.bin');
  const binary = join(scratch, 'controls');
  writeFileSync(fixture, packet);
  run(process.env.CC || 'cc', [
    '-std=c11', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
    '-I', join(root, 'runtime/vendor/webgpu-headers'),
    '-I', join(root, 'runtime/c/native/tests'), '-I', bridge,
    join(test, 'fawn-render-batch-controls.c'), join(bridge, 'fawn-command-batch.c'),
    join(bridge, 'fawn-command-render.c'),
    library, '-Wl,-rpath,' + dirname(library), '-o', binary,
  ]);
  run(binary, [fixture]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
