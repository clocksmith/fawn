#!/usr/bin/env node
// Compare just the provider resolver against a Git revision using one real C stage and addon.
// node packages/doe-gpu/bench/provider-startup.js <base-ref> <stage> <doe_napi.node> > startup.json
// Each child imports the package and loads the provider. No adapter or device is requested.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, release } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cLibraryName, cRuntimeDirectory, platformPackageNames } from '../src/vendor/webgpu/platform-package.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PACKAGE = join(ROOT, 'packages', 'doe-gpu');
const LOADER = 'src/vendor/webgpu/platform-package.js';
const WARMUPS = 2;
const PAIRS = 20;
const TIMEOUT_MS = 30_000;
const [base, stage, addon] = process.argv.slice(2);
if (!base || !stage || !addon) throw new Error('Expected <base-ref> <stage> <doe_napi.node>');
const git = (...args) => execFileSync('git', args, { cwd: ROOT });
const head = git('rev-parse', 'HEAD').toString().trim();
const revision = git('rev-parse', '--verify', '--end-of-options', base + '^{commit}').toString().trim();
const before = git('show', revision + ':packages/doe-gpu/' + LOADER);
const after = readFileSync(join(PACKAGE, LOADER));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const runtime = join(stage, cRuntimeDirectory());
const manifest = join(stage, 'MANIFEST.json');
const provider = hash(readFileSync(join(runtime, cLibraryName())));
const environment = { ...process.env, DOE_WEBGPU_RUNTIME: 'c', DOE_C_STAGE: '', DOE_WEBGPU_LIB: '', DOE_LIB: '' };
const trace = `
  import child from 'node:child_process';
  import { syncBuiltinESMExports } from 'node:module';
  const spawn = child.spawnSync;
  let gitCalls = 0;
  child.spawnSync = (...args) => { if (args[0] === 'git') gitCalls++; return spawn(...args); };
  syncBuiltinESMExports();`;
const measure = `
  const start = performance.now();
  const { providerInfo } = await import(process.argv[1]);
  const info = providerInfo();
  const startupMs = performance.now() - start;
  console.log(JSON.stringify({ info, startupMs, gitCalls: typeof gitCalls === 'number' ? gitCalls : null }));`;

function run(cwd, entry, expected, instrument) {
  const args = ['--input-type=module', '-e', (instrument ? trace : '') + measure, entry];
  const start = performance.now();
  const stdout = execFileSync(process.execPath, args, { cwd, env: environment, timeout: TIMEOUT_MS });
  const wallMs = performance.now() - start;
  const { info, startupMs, gitCalls } = JSON.parse(stdout);
  assert.equal(info.loaded, true, info.loadError);
  assert.equal(info.libraryFlavor, 'doe-c');
  assert.equal(info.doeLibraryPath, expected);
  assert.equal(info.buildIdentity?.artifactSha256, provider);
  return instrument ? gitCalls : { startupMs, wallMs };
}

function compare(cwd, installed) {
  const [name] = platformPackageNames();
  if (!name) throw new Error(`No native package for ${process.platform}-${process.arch}`);
  const packages = join(cwd, installed ? 'node_modules' : 'packages');
  const stageRoot = join(cwd, '.cache', 'doe-c-packages', head);
  const bin = installed ? join(packages, name, 'bin') : join(stageRoot, cRuntimeDirectory());
  cpSync(runtime, bin, { recursive: true });
  if (installed) {
    writeFileSync(join(packages, name, 'package.json'), JSON.stringify({ name }));
    copyFileSync(addon, join(bin, 'doe_napi.node'));
    copyFileSync(manifest, join(bin, 'doe-c-manifest.json'));
  } else {
    copyFileSync(manifest, join(stageRoot, 'MANIFEST.json'));
  }
  const expected = join(bin, cLibraryName());
  const variants = Object.entries({ before, after }).map(([label, loader]) => {
    const pkg = join(packages, 'doe-gpu-' + label);
    cpSync(join(PACKAGE, 'src'), join(pkg, 'src'), {
      recursive: true, filter: path => !path.endsWith(join('vendor', 'build')),
    });
    copyFileSync(join(PACKAGE, 'package.json'), join(pkg, 'package.json'));
    writeFileSync(join(pkg, LOADER), loader);
    if (!installed) {
      const dir = join(pkg, 'build', 'Release');
      mkdirSync(dir, { recursive: true });
      copyFileSync(addon, join(dir, 'doe_napi.node'));
    }
    const entry = pathToFileURL(join(pkg, 'src', 'index.js')).href;
    return { label, entry, gitCalls: run(cwd, entry, expected, true), samples: [] };
  });
  for (let pair = -WARMUPS; pair < PAIRS; pair++) {
    for (const variant of pair % 2 ? [...variants].reverse() : variants) {
      const sample = run(cwd, variant.entry, expected, false);
      if (pair >= 0) variant.samples.push(sample);
    }
  }
  return variants.map(({ label, gitCalls, samples }) => {
    const median = key => {
      const times = samples.map(sample => sample[key]).sort((a, b) => a - b);
      const middle = times.length >> 1;
      return (times[middle - 1] + times[middle]) / 2;
    };
    return { label, gitCalls, medianStartupMs: median('startupMs'), medianWallMs: median('wallMs'), samples };
  });
}

const out = join(ROOT, 'bench', 'out');
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(out, 'provider-startup-'));
try {
  const report = {
    host: hostname(), platform: process.platform, arch: process.arch, os: release(), node: process.version,
    head, revision, loaderSha256: { before: hash(before), after: hash(after) },
    providerSha256: provider, addonSha256: hash(readFileSync(addon)),
    sourceCommit: JSON.parse(readFileSync(manifest)).source_commit, warmups: WARMUPS, pairs: PAIRS,
    installed: compare(join(scratch, 'installed'), true),
    workspace: compare(join(scratch, 'workspace'), false),
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
