// Exercise the compiled receiver on a real Doe device using the package's JS emitter.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeCommandBatch } from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-batch-wire.js';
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
const packet = encodeCommandBatch(recording.seal({ label: 'readback' }), (resource, kind) => {
  assert.equal(kind, resource.kind);
  return resource.id;
});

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
  run(process.env.CC || 'cc', [
    '-std=c11', '-Wall', '-Wextra', '-Wpedantic', '-Werror',
    '-I', join(root, 'runtime/vendor/webgpu-headers'),
    '-I', join(root, 'runtime/c/native/tests'), '-I', bridge,
    join(test, 'fawn-command-batch-controls.c'), join(bridge, 'fawn-command-batch.c'),
    library, '-Wl,-rpath,' + dirname(library), '-o', binary,
  ]);
  run(binary, [fixture]);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
