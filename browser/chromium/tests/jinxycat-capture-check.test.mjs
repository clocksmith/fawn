import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkChirps, checkStop, encodePcm24, stopInput } from '../jinxycat/experiments/waveform/calibration/check.mjs';
import { generateAbandonStimulus } from '../jinxycat/experiments/waveform/calibration/abandon_pulse.mjs';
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
function record(signal, offset, gain, seed, stretch = 1, floor = 0.0005) {
  const out = noise(signal.length + 60000, floor, seed);
  for (let i = 0; i < signal.length * stretch - 1; i++) {
    const x = i / stretch, j = Math.floor(x);
    out[i + offset] += gain * (signal[j] + (x - j) * ((signal[j + 1] ?? 0) - signal[j]));
  }
  return out;
}

// What an app would play if it never stopped: 440 Hz, two seconds before the marker and long after.
const TONE = generateAbandonStimulus({ preDurationS: 2, postDurationS: 4, cutToneAtAbandon: false }).toneChannel;

test('stimulus files are 48 kHz, and the stop input goes quiet after its marker', () => {
  const made = check('stimulus', at('.'));
  assert.equal(made.code, 0, made.err);
  assert.deepEqual(made.out.files.map(f => f.file), ['chirps.wav', 'stop-input.wav']);
  const input = read('stop-input.wav');
  assert.ok(input.subarray(95000, 96000).some(v => Math.abs(v) > 0.2) && input.subarray(96096).every(v => v === 0));
  const odd = parseWavBuffer(encodePcm24([Float32Array.of(0.5, -0.5, 0.25)])); // 9 data bytes and a pad
  assert.deepEqual([odd.ok, odd.frameCount], [true, 3]);
  assert.equal(check('stimulus', at('.')).code, 2); // never overwrites
});

test('chirps measures delay between channels whatever the recording start and clock drift', () => {
  const chirps = read('chirps.wav');
  fs.writeFileSync(at('ts.json'), JSON.stringify([0, 3, 7].map(t => ({ contextTime: t, performanceTime: 1000 * t + 7 }))));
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

const STAMPS = [0, 3, 7].map(t => ({ contextTime: t, performanceTime: 1000 * t }));
const mix = (a, b) => a.map((v, i) => v + b[i]);

test('chirps rejects a return that did not come through the app', () => {
  const chirps = read('chirps.wav'), reference = record(chirps, 9000, 1, 11);
  const crosstalk = record(chirps, 9000, 0.001, 12);
  for (const returned of [reference, record(chirps, 9000, 0.01, 13), mix(crosstalk, record(chirps, 9000 + 9600, 1, 14))]) {
    const r = checkChirps(reference, returned, STAMPS);
    assert.equal(r.ok, false);
    assert.ok(r.errors.some(e => e.includes('faster than the app')), r.errors.join('; '));
  }
});

test('chirps rejects a delayed leak that hides later output, and reports the return level', () => {
  const chirps = read('chirps.wav'), FLOOR = 0.00005; // quiet enough for the leak to be measurable
  const reference = record(chirps, 9000, 0.1, 31, 1, FLOOR);
  const leak = lag => record(chirps, 9000 + lag, 0.0001, 32, 1, FLOOR / 10);
  for (const lag of [150, 240]) for (const ms of [200, 450]) {
    const r = checkChirps(reference, mix(leak(lag), record(chirps, 9000 + ms * 48, 0.1, 33, 1, FLOOR)), STAMPS);
    assert.equal(r.chirpsValid, 25);
    assert.match(r.errors.join(), /louder return follows/, `${lag} ${ms}`);
  }
  const quiet = checkChirps(reference, record(chirps, 9000 + 1056, 0.01, 34, 1, FLOOR), STAMPS);
  assert.equal(quiet.ok, true, quiet.errors.join('; '));
  assert.ok(Math.abs(quiet.returnLevelDb + 20) < 0.5, `${quiet.returnLevelDb}`);
});

test('leading digital silence is allowed only before the signal', () => {
  const pad = (x, n) => x.map((v, i) => i < n ? 0 : v);
  const chirps = read('chirps.wav'), start = 20000 + 4800;
  const reference = record(chirps, 20000, 1, 35), returned = record(chirps, 21056, 0.5, 36);
  assert.equal(checkChirps(pad(reference, 9600), pad(returned, 9600), STAMPS).ok, true);
  assert.match(checkChirps(reference, pad(returned, start), STAMPS).errors.join(), /runs into the signal/);
  const marker = record(read('stop-input.wav'), 20000, 1, 37);
  const tone = record(TONE.subarray(0, 96000 + 960), 20000, 1, 38);
  const output = noise(marker.length, 0.0005, 39);
  output.set(tone.subarray(0, 116960));
  assert.equal(checkStop(pad(marker, 9600), pad(output, 9600)).ok, true);
  assert.equal(checkStop(pad(marker, 115000), output).ok, false);
});

test('chirps needs timestamps from the whole playback and finite samples', () => {
  const chirps = read('chirps.wav'), reference = record(chirps, 9000, 1, 15), returned = record(chirps, 10056, 0.5, 16);
  assert.equal(checkChirps(reference, returned, STAMPS).ok, true);
  const brief = checkChirps(reference, returned, STAMPS.map(t => ({ contextTime: t.contextTime / 1e6, performanceTime: t.performanceTime / 1e6 })));
  assert.match(brief.errors.join(), /timestamps must span/);
  reference[9000 + 6000] = NaN;
  assert.match(checkChirps(reference, returned, STAMPS).errors.join(), /non-finite/);
});

test('chirps accepts an interrupted first playback and a quiet reference with DC offset', () => {
  const chirps = read('chirps.wav'), n = chirps.length + 120000;
  const twice = delay => {
    const out = noise(n, 0.00001, 17 + delay).map(v => v + 0.002);
    for (let i = 0; i < 30000; i++) out[i + 5000 + delay] += 0.01 * chirps[i];
    for (let i = 0; i < chirps.length; i++) out[i + 70000 + delay] += 0.01 * chirps[i];
    return out;
  };
  const returned = twice(1056).map(v => (v - 0.002) * 50);
  const r = checkChirps(twice(0), returned, STAMPS);
  assert.equal(r.ok, true, r.errors.join('; '));
  assert.ok(Math.abs(r.lSysMs.p50 - 22) < 0.05);
  const partial = checkChirps(twice(0).subarray(0, 60000), returned.subarray(0, 60000), STAMPS);
  assert.match(partial.errors.join(), /no complete chirp train/);
});

test('stop rejects dropouts, trimmed files and a replayed pair', () => {
  const marker = record(read('stop-input.wav'), 20000, 1, 21), at0 = 20000 + 96000;
  const file = TONE.subarray(0, 3 * 48000), tone = record(file, 20000, 1, 22);
  const zeroed = x => x.map((v, i) => i < at0 + 480 ? v : 0);
  assert.match(checkStop(zeroed(marker), zeroed(tone)).errors.join(), /digital-zero gap/);
  const resumes = record(file.map((v, i) => i >= 96000 + 240 && i < 96000 + 2160 ? 0 : v), 20000, 1, 23);
  const cut = at0 + 42 * 48;
  assert.match(checkStop(marker.subarray(0, cut), resumes.subarray(0, cut)).errors.join(), /after the marker/);
  for (const earlyMs of [0, 975, 985, 995]) {
    const replay = record(TONE.subarray(earlyMs * 48, earlyMs * 48 + 3 * 48000), 20000, 1, 24);
    assert.equal(checkStop(marker, replay).ok, false, `${earlyMs}`);
  }
});

// The rig page's log. The tone starts one second before the marker and is silent stopMs after it.
const TONE_AT = 48000; // in the played file, whose marker is at 96000
const runLog = (stopMs, { route = 'silence', reason = 'silence', ...rest } = {}) => ({
  schema: 'jinxycat.calibration-run/v1', sampleRate: 48000, route,
  events: [{ type: 'tone', frame: 200000 }, { type: 'cue', frame: 248048 },
    { type: 'stop', reason, frame: 248240, silentFrame: 248000 + Math.round((stopMs + 1.33) * 48) }], ...rest,
});
const tonePlay = stopMs => TONE.subarray(0, 3 * 48000).map((v, i) => i >= TONE_AT && i < 96000 + stopMs * 48 ? v : 0);

test('stop needs a log that explains the recording, and a leaked input cannot pass', () => {
  const input = read('stop-input.wav'), marker = record(input, 20000, 1, 41);
  const output = record(tonePlay(22), 20000, 1, 42);
  const errors = (run, out = output) => checkStop(marker, out, run).errors.join();
  assert.equal(errors(runLog(22)), '');
  assert.equal(errors(runLog(22, { reason: 'mismatch' })), '');
  assert.equal(errors(runLog(22, { route: 'off', reason: 'off' })), '');
  assert.match(errors(runLog(22, { route: 'control' })), /control run/);
  assert.match(errors(runLog(22, { route: 'banana' })), /unknown route/);
  assert.match(errors(runLog(22, { route: 'off' })), /on the 'off' route/);
  assert.match(errors(runLog(22, { reason: null })), /stopped for 'null'/);
  assert.match(errors(runLog(22, { sampleRate: 44100 })), /not from the rig/);
  assert.match(errors(runLog(-10)), /out of order/);
  const { events } = runLog(22);
  assert.match(errors(runLog(22, { events: [] })), /not 0, 0 and 0/);
  assert.match(errors(runLog(22, { events: [events[2], ...events] })), /and 2/);
  assert.match(errors(runLog(19)), /ms longer than the app played/); // another run's log, or sound that outlasts the app
  assert.match(errors({}), /not from the rig/);
  assert.match(errors(runLog(22), record(TONE.subarray(0, 3 * 48000), 0, 1, 44)), /./);
  assert.equal(checkStop(marker, record(input, 20000, 1, 43), runLog(22)).ok, false);
});

test('pulling the cable cannot make a slow path pass', () => {
  const marker = record(read('stop-input.wav'), 20000, 1, 45);
  for (const pathMs of [25, 60]) {
    // The app went silent 20 ms after its input did, and everything arrives pathMs late.
    for (let pullMs = 10; pullMs <= 31; pullMs += 3) {
      const heard = tonePlay(20 + pathMs).map((v, i) => i < TONE_AT + pathMs * 48 || i >= 96000 + pullMs * 48 ? 0 : v);
      const result = checkStop(marker, record(heard, 20000, 1, 46), runLog(20));
      assert.equal(result.ok, false, `${pathMs} ${pullMs}`);
      // A click or burst before the tone must not pass as its start and hide the early end.
      const lost = 20 + pathMs - pullMs;
      for (const burstMs of [1, 4]) {
        const from = 20000 + TONE_AT + Math.round((pathMs - lost) * 48), clicked = record(heard, 20000, 1, 47);
        if (lost < burstMs + 3) continue;
        for (let i = 0; i < burstMs * 48; i++) clicked[from + i] = i % 8 < 4 ? 0.5 : -0.5;
        assert.equal(checkStop(marker, clicked, runLog(20)).ok, false, `${pathMs} ${pullMs} ${burstMs}`);
      }
      assert.match(result.errors.join(), /shorter than the app played/);
      assert.ok(Math.abs(result.appStop.stopMs - 20 - pathMs) < 0.2, `${result.appStop.stopMs}`);
    }
  }
});

test('stop times the output against the recorded marker', () => {
  const marker = record(read('stop-input.wav'), 20000, 1, 5), tone = TONE.subarray(0, 3 * 48000);
  const cut = ms => record(tonePlay(ms), 20000, 1, 6);
  const log = ms => (fs.writeFileSync(at('run.json'), JSON.stringify(runLog(ms))), at('run.json'));
  assert.equal(check('stop', save('stop.wav', marker, cut(22))).code, 2); // the run log is mandatory
  const pass = check('stop', save('stop.wav', marker, cut(22)), '--run', log(22));
  assert.equal(pass.code, 0, JSON.stringify(pass.out?.errors ?? pass.err));
  assert.ok(Math.abs(pass.out.decay.minus40dB.ms - 22) < 0.5, `${pass.out.decay.minus40dB.ms}`);
  assert.equal(check('stop', save('late.wav', marker, cut(36)), '--run', log(36)).code, 1);
  assert.equal(check('stop', save('never.wav', marker, record(tone, 20000, 1, 7)), '--run', log(22)).code, 1);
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
