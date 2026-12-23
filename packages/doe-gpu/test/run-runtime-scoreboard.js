#!/usr/bin/env node
// Run the integration tests on the C and the JavaScript WebGPU runtime and print both results side by side.
//
//   node test/run-runtime-scoreboard.js [--host node|bun|deno] [--jobs N] [--filter text] [--timeout seconds] [--json file]
//
// Each runtime runs with the other one made unusable, so no result can come
// from the wrong implementation. Needs DOE_WEBGPU_LIB (or another C library the
// package finds) and `node runtime/js/build-host-library.js`.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INTEGRATION_DIRECTORY, INTEGRATION_HOSTS, discoverEntrypoints, runEntrypoint } from './lib/integration-entrypoints.js';
import { RUNTIMES, environmentFor, requireRuntime, runtimeHeading } from './lib/runtime-isolation.js';
import { cRuntimeOnlyReason, knownFailure } from './lib/runtime-scope.js';

const DEFAULT_TIMEOUT_SECONDS = 120;
// A test that did not run its subject says so in its last line; an earlier
// "skip" line belongs to one case of a test that did run.
const SKIP_PATTERN = /^skip: |: skipped |^Results: 0 passed, 0 failed/i;
const ERROR_PATTERN = /^(?:Uncaught )?(?:[A-Za-z]*(?:Error|Exception)\b.*|error: .*|FAIL\b.*|Fatal: .*)$/m;
const ERROR_REPORTER = fileURLToPath(new URL('./lib/report-webgpu-errors.js', import.meta.url));
const UNCAPTURED_PATTERN = /^uncaptured: (.*)$/m;
const INTERNAL_ERROR_PATTERN = /^(?:internal error|uncaptured: GPUInternalError): (.*)$/m;
const REFUSED_SHADER_PATTERN = /^refused shader: (.*)$/m;
const MESSAGE_WIDTH = 150;
const NAME_PREFIX = /^test-integration-|\.js$/g;
const REPOSITORY_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// What a reader must know about a host before trusting its table.
const HOST_NOTES = Object.freeze({
  deno: "Deno's own WebGPU is removed before each test, so no result can come from it. Deno is tested on macOS only.",
});
const GROUPS = Object.freeze([
  ['Pass on both', (c, js) => c === 'pass' && js === 'pass'],
  ['C only', (c, js) => c === 'pass' && js !== 'pass'],
  ['JavaScript only', (c, js) => c !== 'pass' && js === 'pass'],
  ['Neither', (c, js) => c !== 'pass' && js !== 'pass' && !(c === 'skip' && js === 'skip')],
  ['Not applicable on this machine', (c, js) => c === 'skip' && js === 'skip'],
]);

function parseArguments(argv) {
  const options = {
    host: typeof Bun === 'undefined' ? 'node' : 'bun', jobs: '1', filter: '', timeout: String(DEFAULT_TIMEOUT_SECONDS), json: '',
  };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, '');
    if (!Object.hasOwn(options, name) || argv[index + 1] === undefined) {
      throw new Error(`Usage: run-runtime-scoreboard.js ${Object.keys(options).map(key => `[--${key} value]`).join(' ')}`);
    }
    options[name] = argv[index + 1];
  }
  const jobs = Number(options.jobs);
  const timeoutMs = Number(options.timeout) * 1000;
  if (!INTEGRATION_HOSTS.includes(options.host)) throw new Error(`--host must be ${INTEGRATION_HOSTS.join(', ')}`);
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs must be a positive integer');
  if (!(timeoutMs > 0)) throw new Error('--timeout must be a positive number of seconds');
  return { ...options, jobs, timeoutMs };
}

// Results are committed and shared; where this checkout lives is nobody's business.
const withoutLocalPaths = text => text.trim().replaceAll(REPOSITORY_ROOT, '');

function firstError({ stdout, stderr, timedOut, signal }) {
  if (timedOut) return 'timed out';
  const text = stderr.match(ERROR_PATTERN)?.[0] ?? stdout.match(ERROR_PATTERN)?.[0]
    ?? stderr.split('\n').find(line => line.trim()) ?? `ended by ${signal ?? 'a non-zero exit code'}`;
  return withoutLocalPaths(text);
}

function outcome(result) {
  if (result.timedOut || result.code !== 0) {
    const refusedShader = result.stderr.match(REFUSED_SHADER_PATTERN)?.[1] ?? '';
    const uncaptured = refusedShader ? '' : result.stderr.match(UNCAPTURED_PATTERN)?.[1] ?? '';
    return { status: 'fail', message: firstError(result), refusedShader, uncaptured: withoutLocalPaths(uncaptured) };
  }
  // Many tests watch validation errors only. A pipeline the runtime could not build is no pass.
  const internal = result.stderr.match(INTERNAL_ERROR_PATTERN)?.[1];
  if (internal) {
    return { status: 'fail', message: `the test ended well, but with an internal error: ${withoutLocalPaths(internal)}` };
  }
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
      test[runtime] = outcome(await runEntrypoint(host, test.fileName, {
        env: environmentFor(runtime), timeoutMs, preload: ERROR_REPORTER,
      }));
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
      if (test[runtime].refusedShader) console.log(`    ${runtime} first refused shader: ${clip(test[runtime].refusedShader)}`);
      if (test[runtime].uncaptured) console.log(`    ${runtime} first WebGPU error: ${clip(test[runtime].uncaptured)}`);
      const known = knownFailure(test.fileName, runtime);
      const note = test[runtime].status === 'fail' ? known : 'listed as failing, but it did not fail';
      if (known) console.log(`    ${runtime} known: ${note}`);
    }
  }
}

function printScoreboard(tests, hosts, host) {
  if (HOST_NOTES[host]) console.log(HOST_NOTES[host]);
  for (const runtime of RUNTIMES) console.log(runtimeHeading(hosts[runtime]));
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
  const hosts = Object.fromEntries(
    // A table of failures to start would say nothing, so both must start first.
    RUNTIMES.map(runtime => [runtime, requireRuntime(options.host, runtime, firstError)]));
  // Bun and Deno run the Node files too: they only use built-in modules.
  const names = await discoverEntrypoints([...new Set(['node', options.host])]);
  const tests = names.filter(name => name.includes(options.filter)).map(fileName => ({
    fileName, cOnly: cRuntimeOnlyReason(fileName, name => readFileSync(join(INTEGRATION_DIRECTORY, name), 'utf8')),
  }));
  await runAll(tests, options);
  printScoreboard(tests, hosts, options.host);
  if (options.json) writeFileSync(options.json, `${JSON.stringify({ host: options.host, hosts, tests }, null, 2)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
