#!/usr/bin/env node
// Runs the comparison that contract.json freezes and applies its rule.
// usage: compare.mjs --workspace DIR --doe DIR --library FILE --out DIR [--dxc FILE] [--application NAME]... [--blocks N]
// --dxc is the DirectX compiler for Doe's JavaScript runtime on Windows.
// --application and --blocks are for trials; a run with either is marked as one.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg, tmpdir, totalmem } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { describe } from './platform.mjs';
import { judge, largestDifference, pairedRatio } from './statistics.mjs';

const text = { type: 'string' };
const { values: options } = parseArgs({
  options: { workspace: text, doe: text, library: text, dxc: text, out: text, blocks: text, application: { type: 'string', multiple: true } },
});
const contract = JSON.parse(readFileSync(new URL('./contract.json', import.meta.url)));
const applications = contract.applications.filter(({ name }) => options.application?.includes(name) ?? true)
  .map(application => ({ ...application, blocks: Number(options.blocks ?? application.blocks) }));
const isTrial = options.blocks !== undefined || applications.length !== contract.applications.length;
const RUNNER = fileURLToPath(new URL('./run-application.mjs', import.meta.url));
const run = (...command) => execFileSync(command[0], command.slice(1), { encoding: 'utf8' }).trim();
const sha256 = data => createHash('sha256').update(data).digest('hex');

/** One digest for a file, or for every file below a folder with its relative name. */
function digest(path) {
  if (statSync(path).isFile()) return sha256(readFileSync(path));
  const files = readdirSync(path, { recursive: true }).filter(name => statSync(join(path, name)).isFile()).map(name => name.replaceAll(sep, '/')).sort();
  return sha256(files.map(name => `${sha256(readFileSync(join(path, name)))}  ${name}\n`).join(''));
}

/** Throws unless the workspace holds exactly the inputs of the contract. */
function checkInputs() {
  const { files, repository, packages } = contract.inputs;
  for (const { path, sha256: expected } of files) {
    const found = digest(join(options.workspace, path));
    if (found !== expected) throw new Error(`${path} is ${found}, not ${expected}`);
  }
  const source = join(options.workspace, repository.path);
  if (run('git', '-C', source, 'rev-parse', 'HEAD') !== repository.commit || run('git', '-C', source, 'status', '--porcelain'))
    throw new Error(`${repository.path} is not a clean ${repository.commit}`);
  for (const [name, version] of Object.entries(packages)) {
    const found = JSON.parse(readFileSync(join(options.workspace, name, 'package.json'))).version;
    if (found !== version) throw new Error(`${name} is ${found}, not ${version}`);
  }
}

function describeMachine() {
  return { chip: cpus()[0].model.trim(), memoryBytes: totalmem(), node: process.version, ...describe() };
}

/** Runs one process. A failure comes back as `{ error }`, so that no process is dropped silently. */
function runProcess(application, provider, { warm, samples }, output) {
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(DOE|DAWN|NODE)_/.test(name)));
  const { stdout, stderr, status, signal } = spawnSync(process.execPath, [
    RUNNER, application, provider, '--workspace', options.workspace, '--doe', options.doe, '--library', options.library, ...options.dxc ? ['--dxc', options.dxc] : [],
    '--warm', String(warm), '--samples', String(samples), ...output ? ['--output', output] : [],
  ], { encoding: 'utf8', env: environment, maxBuffer: 1 << 28 });
  const line = stdout.split('\n').findLast(candidate => candidate.startsWith('{"application"'));
  if (status === 0 && line) return JSON.parse(line);
  const reason = stderr.split('\n').find(candidate => /Error/.test(candidate)) ?? 'no result';
  return { application, provider, error: `status ${status}, signal ${signal}: ${reason.replaceAll(homedir(), '~').slice(0, 300)}` };
}

/** Compares a short run of each candidate with Dawn's. Returns the largest relative difference by candidate. */
function checkOutputs({ name, check, providers }) {
  const outputs = {}, differences = {};
  for (const provider of ['dawn', ...providers]) {
    const file = join(tmpdir(), `metal-applications-${process.pid}-${provider}.bin`);
    const result = runProcess(name, provider, check, file);
    record({ phase: 'output', ...result, samples: undefined });
    if (result.error) { differences[provider] = null; continue; }
    const bytes = readFileSync(file);
    outputs[provider] = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    if (provider !== 'dawn') differences[provider] = outputs.dawn ? largestDifference(outputs[provider], outputs.dawn) : null;
  }
  return differences;
}

/** Every arm once per block. The order rotates, and reverses in every second block. */
function measure({ name, blocks, warm, samples, providers }) {
  const arms = [['dawn', 'dawn'], ['dawn again', 'dawn'], ...providers.map(provider => [provider, provider])];
  const results = Object.fromEntries(arms.map(([arm]) => [arm, []]));
  for (let block = 0; block < blocks; ++block) {
    const at = block % arms.length, order = [...arms.slice(at), ...arms.slice(0, at)];
    if (block % 2) order.reverse();
    for (const [arm, provider] of order) {
      const load = loadavg()[0], result = runProcess(name, provider, { warm, samples });
      record({ phase: 'measure', block, arm, load, ...result });
      results[arm].push(result);
    }
  }
  return results;
}

function summarize({ name, role, blocks, check, providers }, results, differences) {
  const failed = Object.values(results).flat().filter(result => result.error).length;
  const summary = { application: name, role, blocks, failedProcesses: failed, arms: {}, candidates: {} };
  if (failed) return { ...summary, verdict: 'failed processes: no comparison' };
  const values = (arm, key) => results[arm].map(result => result[key]);
  const average = list => list.reduce((a, b) => a + b) / list.length;
  for (const arm of Object.keys(results))
    summary.arms[arm] = Object.fromEntries(['mean', 'p50', 'p95', 'firstMs', 'cpuMs', 'peakBytes'].map(key => [key, average(values(arm, key))]));
  summary.noise = pairedRatio(values('dawn', 'mean'), values('dawn again', 'mean'));
  for (const provider of providers) {
    const ratio = (key, from, to) => pairedRatio(values(from, key), values(to, key));
    const difference = differences[provider], measured = {
      speedup: ratio('mean', 'dawn', provider), median: ratio('p50', 'dawn', provider), tail: ratio('p95', provider, 'dawn'), memory: ratio('peakBytes', provider, 'dawn'),
      first: ratio('firstMs', provider, 'dawn'), cpu: ratio('cpuMs', provider, 'dawn'),
    };
    const correct = difference !== null && difference <= check.tolerance;
    summary.candidates[provider] = {
      ...measured, outputDifference: difference, sameOutput: values(provider, 'output').every((hash, i) => hash === values('dawn', 'output')[i]),
      verdict: judge({ ...measured, noise: summary.noise, correct }, contract.rule),
    };
  }
  return summary;
}

const interval = ({ ratio, low, high }) => `${ratio.toFixed(3)} (${low.toFixed(3)} to ${high.toFixed(3)})`;
function table(summaries) {
  const rows = [
    '| Application | Runtime | Mean ms | Dawn mean ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Verdict |',
    '| --- | --- | ---: | ---: | --- | --- | --- | --- |',
  ];
  for (const { application, arms, candidates, verdict } of summaries) {
    if (verdict) rows.push(`| ${application} | | | | | | | ${verdict} |`);
    for (const [provider, c] of Object.entries(candidates)) rows.push(`| ${[
      application, provider === 'doe' ? 'C' : 'JavaScript', arms[provider].mean.toFixed(2), arms.dawn.mean.toFixed(2),
      interval(c.speedup), interval(c.tail), interval(c.memory), c.verdict,
    ].join(' | ')} |`);
  }
  return rows.join('\n');
}

checkInputs();
mkdirSync(options.out, { recursive: true });
const processes = join(options.out, 'processes.jsonl');
writeFileSync(processes, '', { flag: 'wx' });
const record = result => appendFileSync(processes, `${JSON.stringify(result)}\n`);
const doe = resolve(options.doe), source = {
  commit: run('git', '-C', doe, 'rev-parse', 'HEAD'), changedFiles: run('git', '-C', doe, 'status', '--porcelain').split('\n').filter(Boolean).length,
};
const started = new Date().toISOString(), machine = describeMachine(), summaries = [];
for (const application of applications) {
  const differences = checkOutputs(application);
  summaries.push(summarize(application, measure(application), differences));
  writeFileSync(join(options.out, 'summary.json'), `${JSON.stringify({
    contract: contract.id, contractSha256: digest(fileURLToPath(new URL('./contract.json', import.meta.url))),
    trial: isTrial, started, finished: new Date().toISOString(), source, machine, applications: summaries,
  }, null, 2)}\n`);
  console.log(`${table(summaries.slice(-1))}\nnoise ${interval(summaries.at(-1).noise ?? { ratio: NaN, low: NaN, high: NaN })}\n`);
}
console.log(table(summaries));
