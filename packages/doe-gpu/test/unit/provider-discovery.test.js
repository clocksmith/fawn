// Check Git process counts and the actual selected file, including failed lookups.
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  cStageRoot,
  resolveDoeLibrarySelection,
} from '../../src/vendor/webgpu/platform-package.js';

const root = mkdtempSync(join(tmpdir(), 'doe-discovery-'));
const installed = join(root, 'node_modules', 'doe-gpu');
const source = join(root, 'packages', 'doe-gpu');
const other = join(root, 'other');
const library = 'libwebgpu_doe_c.so';
const options = {
  environment: {}, platform: 'linux', arch: 'x64', packageRoot: source,
  workspaceRoot: root, cwd: root, packageLibrary: () => null,
};
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const original = childProcess.spawnSync;
const probes = [];
function file(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '');
  return path;
}
function check(overrides, libraryPath, roots) {
  probes.length = 0;
  assert.deepEqual(resolveDoeLibrarySelection({ ...options, ...overrides }),
    { libraryPath, missingOverride: null });
  assert.deepEqual(probes, roots);
}

try {
  git('init', '-q');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q',
    '--allow-empty', '-m', 'initial');
  const head = git('rev-parse', 'HEAD');
  const cache = join(root, '.cache', 'doe-c-packages');
  // Build tooling must still be able to name a stage before it exists.
  assert.equal(cStageRoot(root, {}), join(cache, head));
  childProcess.spawnSync = (command, args, settings) => {
    if (command === 'git') probes.push(settings.cwd);
    return original(command, args, settings);
  };
  syncBuiltinESMExports();

  check({ cwd: other }, null, []);
  const packaged = file(join(installed, 'bin', library));
  const prebuild = file(join(installed, 'prebuilds', 'linux-x64', library));
  const stage = file(join(other, 'lib', library));
  check({ environment: { DOE_C_STAGE: other } }, stage, []);
  mkdirSync(cache, { recursive: true });
  check({ packageRoot: installed, packageLibrary: () => packaged }, packaged, []);
  check({ packageRoot: installed }, prebuild, []);
  check({ cwd: root + '/.' }, null, [root]);
  const workspace = file(join(cache, head, 'lib', library));
  check({ cwd: other, packageLibrary: () => assert.fail('workspace already matched') },
    workspace, [root]);
  git('checkout', '-q', '--detach', head);
  check({ workspaceRoot: other, cwd: root }, workspace, [root]);
  check({ cwd: other, environment: { DOE_C_STAGE: other } }, stage, []);
} finally {
  childProcess.spawnSync = original;
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
}
console.log('ok: C provider discovery skips unnecessary Git processes and preserves precedence');
