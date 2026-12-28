// Drive the same stdin/stdout program as file mode. Never send the target early.
// node paced.mjs mask.json 250 1.2 [candidate.mjs]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { utterances } from './corpus.mjs';
import { RATE, BLOCK, PAST, DELAYS } from './samples.mjs';

const [mask, lead, rate = '1', candidate] = process.argv.slice(2);
const ms = Number(lead), speed = Number(rate);
assert.ok(DELAYS.includes(ms) && speed > 0 && speed <= 2);
const { ranges } = JSON.parse(readFileSync(mask));
const clips = new Map();
const length = RATE * 2;
for (const { key, speaker, start, samples } of utterances('dev')) {
  if (clips.has(speaker)) continue;
  const span = ranges[key].find(([a, b]) => Math.min(start + samples.length, b) - Math.max(start, a) >= length);
  if (!span) continue;
  const at = Math.max(start, span[0]) - start;
  clips.set(speaker, samples.slice(at, at + length));
}
// One second of silence between speakers flushes any predictor history.
const pcm = new Float32Array(clips.size * (length + RATE));
let cursor = 0;
for (const clip of clips.values()) {
  pcm.set(clip, cursor);
  cursor += length + RATE;
}
assert.ok(clips.size);
const raw = Buffer.alloc(2 * pcm.length);
for (let i = 0; i < pcm.length; i++) raw.writeInt16LE(pcm[i] * 32768, 2 * i);
const child = spawn(process.execPath, [fileURLToPath(new URL('./digital.mjs', import.meta.url)), lead,
  ...(candidate ? [candidate] : [])], { stdio: ['pipe', 'pipe', 'pipe'] });
const closed = once(child, 'close');
const hopMs = BLOCK * 1000 / RATE;
const first = Math.ceil(PAST / BLOCK) * BLOCK + ms * RATE / 1000;
const available = [], io = [], output = [], timely = [];
const deadline = setTimeout(() => child.kill(), 120000);
let report = '', sent = 0, bytes = 0, received = 0, contaminated = 0, origin;
child.stderr.on('data', chunk => { report += chunk; });
child.stdout.on('data', chunk => {
  const now = performance.now();
  output.push(chunk);
  bytes += chunk.length;
  while ((received + 1) * BLOCK * 2 <= bytes) {
    const target = first + received++ * BLOCK;
    if (target + BLOCK > pcm.length) continue;
    if (sent > target) contaminated++;
    // Nominal sample clock. Charge timer jitter, remaining worker initialization, queuing, IPC and prediction.
    const leadMs = target * 1000 / (RATE * speed) - (now - origin);
    available.push(leadMs);
    timely.push(leadMs > 0 && sent <= target);
    io.push(ms / speed - leadMs);
  }
});
try {
  origin = performance.now();
  for (let end = BLOCK; end <= pcm.length; end += BLOCK) {
    const due = origin + end * 1000 / (RATE * speed);
    while (performance.now() < due) await sleep(Math.max(1, due - performance.now()));
    if (child.exitCode !== null || child.signalCode) throw Error(report || 'Worker exited');
    sent = end;
    if (!child.stdin.write(raw.subarray(2 * (end - BLOCK), 2 * end))) await once(child.stdin, 'drain');
  }
  child.stdin.end();
  const [code] = await closed;
  assert.equal(code, 0, report);
  const stats = JSON.parse(report);
  assert.equal(available.length * BLOCK, stats.scoredSamples);
  const out = Buffer.concat(output);
  assert.equal(out.length, stats.emittedSamples * 2);
  let error = 0, energy = 0, deadlineError = 0;
  for (let i = 0; i < stats.scoredSamples; i++) {
    const actual = raw.readInt16LE((first + i) * 2);
    const predicted = out.readInt16LE(i * 2);
    error += (predicted - actual) ** 2;
    // A block unavailable before its target can contribute no anticipation.
    const inTime = timely[Math.floor(i / BLOCK)];
    deadlineError += ((inTime ? predicted : 0) - actual) ** 2;
    energy += actual ** 2;
  }
  assert.ok(energy && Math.abs(error / energy - stats.relativeMSE) < 1e-10);
  const q = (xs, p) => +xs.sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1].toFixed(3);
  console.log(JSON.stringify({ speakers: clips.size, speed, scoredBlocks: available.length, leadMsRequested: ms,
    availabilityP10ms: q(available, .1), availabilityP50ms: q(available, .5), processingP95ms: q(io, .95),
    lateBlocks: available.filter(t => t <= 0).length, targetSentBeforeReturn: contaminated,
    deadlineReductionPct: 100 * (1 - deadlineError / energy),
    overOneHop: io.filter(t => t > hopMs / speed).length, errorReductionPct: 100 * (1 - stats.relativeMSE) }));
} finally {
  clearTimeout(deadline);
  if (child.exitCode === null) child.kill();
}
