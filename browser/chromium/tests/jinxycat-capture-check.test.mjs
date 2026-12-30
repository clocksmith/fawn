import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { encodePcm24 } from '../jinxycat/experiments/waveform/calibration/check.mjs';
import { parseWavBuffer } from '../jinxycat/experiments/waveform/calibration/consent_validator.mjs';

const CHECK = fileURLToPath(new URL('../jinxycat/experiments/waveform/calibration/check.mjs', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jinxycat-check-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = name => path.join(dir, name);
function check(...args) {
  const r = spawnSync(process.execPath, [CHECK, ...args], { encoding: 'utf8' });
  return { code: r.status, err: r.stderr, out: r.stdout ? JSON.parse(r.stdout) : null };
}
const read = name => parseWavBuffer(fs.readFileSync(at(name))).channelsData[0];
const save = (name, ...channels) => (fs.writeFileSync(at(name), encodePcm24(channels)), at(name));
function noise(n, amp, seed) {
  return Float32Array.from({ length: n }, () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 31 - 1) * amp);
}
// Place a signal in a longer noisy recording that began before playback did.
function record(signal, offset, gain, seed, stretch = 1) {
  const out = noise(signal.length + 60000, 0.0005, seed);
  for (let i = 0; i < signal.length * stretch - 1; i++) {
    const x = i / stretch, j = Math.floor(x);
    out[i + offset] += gain * (signal[j] + (x - j) * ((signal[j + 1] ?? 0) - signal[j]));
  }
  return out;
}

test('stimulus files are 48 kHz, and the stop tone continues past its marker', () => {
  const made = check('stimulus', at('.'));
  assert.equal(made.code, 0, made.err);
  assert.deepEqual(made.out.files.map(f => f.file), ['chirps.wav', 'stop-marker.wav', 'stop-tone.wav']);
  const tone = read('stop-tone.wav');
  assert.ok(tone.subarray(-480).some(v => Math.abs(v) > 0.2));
  assert.equal(check('stimulus', at('.')).code, 2); // never overwrites
});

test('chirps measures delay between channels whatever the recording start and clock drift', () => {
  const chirps = read('chirps.wav');
  fs.writeFileSync(at('ts.json'), JSON.stringify([0, 1, 2].map(t => ({ contextTime: t, performanceTime: 1000 * t + 7 }))));
  for (const [offset, stretch] of [[31234, 1], [777, 1.0001]]) {
    const wav = save('loop.wav', record(chirps, offset, 1, 1, stretch), record(chirps, offset + 1056, -0.4, 2, stretch));
    const r = check('chirps', wav, '--timestamps', at('ts.json'));
    assert.equal(r.code, 0, JSON.stringify(r.out?.errors ?? r.err));
    assert.ok(Math.abs(r.out.lSysMs.p50 - 22) < 0.05, `p50 ${r.out.lSysMs.p50}`);
  }
  assert.equal(check('chirps', at('loop.wav')).code, 1); // timestamps stay mandatory
  const swapped = check('chirps', at('loop.wav'), '--timestamps', at('ts.json'), '--reference', '1', '--return', '0');
  assert.equal(swapped.code, 1);
  const silent = check('chirps', save('silent.wav', noise(96000, 0.001, 3), noise(96000, 0.001, 4)), '--timestamps', at('ts.json'));
  assert.match(silent.out.errors[0], /no chirp in the reference/);
});

test('stop times the output against the recorded marker', () => {
  const marker = record(read('stop-marker.wav'), 20000, 1, 5), tone = read('stop-tone.wav');
  const cut = ms => record(tone.map((v, i) => i < 96000 + ms * 48 ? v : 0), 20000, 1, 6);
  const pass = check('stop', save('stop.wav', marker, cut(22)));
  assert.equal(pass.code, 0, JSON.stringify(pass.out?.errors ?? pass.err));
  assert.ok(Math.abs(pass.out.decay.minus40dB.ms - 22) < 0.5, `${pass.out.decay.minus40dB.ms}`);
  assert.equal(check('stop', save('late.wav', marker, cut(36))).code, 1);
  assert.equal(check('stop', save('never.wav', marker, record(tone, 20000, 1, 7))).code, 1);
});

test('recording needs a completed consent file and at least 15 minutes', () => {
  save('raw_48k.wav', noise(96000, 0.003, 8));
  const template = check('consent-template', at('raw_48k.wav'));
  assert.equal(template.code, 0, template.err);
  fs.writeFileSync(at('consent.json'), JSON.stringify(template.out));
  const blank = check('recording', at('consent.json'));
  assert.equal(blank.code, 1);
  assert.ok(blank.out.errors.some(e => e.includes('speaker_alias')));
  Object.assign(template.out, {
    session_id: 's1', speaker_alias: 'speaker-a', consent_timestamp_iso: '2026-01-01T00:00:00Z',
    consent_scope: ['local_offline_eval'], no_redistribution: true,
    audio_interface: { name: 'Interface', driver: 'CoreAudio', sample_rate_hz: 48000, buffer_frames: 64 },
    headphones: { model: 'Model', type: 'wired_closed_back' }, microphone: { model: 'Model', type: 'condenser' },
  });
  fs.writeFileSync(at('consent.json'), JSON.stringify(template.out));
  const short = check('recording', at('consent.json'));
  assert.deepEqual(short.out.errors, ['WAV duration 2.000s < minDurationS 900s']);
});

test('settings and usage errors report distinct exit codes', () => {
  const raw = { sampleRate: 48000, channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  fs.writeFileSync(at('settings.json'), JSON.stringify(raw));
  assert.equal(check('settings', at('settings.json')).code, 0);
  fs.writeFileSync(at('settings.json'), JSON.stringify({ ...raw, echoCancellation: true }));
  assert.equal(check('settings', at('settings.json')).code, 1);
  assert.equal(check('nonsense', 'x').code, 2);
  assert.equal(check('stop', at('raw_48k.wav')).code, 2);
});
