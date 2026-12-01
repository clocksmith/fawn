// Exercise the real linked Dawn wire and Doe runtime without launching Chromium.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCommandRecording } from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-recording.js';
import {
  COMMAND_BATCH_VERSION_EXTENDED, encodeCommandBatch,
} from '../../../packages/doe-gpu/src/vendor/webgpu/shared/command-batch-wire.js';

const [, , sourcePath, buildPath, doePath, ...options] = process.argv;
assert(sourcePath && buildPath && doePath && process.platform === 'linux',
  'Pass CHROMIUM_SOURCE CHROMIUM_COMPONENT_BUILD DOE_LIBRARY on Linux.');
assert(options.every(option => option === '--checkpoint-transport'), 'Unknown test option.');
const checkpoint = options.includes('--checkpoint-transport');
const source = realpathSync(sourcePath);
const build = realpathSync(buildPath);
const doe = realpathSync(doePath);
const test = dirname(fileURLToPath(import.meta.url));

class Resource {}
const input = new Resource();
const readback = new Resource();
const recording = createCommandRecording('command', { label: 'wire-readback' });
recording.append(0, 'clearBuffer', [input, 12]);
recording.append(0, 'copyBufferToBuffer', [input, readback]);
const resources = new Map([[input, 1], [readback, 2]]);
const packet = encodeCommandBatch(recording.seal(), resource => resources.get(resource),
  checkpoint ? { version: COMMAND_BATCH_VERSION_EXTENDED } : undefined);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} exited with ${result.status ?? result.signal}`);
}

const scratch = mkdtempSync(join(tmpdir(), 'fawn-command-wire-'));
try {
  const fixture = join(scratch, 'packet.bin');
  const binary = join(scratch, 'wire-controls');
  writeFileSync(fixture, packet);
  run(join(source, 'third_party/llvm-build/Release+Asserts/bin/clang++'), [
    '-std=c++23', '-fno-rtti', '-nostdinc++', '-nostdlib++',
    '-D_LIBCPP_HARDENING_MODE=_LIBCPP_HARDENING_MODE_EXTENSIVE',
    ...(checkpoint ? ['-DFAWN_TEST_CHECKPOINT_TRANSPORT'] : []),
    '-isystem', join(source, 'third_party/libc++/src/include'),
    '-isystem', join(source, 'third_party/libc++abi/src/include'),
    '-I', join(source, 'buildtools/third_party/libc++'),
    '-I', join(source, 'third_party/dawn/include'),
    '-I', join(build, 'gen/third_party/dawn/include'),
    join(test, 'fawn-command-batch-duplex.cc'),
    '-L', build, '-Wl,-rpath-link,' + build,
    '-ldawn_wire', '-ldawn_native', '-lc++', '-pthread', '-o', binary,
  ]);
  run(binary, [doe, fixture], {
    env: { ...process.env, LD_LIBRARY_PATH: build },
    timeout: 25000,
  });
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
