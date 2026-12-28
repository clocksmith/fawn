#!/usr/bin/env node
// Offline only. Compare matched diagnostic processes without scoring them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './observe.mjs';
import { summarize } from './timestamps.mjs';

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const signature = (events, hash) => sha256(JSON.stringify(events.filter(e => e.kind === 'dispatch')
  .map(e => [e.label, e.entry, e.grid, e[hash]])));

export function readRun(directory) {
  const run = JSON.parse(readFileSync(join(directory, 'run.json')));
  if (run.error) throw new Error(`${directory} failed. ${run.error}`);
  const bytes = readFileSync(join(directory, 'output.bin'));
  assert.equal(bytes.length, 8 * 128 * 384 * 4);
  assert.equal(sha256(bytes), run.output, 'output digest mismatch');
  assert.equal(run.qualified, false);
  assert.ok(['plain', 'log', 'gpu'].includes(run.mode));
  assert.ok(['dawn', 'doe', 'doe-js'].includes(run.provider));
  assert.ok(['base', 'no-subgroups', 'scalar-tiles'].includes(run.variant));
  assert.equal(run.application, 'sentence-embedding');
  assert.ok(run.wallMs.length && run.wallMs.every(t => t > 0 && Number.isFinite(t)));
  assert.equal(run.meanMs, mean(run.wallMs));
  assert.equal(run.steps.length, run.mode === 'plain' ? 0 : run.wallMs.length);
  for (const step of run.steps) {
    assert.ok(step.events.some(e => e.kind === 'dispatch'));
    const dispatches = step.events.filter(e => e.kind === 'dispatch');
    assert.ok(dispatches.every(e => e.source && e.compiled && e.label && e.grid.length === 3));
    if (run.mode === 'gpu') {
      assert.equal(step.ticksNs.length, 4 * step.events.length - 2 * dispatches.length, 'missing timestamp data');
      const events = structuredClone(step.events);
      const gpu = summarize(events, step.ticksNs.map(BigInt));
      assert.deepEqual(step.events, events, 'raw timestamps disagree with the event log');
      assert.deepEqual(step.gpu, gpu, 'raw timestamps disagree with GPU totals');
    }
  }
  return run;
}

function summarizeGpu(steps) {
  const labels = new Map();
  let minTickDelta = Infinity;
  for (const step of steps) {
    const ticks = step.ticksNs.map(BigInt);
    for (let i = 1; i < ticks.length; i++) {
      const delta = Number(ticks[i] - ticks[i - 1]);
      if (delta > 0) minTickDelta = Math.min(minTickDelta, delta);
    }
    for (const { label, calls, ns } of step.gpu.byShader) {
      const item = labels.get(label) ?? { label, calls: 0, ms: 0 };
      item.calls += calls / steps.length;
      item.ms += ns / 1e6 / steps.length;
      labels.set(label, item);
    }
  }
  const time = fn => mean(steps.map(step => fn(step.gpu))) / 1e6;
  const operations = kind => {
    const events = steps.flatMap(s => s.events.filter(e => e.kind === kind));
    return { calls: events.length / steps.length, bytes: events.reduce((sum, e) => sum + e.bytes, 0) / steps.length };
  };
  return {
    smallestPositiveDeltaNs: Number.isFinite(minTickDelta) ? minTickDelta : null,
    spanMs: time(g => g.spanNs), dispatchMs: time(g => g.totalsNs.dispatch), clearMs: time(g => g.totalsNs.clear),
    copyMs: time(g => g.totalsNs.copy), residualMs: time(g => g.residualNs), gapsMs: time(g => g.gapsNs),
    overlapMs: time(g => g.overlapNs), zeroDurations: mean(steps.map(s => s.gpu.zeroDurations)),
    clears: operations('clear'), copies: operations('copy'),
    queueWrites: { hostMs: mean(steps.map(s => s.writes.hostMs)), calls: mean(steps.map(s => s.writes.calls)),
      bytes: mean(steps.map(s => s.writes.bytes)) },
    shaders: [...labels.values()],
  };
}

export function report(runs) {
  const base = runs.find(r => r.variant === 'base' && r.provider === 'dawn' && r.mode === 'plain');
  if (!base) throw new Error('include the plain Dawn baseline');
  const groups = new Map(), devices = new Map();
  for (const run of runs) {
    for (const field of ['machine', 'inputs', 'probe']) assert.deepEqual(run[field], base[field], `different ${field}`);
    assert.equal(run.wallMs.length, base.wallMs.length, 'different sample counts');
    assert.equal(run.warmMs.length, base.warmMs.length, 'different warmup counts');
    const identity = { library: run.library, dawnOptions: run.dawnOptions, adapter: run.adapters.find(a => a.enabled)?.info };
    assert.ok(identity.adapter, 'no active adapter');
    if (devices.has(run.provider)) assert.deepEqual(identity, devices.get(run.provider), 'provider or adapter changed');
    devices.set(run.provider, identity);
    const key = `${run.variant}/${run.provider}`;
    const group = groups.get(key) ?? {};
    if (group[run.mode]) throw new Error(`duplicate ${run.mode} for ${key}`);
    group[run.mode] = run;
    groups.set(key, group);
  }
  const rows = [];
  for (const [key, { plain, log, gpu }] of groups) {
    if (!plain || !gpu) throw new Error(`need both plain and gpu measurements for ${key}`);
    const traces = [...gpu.steps, ...(log?.steps ?? [])];
    const sources = new Set(traces.map(s => signature(s.events, 'source')));
    const compiled = new Set(traces.map(s => signature(s.events, 'compiled')));
    if (sources.size !== 1 || compiled.size !== 1) throw new Error(`dispatch sequence changed within ${key}`);
    const count = label => gpu.steps[0].events.filter(e => e.label === label).length;
    const control = groups.get(`base/${gpu.provider}`)?.plain;
    if (!control) throw new Error(`missing unmodified baseline for ${gpu.provider}`);
    rows.push({ provider: gpu.provider, variant: gpu.variant, sourceSequence: [...sources][0], compiledSequence: [...compiled][0],
      sameOutputAsDawn: plain.output === base.output, sameOutputAsBase: plain.output === control.output,
      probePreservedOutput: gpu.output === plain.output && (!log || log.output === plain.output),
      matMul: count('MatMul'), matMulSubgroup: count('MatMulSubgroup'),
      plainMs: plain.meanMs, logMs: log?.meanMs, instrumentedMs: gpu.meanMs,
      overheadMs: gpu.meanMs - plain.meanMs, deltaFromBaseMs: plain.meanMs - control.meanMs, gpu: summarizeGpu(gpu.steps) });
  }
  const sequences = variant => new Set(rows.filter(r => r.variant === variant).map(r => r.compiledSequence));
  const variants = new Set(rows.map(r => r.variant));
  const sameSequence = Object.fromEntries([...variants].map(v => [v, rows.filter(r => r.variant === v).length > 1 ?
    sequences(v).size === 1 : null]));
  return { qualified: false, machine: base.machine, dawnOptions: base.dawnOptions, samples: base.wallMs.length, sameSequence, rows };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = report(process.argv.slice(2).map(readRun));
  console.log(JSON.stringify(result, null, 2));
  if (result.rows.some(row => !row.probePreservedOutput || !row.sameOutputAsBase || !row.sameOutputAsDawn))
    process.exitCode = 1;
}
