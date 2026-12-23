#!/usr/bin/env node
// Run the integration tests on the C and the JavaScript WebGPU runtime and print both results side by side.
//
//   node test/run-runtime-scoreboard.js [--host node|bun] [--jobs N] [--filter text] [--timeout seconds] [--json file]
//
// Each runtime runs with the other one made unusable, so no result can come
// from the wrong implementation. Needs DOE_WEBGPU_LIB (or another C library the
// package finds) and `node runtime/js/build-host-library.js`.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTEGRATION_DIRECTORY, discoverEntrypoints, runEntrypoint } from './lib/integration-entrypoints.js';
import { cRuntimeOnlyReason, knownFailure } from './lib/runtime-scope.js';

const RUNTIMES = Object.freeze(['c', 'js']);
const DISABLED_PATH = '/runtime-disabled-by-scoreboard';
const DISABLED = Object.freeze({
  c: { DOE_JS_METAL_ABI: DISABLED_PATH, DOE_JS_METAL_NODE_ABI: DISABLED_PATH, DOE_JS_VULKAN_ABI: DISABLED_PATH,
    DOE_JS_VULKAN_NODE_ABI: DISABLED_PATH, DOE_JS_D3D12_ABI: DISABLED_PATH, DOE_JS_D3D12_NODE_ABI: DISABLED_PATH },
  js: { DOE_WEBGPU_LIB: DISABLED_PATH, DOE_LIB: DISABLED_PATH },
});
const DEFAULT_TIMEOUT_SECONDS = 120;
// A test that did not run its subject says so in its last line; an earlier
// "skip" line belongs to one case of a test that did run.
const SKIP_PATTERN = /^skip: |: skipped |^Results: 0 passed, 0 failed/i;
const ERROR_PATTERN = /^(?:Uncaught )?(?:[A-Za-z]*(?:Error|Exception)\b.*|error: .*|FAIL\b.*|Fatal: .*)$/m;
const MESSAGE_WIDTH = 150;
const NAME_PREFIX = /^test-integration-|\.js$/g;
const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GROUPS = Object.freeze([
  ['Pass on both', (c, js) => c === 'pass' && js === 'pass'],
  ['C only', (c, js) => c === 'pass' && js !== 'pass'],
  ['JavaScript only', (c, js) => c !== 'pass' && js === 'pass'],
  ['Neither', (c, js) => c !== 'pass' && js !== 'pass' && !(c === 'skip' && js === 'skip')],
  ['Not applicable on this machine', (c, js) => c === 'skip' && js === 'skip'],
]);

function parseArguments(argv) {
  const options = { host: typeof Bun === 'undefined' ? 'node' : 'bun', jobs: '1', filter: '', timeout: String(DEFAULT_TIMEOUT_SECONDS), json: '' };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, '');
    if (!Object.hasOwn(options, name) || argv[index + 1] === undefined) {
      throw new Error(`Usage: run-runtime-scoreboard.js ${Object.keys(options).map(key => `[--${key} value]`).join(' ')}`);
    }
    options[name] = argv[index + 1];
  }
  const jobs = Number(options.jobs);
  const timeoutMs = Number(options.timeout) * 1000;
  if (!['node', 'bun'].includes(options.host)) throw new Error('--host must be node or bun');
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive integer');
  if (!(timeoutMs > 0)) throw new Error('--timeout must be a positive number of seconds');
  return { ...options, jobs, timeoutMs };
}

function environmentFor(runtime) {
  return { ...process.env, ...DISABLED[runtime], DOE_WEBGPU_RUNTIME: runtime };
}

// A scoreboard of failures to start would say nothing, so both must start first.
function requireRuntime(host, runtime) {
  const entry = new URL('../src/native.js', import.meta.url).href;
  const command = host === 'bun' ? (typeof Bun === 'undefined' ? 'bun' : process.execPath)
    : (typeof Bun === 'undefined' ? process.execPath : 'node');
  const source = `const doe = await import(${JSON.stringify(entry)});
    const adapter = await doe.create().requestAdapter();
    if (!adapter) throw new Error('no GPU adapter; set DOE_JS_ADAPTER_TYPE=software where only a CPU device exists');
    const { runtime, doeLibraryPath } = doe.providerInfo();
    console.log(JSON.stringify({ runtime, doeLibraryPath, adapter: adapter.info.description || adapter.info.device }));`;
  const args = host === 'bun' ? ['-e', source] : ['--input-type=module', '-e', source];
  const child = spawnSync(command, args, { env: environmentFor(runtime), encoding: 'utf8' });
  if (child.status !== 0) throw new Error(`the ${runtime} runtime does not start on ${host}: ${firstError(child)}`);
  return JSON.parse(child.stdout.trim().split('\n').at(-1));
}

function firstError({ stdout, stderr, timedOut, signal }) {
  if (timedOut) return 'timed out';
  const text = stderr.match(ERROR_PATTERN)?.[0] ?? stdout.match(ERROR_PATTERN)?.[0]
    ?? stderr.split('\n').find(line => line.trim()) ?? `ended by ${signal ?? 'a non-zero exit code'}`;
  // Results are committed and shared; where this checkout lives is nobody's business.
  return text.trim().replaceAll(REPOSITORY_ROOT, '');
}

function outcome(result) {
  if (result.timedOut || result.code !== 0) return { status: 'fail', message: firstError(result) };
  const last = result.stdout.trimEnd().split('\n').at(-1);
  return SKIP_PATTERN.test(last) ? { status: 'skip', message: last.trim() } : { status: 'pass', message: '' };
}

async function runAll(tests, { host, jobs, timeoutMs }) {
  const work = tests.flatMap(test => (test.cOnly ? ['c'] : RUNTIMES).map(runtime => ({ test, runtime })));
  let next = 0;
  async function worker() {
    while (next < work.length) {
      const { test, runtime } = work[next];
      next += 1;
      test[runtime] = outcome(await runEntrypoint(host, test.fileName, { env: environmentFor(runtime), timeoutMs }));
      if (process.stderr.isTTY) process.stderr.write(`\r${next}/${work.length}`);
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker));
  if (process.stderr.isTTY) process.stderr.write('\n');
}

const shortName = fileName => fileName.replace(NAME_PREFIX, '');
const clip = text => (text.length > MESSAGE_WIDTH ? `${text.slice(0, MESSAGE_WIDTH - 1)}…` : text);

function printGroup(title, tests, runtimes) {
  if (tests.length === 0) return;
  console.log(`\n## ${title}: ${tests.length}`);
  const width = Math.max(...tests.map(test => shortName(test.fileName).length));
  for (const test of tests) {
    const statuses = runtimes.map(runtime => `${runtime} ${test[runtime].status}`).join('  ');
    console.log(`${shortName(test.fileName).padEnd(width)}  ${statuses}`);
    for (const runtime of runtimes) {
      if (test[runtime].message) console.log(`    ${runtime}: ${clip(test[runtime].message)}`);
      const known = knownFailure(test.fileName, runtime);
      if (known) console.log(`    ${runtime} known: ${test[runtime].status === 'fail' ? known : 'listed as failing, but it did not fail'}`);
    }
  }
}

function printScoreboard(tests, hosts) {
  for (const runtime of RUNTIMES) {
    console.log(`${runtime}: ${hosts[runtime].adapter} through ${hosts[runtime].doeLibraryPath.split(/[\\/]/).at(-1)}`);
  }
  const shared = tests.filter(test => !test.cOnly);
  for (const [title, belongs] of GROUPS) {
    printGroup(title, shared.filter(test => belongs(test.c.status, test.js.status)), RUNTIMES);
  }
  for (const reason of new Set(tests.map(test => test.cOnly).filter(Boolean))) {
    printGroup(`About the C runtime itself (${reason})`, tests.filter(test => test.cOnly === reason), ['c']);
  }
  const passed = runtime => shared.filter(test => test[runtime].status === 'pass').length;
  console.log(`\n${shared.length} tests of WebGPU behaviour: C passes ${passed('c')}, JavaScript passes ${passed('js')}. `
    + `${tests.length - shared.length} more test the C runtime itself.`);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const hosts = Object.fromEntries(RUNTIMES.map(runtime => [runtime, requireRuntime(options.host, runtime)]));
  // Bun runs the Node files too: they only use built-in modules.
  const names = await discoverEntrypoints(options.host === 'bun' ? ['node', 'bun'] : ['node']);
  const tests = names.filter(name => name.includes(options.filter)).map(fileName => ({
    fileName, cOnly: cRuntimeOnlyReason(readFileSync(join(INTEGRATION_DIRECTORY, fileName), 'utf8')),
  }));
  await runAll(tests, options);
  printScoreboard(tests, hosts);
  if (options.json) writeFileSync(options.json, `${JSON.stringify({ host: options.host, hosts, tests }, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
