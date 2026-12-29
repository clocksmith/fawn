import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DELAYS, BLOCK, RATE } from '../jinxycat/experiments/waveform/samples.mjs';

const cli = fileURLToPath(new URL('../jinxycat/experiments/waveform/digital.mjs', import.meta.url));
function run(delay, input, ...args) {
  const result = spawnSync(process.execPath, [cli, delay, ...args], { input });
  assert.equal(result.status, 0, result.stderr.toString());
  return { out: result.stdout, report: JSON.parse(result.stderr) };
}
const pcm = Buffer.alloc(RATE * 2 + 38);
for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(12000 * Math.sin(i * 0.07 + 1e-7 * i * i)), i * 2);
for (const lead of DELAYS) {
  test('digital PCM output aligns with its later target at ' + lead + ' ms', () => {
    const { out, report } = run(lead, pcm);
    const start = 13 * BLOCK + lead * RATE / 1000;
    assert.equal(report.firstTargetSample, start);
    assert.equal(report.scoredSamples, RATE - start);
    assert.equal(report.trailingInputSamples, 19);
    const prefix = run(lead, pcm.subarray(0, RATE));
    assert.deepEqual(prefix.out, out.subarray(0, prefix.out.length));
    assert.equal(prefix.out.length, 2 * (RATE / 2 - 12 * BLOCK));
    let err = 0, power = 0;
    for (let i = 0; i < report.scoredSamples; i++) {
      const target = pcm.readInt16LE((start + i) * 2);
      err += (out.readInt16LE(i * 2) - target) ** 2;
      power += target ** 2;
    }
    assert.equal(report.relativeMSE, err / power);
  });
}

test('a requested candidate cannot fall back silently to the baseline', () => {
  const empty = fileURLToPath(new URL('../jinxycat/experiments/waveform/pcm.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [cli, 10, empty], { input: pcm });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr.toString(), /must export predict/);
  assert.equal(result.stdout.length, 0);
});

test('a candidate sees only the last 64 ms at each cutoff and emits aligned PCM', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jinxycat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'predict.mjs');
  writeFileSync(path, `export function predict(x, ms) {
    if (ms !== 10 || x.length !== 1024 || x.buffer.byteLength !== 4096) throw Error('unexpected input');
    return x.slice(-80);
  }`);
  const { out, report } = run(10, pcm, path);
  assert.deepEqual(out, pcm.subarray(12 * BLOCK * 2, RATE * 2));
  assert.equal(report.firstTargetSample, 15 * BLOCK);
  writeFileSync(path, 'export function predict() { return new Float32Array(80).fill(NaN); }');
  const result = spawnSync(process.execPath, [cli, 10, path], { input: pcm });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr.toString(), /normalized PCM/);
  assert.equal(result.stdout.length, 0);
});

test('matched-window scores include silence and reject targets outside the sentence', t => {
  const dir = mkdtempSync(join(tmpdir(), 'jinxycat-score-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, value) => writeFileSync(join(dir, name), JSON.stringify(value));
  mkdirSync(join(dir, 'segments'));
  save('split.json', { train: [], dev: ['example'] });
  const index = {}, ranges = {};
  for (let i = 0; i < 4; i++) {
    const key = 'example.Headset-' + i;
    index[key] = { speaker: String(i), segments: [[0, 1]] };
    ranges[key] = [[0, RATE * 0.7]];
    const samples = Buffer.alloc(RATE * 2);
    if (i) samples.fill(Buffer.from([0, 32]));
    writeFileSync(join(dir, 'segments', key + '.s16'), samples);
  }
  save('segments.json', index);
  save('mask.json', { ranges });
  const evaluate = fileURLToPath(new URL('../jinxycat/experiments/waveform/evaluate.mjs', import.meta.url));
  writeFileSync(join(dir, 'step.mjs'), `export function createPredictor(ms) {
    let ticks = 0;
    return { step(frame) {
      if (ms !== 250 || frame.length !== 80 || frame.buffer.byteLength !== 320) throw Error('Unsafe frame');
      ticks++;
      return ticks >= 62 ? frame : new Float32Array(80);
    }};
  }`);
  const incremental = spawnSync(process.execPath, [evaluate, 'mask.json', 'step.mjs', '1', '250'], {
    cwd: dir, env: { ...process.env, AMI: dir }
  });
  assert.equal(incremental.status, 0, incremental.stderr.toString());
  assert.equal(JSON.parse(incremental.stdout).results[0].p50, 100);
  const stream = run(250, pcm, join(dir,'step.mjs'));
  assert.deepEqual(stream.out.subarray(0,49*160),Buffer.alloc(49*160));
  assert.deepEqual(stream.out.subarray(49*160),pcm.subarray(61*160,RATE*2));
  for (const value of ['0', 'past.at(-1)', '-past.at(-1)']) {
    writeFileSync(join(dir, 'test.mjs'), `export function predict(past) {
      if (past.buffer.byteLength !== 4096) throw Error('unexpected context');
      return new Float32Array(80).fill(${value});
    }`);
    const result = spawnSync(process.execPath, [evaluate, 'mask.json', 'test.mjs', '1', '250'], {
      cwd: dir, env: { ...process.env, AMI: dir }
    });
    assert.equal(result.status, 0, result.stderr.toString());
    const { scored, excluded, quiet, results: [row] } = JSON.parse(result.stdout);
    assert.deepEqual([scored, excluded, quiet], [3, 12, 1]);
    const expected = value === '0' ? 0 : value.startsWith('-') ? -300 : 100;
    assert.equal(row.p50, expected);
    assert.equal(row.pcm16P50, expected);
    assert.equal(row.silentWindows, value === '0' ? 3 : 0);
    assert.equal(row.meetsPct, expected === 100 ? 100 : 0);
  }
});
