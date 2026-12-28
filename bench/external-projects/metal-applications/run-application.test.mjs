import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// Exercise the real worker and its provider installation in a fresh process.
// A forced exit skips beforeExit. A retained GPU keeps Dawn alive on some hosts.
function worker(t, { application = 'control', failure } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'doe-app-worker-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'worker');
  mkdirSync(dir);
  for (const file of ['run-application.mjs', 'environment.mjs', 'statistics.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(dir, file));
  }
  mkdirSync(join(dir, 'applications'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  writeFileSync(join(dir, 'src/compiler.js'), 'the library beside it');
  writeFileSync(join(dir, 'src/index.js'), `
    import { fileURLToPath } from 'node:url';
    export const globals = {};
    export function create() {
      const library = fileURLToPath(import.meta.url);
      process.report.getReport = () => ({ sharedObjects: ['/elsewhere/libc.js', library, library.replace('index', 'compiler')] });
      process.once('beforeExit', () => console.error('GPU released:', !navigator.gpu));
      return {};
    }
  `);
  writeFileSync(join(dir, 'platform.mjs'), `
    export const libraries = { doe: /^index[.]js$/ };
    export function peakBytes() {
      if (${application === 'text-generation'} && !globalThis.modelLoaded) throw new Error('early unload');
      if (${failure === 'counter'}) throw new Error('unavailable memory counter');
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
  if (application === 'text-generation') gemmaFixture(root, dir, failure);
  return spawnSync(process.execPath, ['--expose-gc', 'run-application.mjs', application, 'doe', '--workspace', '.', '--doe', '.',
    '--library', 'src/index.js', '--samples', '2', '--warm', '0'], { cwd: dir, encoding: 'utf8', timeout: 10000 });
}

// Exercise the real application with a minimal Doppler model. Like the pinned
// loader it retains a Node FileHandle for range reads until unload completes.
function gemmaFixture(root, dir, failure) {
  copyFileSync(new URL('applications/text-generation.mjs', import.meta.url), join(dir, 'applications/text-generation.mjs'));
  mkdirSync(join(root, 'doppler-generation'));
  const contract = 'doppler-generation/complete-generation-v2.json';
  copyFileSync(new URL('../' + contract, import.meta.url), join(root, contract));
  mkdirSync(join(dir, 'gemma'));
  writeFileSync(join(dir, 'gemma/shard_00001.bin'), 'X');
  const pkg = join(dir, 'node_modules/dopplerx');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), '{"type":"module","exports":{"./compat":"./model.js"}}');
  writeFileSync(join(pkg, 'model.js'), `
    import { open } from 'node:fs/promises';
    import { setImmediate } from 'node:timers/promises';
    process.once('beforeExit', async () => {
      for (let i = 0; i < 3; ++i) { global.gc(); await setImmediate(); }
      console.error('GC complete');
    });
    export async function load({ url }) {
      const shard = await open(new URL('shard_00001.bin', url));
      const token = await shard.readFile('utf8');
      globalThis.modelLoaded = true;
      return {
        async *generate() {
          if (${failure === 'generation'}) throw new Error('generation failed');
          yield token;
        },
        async unload() {
          await setImmediate();
          if (!navigator.gpu || !globalThis.modelLoaded) throw new Error('bad unload order');
          globalThis.modelLoaded = false;
          await shard.close();
          console.error('shard closed');
          if (${failure === 'unload'}) throw new Error('unload failed');
        },
      };
    }
  `);
}

test('the application worker releases the GPU and drains Node after its result', t => {
  const child = worker(t);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.deepEqual(result.samples, [4, 4]);
  assert.equal(result.peakBytes, 123);
  assert.equal(result.library.name, 'index.js');
  assert.deepEqual(result.companions, [
    { name: 'compiler.js', sha256: createHash('sha256').update('the library beside it').digest('hex') },
  ]);
  assert.match(child.stderr, /GPU released: true/);
});

test('a missing counter still fails the worker after GPU cleanup', t => {
  const child = worker(t, { failure: 'counter' });
  assert.equal(child.status, 1, child.stderr);
  assert.equal(child.stdout, '');
  assert.match(child.stderr, /unavailable memory counter/);
  assert.match(child.stderr, /GPU released: true/);
});

for (const [failure, message] of [
  [undefined, null], ['generation', /generation failed/], ['counter', /unavailable memory counter/], ['unload', /unload failed/],
]) {
  test(`Gemma closes its shard before GPU release and GC on ${failure ?? 'success'}`, t => {
    const child = worker(t, { application: 'text-generation', failure });
    assert.equal(child.status, failure ? 1 : 0, child.stderr);
    if (message) assert.match(child.stderr, message);
    else assert.equal(JSON.parse(child.stdout).peakBytes, 123);
    assert.match(child.stderr, /shard closed.*GPU released: true\s+GC complete/s);
    assert.doesNotMatch(child.stderr, /bad unload order|early unload|garbage collection|DEP0137/);
  });
}
