import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DELAYS, BLOCK, RATE } from '../jinxycat/experiments/waveform/samples.mjs';

const cli = fileURLToPath(new URL('../jinxycat/experiments/waveform/digital.mjs', import.meta.url));
function run(delay, input) {
  const result = spawnSync(process.execPath, [cli, delay], { input });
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
