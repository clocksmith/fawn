#!/usr/bin/env node
// Time the same WebGPU work on the C and the JavaScript runtime.
//
//   node bench/runtime-speed/run.js [--host node|bun] [--processes N] [--rounds N] [--filter text] [--json file]
//
// Both runtimes are reached through the package, as an app reaches them. Each
// process runs one of them with the other made unusable, and the order swaps
// every pair, so a machine that slows down slows both. Every round's output is
// checked. Needs what test/run-runtime-scoreboard.js needs.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { fileURLToPath } from 'node:url';
import { RUNTIMES, environmentFor, hostCommand, requireRuntime, runtimeHeading } from '../../test/lib/runtime-isolation.js';
import { WORKLOADS } from './workloads.js';

const WORKER = fileURLToPath(new URL('./worker.js', import.meta.url));
const WARMUPS = 2;
const PROCESS_TIMEOUT_MS = 300_000;
const MICROSECONDS_PER_MS = 1000;
const OUTPUT_LIMIT_BYTES = 16 * 1024 * 1024;
// Shaders are new in each process as well, so a cache that ignores these still misses.
const DISK_CACHES_OFF = Object.freeze({
  DOE_SHADER_CACHE_DIR: '', MESA_SHADER_CACHE_DISABLE: 'true', __GL_SHADER_DISK_CACHE: '0',
});

function parseArguments(argv) {
  const options = { host: typeof Bun === 'undefined' ? 'node' : 'bun', processes: '5', rounds: '5', filter: '', json: '' };
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index].replace(/^--/, '');
    if (!Object.hasOwn(options, name) || argv[index + 1] === undefined) {
      throw new Error(`Usage: run.js ${Object.keys(options).map(key => `[--${key} value]`).join(' ')}`);
    }
    options[name] = argv[index + 1];
  }
  const processes = Number(options.processes);
  const rounds = Number(options.rounds);
  if (!['node', 'bun'].includes(options.host)) throw new Error('--host must be node or bun');
  for (const [name, value] of Object.entries({ processes, rounds })) {
    if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a positive integer`);
  }
  const workloads = WORKLOADS.filter(({ name }) => name.includes(options.filter));
  if (workloads.length === 0) throw new Error(`no workload matches ${JSON.stringify(options.filter)}`);
  return { ...options, processes, rounds, workloads };
}

const lastLine = text => text.trim().split('\n').at(-1) ?? '';

function runWorker(host, runtime, request) {
  const child = spawnSync(hostCommand(host), [WORKER, JSON.stringify(request)], {
    env: { ...environmentFor(runtime), ...DISK_CACHES_OFF },
    encoding: 'utf8', timeout: PROCESS_TIMEOUT_MS, maxBuffer: OUTPUT_LIMIT_BYTES,
  });
  if (child.status !== 0) {
    throw new Error(`the ${runtime} process ended with ${child.signal ?? child.status}: ${child.stderr.trim()}`);
  }
  const report = JSON.parse(lastLine(child.stdout));
  if (report.runtime !== runtime) throw new Error(`asked for the ${runtime} runtime, but ${report.runtime} ran`);
  return report.results;
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The median of the process medians, with the fastest and slowest process, in microseconds per operation. */
function summarize(processes, key, operations) {
  const medians = processes.map(({ times }) => median(times.map(time => time[key])) * MICROSECONDS_PER_MS / operations);
  return { median: median(medians), low: Math.min(...medians), high: Math.max(...medians) };
}

function collect(options) {
  const noSamples = () => Object.fromEntries(RUNTIMES.map(runtime => [runtime, []]));
  const samples = new Map(options.workloads.map(({ name }) => [name, noSamples()]));
  const request = { workloads: options.workloads.map(({ name }) => name), rounds: options.rounds, warmups: WARMUPS };
  for (let pair = 0; pair < options.processes; pair += 1) {
    for (const runtime of pair % 2 ? RUNTIMES.toReversed() : RUNTIMES) {
      for (const result of runWorker(options.host, runtime, request)) samples.get(result.name)[runtime].push(result);
    }
  }
  return options.workloads.map(({ name, unit, operations }) => {
    const row = { name, unit };
    for (const runtime of RUNTIMES) {
      const processes = samples.get(name)[runtime];
      const failed = processes.find(({ error }) => error);
      row[runtime] = failed ? { error: failed.error }
        : { calls: summarize(processes, 'callMs', operations), total: summarize(processes, 'totalMs', operations) };
    }
    return row;
  });
}

const number = value => value.toFixed(value < 10 ? 2 : value < 1000 ? 1 : 0);
const range = ({ median: middle, low, high }) => `${number(middle)} (${number(low)}-${number(high)})`;

function printTable(rows) {
  const lines = [['work', 'one operation', 'C calls', 'JS calls', 'JS/C', 'C total', 'JS total', 'JS/C']];
  for (const { name, unit, c, js } of rows) {
    if (c.error || js.error) continue;
    lines.push([name, unit, range(c.calls), range(js.calls), number(js.calls.median / c.calls.median),
      range(c.total), range(js.total), number(js.total.median / c.total.median)]);
  }
  const widths = lines[0].map((_, column) => Math.max(...lines.map(line => line[column].length)));
  for (const line of lines) console.log(line.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd());
  for (const { name, c, js } of rows) {
    if (c.error) console.log(`${name}: C could not run it: ${c.error}`);
    if (js.error) console.log(`${name}: JavaScript could not run it: ${js.error}`);
  }
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const hosts = Object.fromEntries(
    RUNTIMES.map(runtime => [runtime, requireRuntime(options.host, runtime, child => child.stderr.trim())]));
  const loadBefore = loadavg()[0];
  const rows = collect(options);
  const loadAfter = loadavg()[0];
  for (const runtime of RUNTIMES) console.log(runtimeHeading(hosts[runtime]));
  console.log(`${options.host}, ${options.processes} processes of each, ${options.rounds} rounds in each; `
    + `load ${loadBefore.toFixed(1)} before, ${loadAfter.toFixed(1)} after`);
  console.log('Microseconds per operation: median of the processes (fastest-slowest). "calls" is time inside WebGPU calls; '
    + '"total" is until the result was ready.\n');
  printTable(rows);
  const { host, processes, rounds } = options;
  if (options.json) {
    writeFileSync(options.json, `${JSON.stringify({ hosts, loadBefore, loadAfter, host, processes, rounds, rows }, null, 2)}\n`);
  }
}

main();
