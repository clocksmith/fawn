// Unit and CLI parity tests for the JavaScript repository gates and tools under scripts/.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PYTHON_MAX_LINES,
  checkOrphanedDirs,
  checkPythonSizes,
  checkSchemaValidation,
} from './check-health.mjs';
import { checkPublicClaimSurfaces } from './check-public-claim-surfaces.mjs';
import { updateRows } from './update-browser-spec-index.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPTS_DIR, '..');
const HYGIENE_SCRIPT = join(SCRIPTS_DIR, 'check-publication-hygiene.mjs');
const CLAIM_SCRIPT = join(SCRIPTS_DIR, 'check-public-claim-surfaces.mjs');
const GITIGNORE_SCRIPT = join(SCRIPTS_DIR, 'check-no-new-tracked-under-gitignore.mjs');
const SURFACE_REPORTS_SCRIPT = join(SCRIPTS_DIR, 'generate-webgpu-surface-reports.mjs');
const SPEC_INDEX_SCRIPT = join(SCRIPTS_DIR, 'update-browser-spec-index.mjs');
const PRIVATE_MAC = `/${'Users'}/someone/project`;
const PRIVATE_LINUX = `/${'home'}/someone/project`;
const PRIVATE_WIN = `C:\\${'Users'}\\someone\\project`;

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'fawn-scripts-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function initGit(root, branch = null) {
  const args = branch ? ['init', '-q', '-b', branch] : ['init', '-q'];
  execFileSync('git', args, { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
}

function initGitWithIgnore(root, gitignoreBody) {
  initGit(root, 'main');
  writeFileSync(join(root, '.gitignore'), gitignoreBody, 'utf8');
  execFileSync('git', ['add', '.gitignore'], { cwd: root });
  execFileSync('git', ['commit', '-q', '-m', 'initial'], { cwd: root });
}

function trackFile(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  execFileSync('git', ['add', '-f', relPath], { cwd: root });
}

function runHygieneInTemp(root, args = [], subdir = '.') {
  const copy = join(root, 'scripts', 'check-publication-hygiene.mjs');
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(HYGIENE_SCRIPT, copy);
  return spawnSync(process.execPath, [copy, ...args], {
    cwd: join(root, subdir),
    encoding: 'utf8',
  });
}

function runGitignoreCheck(repo, args = []) {
  return spawnSync(process.execPath, [GITIGNORE_SCRIPT, ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
}

test('publication hygiene rejects an empty repository', () => {
  withTempDir((root) => {
    initGit(root);
    const res = runHygieneInTemp(root);
    assert.equal(res.status, 1, res.stdout + res.stderr);
  });
});

test('publication hygiene passes clean tracked files and skips placeholders/binaries', () => {
  withTempDir((root) => {
    initGit(root);
    trackFile(root, 'notes.md', 'clean /Users/<user>/repo /home/runner/x C:\\Users\\Public\\ok\n');
    trackFile(root, 'bin.dat', Buffer.from([0, 1, 2, ...Buffer.from(PRIVATE_MAC)]));
    const res = runHygieneInTemp(root);
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /publication hygiene passed: 2 tracked files scanned/);
  });
});

test('publication hygiene scans whole repo from any subdirectory and flags macOS/Linux/Windows homes', () => {
  withTempDir((root) => {
    initGit(root);
    trackFile(root, 'docs/clean.md', 'clean\n');
    trackFile(root, 'notes.md', `${PRIVATE_MAC}\n${PRIVATE_LINUX}\n${PRIVATE_WIN}\n`);
    const res = runHygieneInTemp(root, [], 'docs');
    assert.equal(res.status, 1);
    assert.match(res.stdout, /notes\.md:1: macOS user home/);
    assert.match(res.stdout, /notes\.md:2: Linux user home/);
    assert.match(res.stdout, /notes\.md:3: Windows user home/);
    assert.match(res.stdout, /3 private path\(s\)/);
  });
});

test('publication hygiene --base-ref scans only newly added lines and rejects invalid base refs', () => {
  withTempDir((root) => {
    initGit(root);
    trackFile(root, 'legacy.md', `${PRIVATE_MAC}\n`);
    execFileSync('git', ['commit', '-q', '-m', 'base'], { cwd: root });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    trackFile(root, 'added.md', 'clean line\n');
    execFileSync('git', ['commit', '-q', '-m', 'clean'], { cwd: root });
    const clean = runHygieneInTemp(root, ['--base-ref', base]);
    assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    assert.match(clean.stdout, /publication hygiene passed: added lines scanned/);

    trackFile(root, 'added.md', `clean line\n${PRIVATE_LINUX}\n`);
    execFileSync('git', ['commit', '-q', '-m', 'leak'], { cwd: root });
    const dirty = runHygieneInTemp(root, ['--base-ref', base]);
    assert.equal(dirty.status, 1);
    assert.match(dirty.stdout, /added\.md:2: Linux user home/);

    const badBase = runHygieneInTemp(root, ['--base-ref', '0000000000000000000000000000000000000000']);
    assert.equal(badBase.status, 1);
  });
});

test('check-health enforces canonical schema gate failures and missing gate', () => {
  withTempDir((root) => {
    const gate = join(root, 'bench', 'gates', 'schema_gate.py');
    mkdirSync(dirname(gate), { recursive: true });
    writeFileSync(gate, "import sys\nprint('invalid governed input', file=sys.stderr)\nsys.exit(2)\n");
    assert.deepEqual(checkSchemaValidation(root), ['invalid governed input']);

    writeFileSync(gate, 'raise SystemExit(0)\n');
    assert.deepEqual(checkSchemaValidation(root), []);

    unlinkSync(gate);
    assert.ok(checkSchemaValidation(root).length > 0, 'missing gate must not pass');
  });
});

test('check-health flags oversize owned Python without scanning vendor/out/cache dirs', () => {
  withTempDir((root) => {
    const bench = join(root, 'bench');
    const paths = [
      'tools/oversize.py',
      'out/run/generated.py',
      'vendor/library.py',
      'vendor-dawn/library.py',
      'node_modules/dependency/tool.py',
      '.venv/tool.py',
      '__pycache__/generated.py',
    ];
    const big = '# line\n'.repeat(PYTHON_MAX_LINES + 1);
    for (const rel of paths) {
      const full = join(bench, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, big);
    }
    const failures = checkPythonSizes(root, [bench]);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /bench\/tools\/oversize\.py/);
  });
});

test('check-health flags orphaned top-level directories', () => {
  withTempDir((root) => {
    assert.deepEqual(checkOrphanedDirs(root), []);
    mkdirSync(join(root, 'zig'));
    const failures = checkOrphanedDirs(root);
    assert.equal(failures.length, 1);
    assert.match(failures[0], /zig\//);
  });
});

test('check-public-claim-surfaces passes on the live repository and rejects broken fixtures', () => {
  const live = spawnSync(process.execPath, [CLAIM_SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' });
  assert.equal(live.status, 0, live.stdout + live.stderr);
  assert.match(live.stdout, /public-claim-surface check passed/);

  withTempDir((root) => {
    mkdirSync(join(root, 'reports'), { recursive: true });
    mkdirSync(join(root, 'docs'), { recursive: true });
    mkdirSync(join(root, 'packages', 'doe-gpu'), { recursive: true });
    writeFileSync(join(root, 'reports', 'claim-index.json'), JSON.stringify({
      kind: 'wrong-kind',
      entries: [{ id: 'x', claimState: 'claim-indexed', metricDirection: 'bad', reportPath: '../escape.txt' }],
    }));
    writeFileSync(join(root, 'README.md'), 'assets/readme/package-claims.svg\n');
    writeFileSync(join(root, 'packages', 'README.md'), 'ok\n');
    writeFileSync(join(root, 'packages', 'doe-gpu', 'README.md'), 'faster by +42.5%\n');
    writeFileSync(join(root, 'docs', 'internal-tooling.md'), 'ok\n');
    writeFileSync(join(root, 'docs', 'public-claim-boundary.md'), 'assets/readme/package-claims.svg\n');
    writeFileSync(join(root, 'docs', 'runtime-surface-boundary.md'), 'ok\n');
    writeFileSync(join(root, 'docs', 'backend-evidence-matrix.md'), 'missing vendor\n');

    const errors = checkPublicClaimSurfaces(root);
    assert.ok(errors.some((e) => e.includes('kind must be doe-claim-index')));
    assert.ok(errors.some((e) => e.includes('invalid metricDirection')));
    assert.ok(errors.some((e) => e.includes('not traverse parents')));
    assert.ok(errors.some((e) => e.includes('stale claim/report asset')));
    assert.ok(errors.some((e) => e.includes('hardcodes package benchmark percentage: +42.5%')));
    assert.ok(!errors.some((e) => e.includes('docs/public-claim-boundary.md references stale')));
  });
});

test('check-no-new-tracked-under-gitignore enforces explicit paths, negation, and clean index', () => {
  withTempDir((repo) => {
    initGitWithIgnore(repo, 'bench/out/\ngenerated/*\n!generated/fixture.json\n');
    mkdirSync(join(repo, 'src'), { recursive: true });
    mkdirSync(join(repo, 'bench', 'out'), { recursive: true });
    writeFileSync(join(repo, 'src', 'foo.mjs'), '// foo\n');
    writeFileSync(join(repo, 'bench', 'out', 'leak.json'), '{}\n');

    assert.equal(runGitignoreCheck(repo, []).status, 0);
    assert.equal(runGitignoreCheck(repo, ['src/foo.mjs']).status, 0);

    const ignored = runGitignoreCheck(repo, ['bench/out/leak.json']);
    assert.equal(ignored.status, 1);
    assert.match(ignored.stderr, /bench\/out\/leak\.json/);
    assert.match(ignored.stderr, /\.gitignore/);

    const mixed = runGitignoreCheck(repo, ['src/foo.mjs', 'bench/out/leak.json']);
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /bench\/out\/leak\.json/);
    assert.doesNotMatch(mixed.stderr, /src\/foo\.mjs/);

    const negated = runGitignoreCheck(repo, ['generated/noise.json', 'generated/fixture.json']);
    assert.equal(negated.status, 1);
    assert.match(negated.stderr, /generated\/noise\.json/);
    assert.doesNotMatch(negated.stderr, /generated\/fixture\.json/);
    assert.equal(runGitignoreCheck(repo, ['generated/fixture.json']).status, 0);

    const both = runGitignoreCheck(repo, ['--base-ref', 'HEAD', 'src/foo.mjs']);
    assert.equal(both.status, 2);
  });
});

test('check-no-new-tracked-under-gitignore enforces staged, revision-range, rename, and fail-closed checks', () => {
  withTempDir((repo) => {
    initGitWithIgnore(repo, '*.bin\n');

    // Staged force-add with unusual filename (tabs/newlines only legal on POSIX filesystems).
    const unusual = process.platform === 'win32'
      ? 'output with spaces and (parens).bin'
      : 'output with space\tand newline\r\n.bin';
    writeFileSync(join(repo, unusual), Buffer.from('fixture'));
    execFileSync('git', ['add', '-f', '--', unusual], { cwd: repo });
    const staged = runGitignoreCheck(repo, []);
    assert.equal(staged.status, 1, staged.stderr);
    assert.ok(staged.stderr.includes(unusual), `expected ${JSON.stringify(unusual)} in ${staged.stderr}`);
    execFileSync('git', ['reset', '-q', '--', unusual], { cwd: repo });
    unlinkSync(join(repo, unusual));

    // Committed ignored file caught by --base-ref even when index is clean.
    writeFileSync(join(repo, 'output.bin'), Buffer.from('fixture'));
    execFileSync('git', ['add', '-f', 'output.bin'], { cwd: repo });
    execFileSync('git', ['commit', '-q', '-m', 'output'], { cwd: repo });
    assert.equal(runGitignoreCheck(repo, []).status, 0);
    const range = runGitignoreCheck(repo, ['--base-ref', 'HEAD~1']);
    assert.equal(range.status, 1, range.stderr);
    assert.match(range.stderr, /output\.bin/);

    // Rename into ignored path counts as an addition.
    writeFileSync(join(repo, 'source.txt'), 'fixture\n');
    execFileSync('git', ['add', 'source.txt'], { cwd: repo });
    execFileSync('git', ['commit', '-q', '-m', 'source'], { cwd: repo });
    execFileSync('git', ['mv', 'source.txt', 'renamed.bin'], { cwd: repo });
    const renamed = runGitignoreCheck(repo, []);
    assert.equal(renamed.status, 1, renamed.stderr);
    assert.match(renamed.stderr, /renamed\.bin/);

    // Invalid revision fails closed.
    const invalid = runGitignoreCheck(repo, ['--base-ref', 'missing-revision']);
    assert.equal(invalid.status, 1, invalid.stderr);
    assert.match(invalid.stderr, /ignore-policy check failed/);
  });
});

test('generate-webgpu-surface-reports builds all three surface views from canonical ledgers', () => {
  withTempDir((outDir) => {
    const res = spawnSync(process.execPath, [SURFACE_REPORTS_SCRIPT, '--out-dir', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    for (const [file, surfaceId] of [
      ['webgpu-surface-compute.json', 'doe-compute'],
      ['webgpu-surface-headless.json', 'doe-headless'],
      ['webgpu-surface-chromium.json', 'doe-chromium'],
    ]) {
      const payload = JSON.parse(readFileSync(join(outDir, file), 'utf8'));
      assert.equal(payload.schemaVersion, 1);
      assert.equal(payload.reportKind, 'webgpu-surface-report');
      assert.equal(payload.surfaceId, surfaceId);
      assert.ok(payload.capabilityInventory.entryCount > 0);
      assert.ok(payload.specIndexSummary);
    }
  });
});

test('update-browser-spec-index updates header and browser cells cleanly without mutating UTF-8', () => {
  withTempDir((dir) => {
    const samplePath = join(dir, 'spec-index.jsonl');
    const initial = [
      { kind: 'header', lastUpdated: '2026-01-01' },
      { kind: 'interface', name: 'GPUBuffer', browser: { impl: 'unreviewed', correct: 'unreviewed', perf: 'unreviewed' } },
      { kind: 'interface', name: 'GPUAdapterInfo', browser: { impl: 'not_wired', correct: 'unreviewed' } },
      { kind: 'member', parent: 'GPUDevice', name: 'createBuffer', browser: { impl: 'partial' } },
      { kind: 'member', parent: 'GPUDevice', name: 'destroy', browser: { impl: 'unreviewed' } },
      { kind: 'union', name: 'GPULoadOp', browser: { impl: 'unreviewed' } },
      { kind: 'value', parent: 'GPUFeatureName', name: 'shader-f16', metal: { notes: ['WGSL→MSL'] }, browser: { impl: 'unreviewed' } },
    ];
    writeFileSync(samplePath, initial.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

    const res = spawnSync(process.execPath, [SPEC_INDEX_SCRIPT, '--spec-index', samplePath], {
      cwd: dir,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stdout + res.stderr);
    assert.match(res.stdout, /Before update:/);
    assert.match(res.stdout, /After update:/);

    const updated = readFileSync(samplePath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(updated[0].lastUpdated, '2026-03-17');
    assert.equal(updated[1].browser.impl, 'implemented');
    assert.equal(updated[2].browser.impl, 'partial');
    assert.equal(updated[3].browser.impl, 'implemented');
    assert.equal(updated[4].browser.impl, 'partial');
    assert.equal(updated[5].browser.impl, 'implemented');
    assert.equal(updated[5].browser.perf, 'not_meaningful');
    assert.equal(updated[6].metal.notes[0], 'WGSL→MSL');

    // Direct helper smoke check.
    const rows = updateRows([{ kind: 'value', parent: 'GPULoadOp', name: 'clear', browser: { impl: 'unreviewed' } }]);
    assert.equal(rows[0].browser.impl, 'implemented');
  });
});
