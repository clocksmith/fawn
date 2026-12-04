// Fuzz the command-batch receiver with packets a batch test already emitted, before
// that test needs a GPU. See fawn-command-batch-fuzz.c. Memory errors are caught by
// AddressSanitizer where it runs; where it cannot start (it hangs at startup on some
// macOS hosts), by UBSan plus guard-page malloc with exact allocation sizes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { platform } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const test = dirname(fileURLToPath(import.meta.url));
const bridge = join(test, '../bridge');
const headers = join(test, '../../../runtime/vendor/webgpu-headers');
const compiler = process.env.CC || 'cc';
const guardMalloc = '/usr/lib/libgmalloc.dylib';

function exec(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${command} exited with ${result.status ?? result.signal}`);
}

function addressSanitizerRuns(scratch) {
  const source = join(scratch, 'asan-probe.c');
  const binary = join(scratch, 'asan-probe');
  writeFileSync(source, 'int main(void) { return 0; }\n');
  const built = spawnSync(compiler, ['-fsanitize=address', source, '-o', binary], { stdio: 'ignore' });
  if (built.status !== 0) return false;
  return spawnSync(binary, [], { stdio: 'ignore', timeout: 15_000 }).status === 0;
}

export function fuzzCommandBatch(scratch, seeds, iterations = Number(process.env.FAWN_BATCH_FUZZ_ITERATIONS || 4000)) {
  const asan = addressSanitizerRuns(scratch);
  const guarded = !asan && platform() === 'darwin';
  assert(asan || guarded, 'No memory checker: AddressSanitizer does not run and guard-page malloc is macOS-only.');
  const binary = join(scratch, 'command-batch-fuzz');
  exec(compiler, [
    '-std=c11', '-Wall', '-Wextra', '-Wpedantic', '-Werror', '-g', '-O1', '-fno-omit-frame-pointer',
    `-fsanitize=${asan ? 'address,' : ''}undefined`, '-fno-sanitize-recover=all',
    '-I', headers, '-I', bridge,
    join(test, 'fawn-command-batch-fuzz.c'), join(bridge, 'fawn-command-batch.c'), join(bridge, 'fawn-command-render.c'),
    '-o', binary,
  ]);
  const env = guarded
    ? { ...process.env, DYLD_INSERT_LIBRARIES: guardMalloc, MALLOC_STRICT_SIZE: '1' }
    : process.env;
  console.log(`command-batch fuzz: ${asan ? 'AddressSanitizer' : 'guard-page malloc'} + UBSan`);
  exec(binary, [String(iterations), ...seeds], { env });
}
