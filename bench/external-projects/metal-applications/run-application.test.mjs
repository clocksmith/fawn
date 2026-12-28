import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Exercise the real worker and its provider installation in a fresh process.
// A forced exit skips beforeExit. A retained GPU keeps Dawn alive on some hosts.
function worker(t, fail) {
  const dir = mkdtempSync(join(tmpdir(), 'doe-app-worker-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const file of ['run-application.mjs', 'environment.mjs', 'statistics.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(dir, file));
  }
  mkdirSync(join(dir, 'applications'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'src/index.js'), `
    import { fileURLToPath } from 'node:url';
    export const globals = {};
    export function create() {
      const library = fileURLToPath(import.meta.url);
      process.report.getReport = () => ({ sharedObjects: [library] });
      process.once('beforeExit', () => console.error('GPU released:', !navigator.gpu));
      return {};
    }
  `);
  writeFileSync(join(dir, 'platform.mjs'), `
    export const libraries = { doe: /^index[.]js$/ };
    export function peakBytes() {
      if (${fail}) throw new Error('unavailable memory counter');
      return 123;
    }
  `);
  writeFileSync(join(dir, 'applications/control.mjs'), `
    export async function run({ begin, step }) {
      if (!navigator.gpu) throw new Error('missing provider');
      do { begin(); } while (!step(4));
      return new Float32Array([42]);
    }
  `);
  return spawnSync(process.execPath, ['run-application.mjs', 'control', 'doe', '--workspace', '.', '--doe', '.',
    '--library', 'src/index.js', '--samples', '2', '--warm', '0'], { cwd: dir, encoding: 'utf8', timeout: 10000 });
}

test('the application worker releases the GPU and drains Node after its result', t => {
  const child = worker(t, false);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.deepEqual(result.samples, [4, 4]);
  assert.equal(result.peakBytes, 123);
  assert.match(child.stderr, /GPU released: true/);
});

test('a missing counter still fails the worker after GPU cleanup', t => {
  const child = worker(t, true);
  assert.equal(child.status, 1, child.stderr);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, /unavailable memory counter/);
  assert.match(child.stderr, /GPU released: true/);
});
