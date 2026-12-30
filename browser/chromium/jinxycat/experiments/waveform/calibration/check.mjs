#!/usr/bin/env node
// Write the test signals and check recorded WAV files against the calibration gates.
// Reads and writes files only. It never opens an audio device. See README.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { analyzeAbandonDecay, generateAbandonStimulus } from './abandon_pulse.mjs';
import { CONSENT_SCHEMA_VERSION, inspectWavContinuity, parseWavBuffer, validateRecordingPackage } from './consent_validator.mjs';
import { analyzeLoopbackChirps, generateChirpTrain } from './loopback_chirp.mjs';
import { validateRawTrackSettings } from './raw_constraints.mjs';

const RATE = 48000;
const MIN_ROOM_SECONDS = 15 * 60; // the consented room recording is 15 to 30 uncut minutes
const LOCATE_CORR = 0.9;          // the reference is a direct feed, so it must match closely
const DRIFT_SAMPLES = 240;        // 5 ms between the player's clock and the recorder's
const MIN_APP_LAG = 128;          // one audio render quantum. Anything faster is crosstalk or a copy
const MIN_AFTER_MARKER_S = 0.9;   // enough to catch a tone that comes back
const CARRIER_HZ = 360;           // not the app's 440 Hz, so a leak from input to output cannot pass as the app
const CARRIER_FADE_S = 0.02;
const BEFORE_MARKER_S = 2;
const AFTER_MARKER_S = 1;
const RUN_SCHEMA = 'jinxycat.calibration-run/v1';
const STOP_REASONS = Object.freeze({ silence: ['silence', 'mismatch'], off: ['off'] });
const LOG_SLACK_FRAMES = 96;      // the app may stop up to 2 ms before the rig has recognized the marker
const ONSET_SHARE = 0.25;         // of the tone's RMS level, reached within 0.1 ms of its start
const TONE_WINDOW = 240;          // 5 ms, about two cycles
const TONE_STEP = 48;
const FADE_END_MS = 1.33;         // the 10 ms fade passes -40 dB this long before it is silent (1.15 to 1.52 over all alignments)
const MAX_LENGTH_ERROR_MS = 1;
const MAX_STOP_MS = 30;
const LEAD_SAMPLES = 2400;        // 50 ms of live input before the first chirp or the marker
const SCOPE = 'Checks the supplied files only. The wiring and the system under test are not verified.';

export function encodePcm24(channels, sampleRate = RATE) {
  const frames = channels[0].length, align = channels.length * 3;
  const buf = Buffer.alloc(44 + frames * align + (frames * align & 1)); // chunks are word-aligned
  buf.write('RIFF', 0); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels.length, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * align, 28);
  buf.writeUInt16LE(align, 32); buf.writeUInt16LE(24, 34);
  buf.write('data', 36); buf.writeUInt32LE(frames * align, 40);
  let at = 44;
  for (let i = 0; i < frames; i++) {
    for (const channel of channels) {
      buf.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(channel[i] * 8388608))), at, 3);
      at += 3;
    }
  }
  return buf;
}

function readPair(file, first, second) {
  const buf = fs.readFileSync(file);
  const wav = parseWavBuffer(buf);
  if (!wav.ok) throw Error(`${file}: ${wav.errors.join('; ')}`);
  if (wav.fmt.sampleRate !== RATE) throw Error(`${file}: need ${RATE} Hz, got ${wav.fmt.sampleRate}`);
  if (first === second) throw Error('The two channels must be different.');
  for (const c of [first, second]) {
    if (!Number.isInteger(c) || !wav.channelsData[c]) {
      throw Error(`${file}: no channel ${c}. It has ${wav.channelsData.length}, counted from 0.`);
    }
  }
  return {
    a: wav.channelsData[first], b: wav.channelsData[second],
    input: { file: path.basename(file), sha256: sha256(buf), durationS: wav.durationS },
  };
}

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

// Best normalized match of the chirp in signal[from..to], ignoring any DC offset, or
// the first match above LOCATE_CORR when first is set.
function locate(signal, chirp, from, to, first = false) {
  const n = chirp.length, last = Math.min(to, signal.length - n);
  const mean = chirp.reduce((a, v) => a + v, 0) / n;
  let power = 0, energy = 0, sum = 0, best = { at: -1, corr: 0 };
  for (const v of chirp) power += (v - mean) ** 2;
  from = Math.max(0, from);
  for (let i = from; i < from + n && i < signal.length; i++) { energy += signal[i] ** 2; sum += signal[i]; }
  for (let at = from; at <= last; at++) {
    const ac = energy - sum * sum / n;
    if (ac > 1e-9) {
      let dot = 0;
      for (let j = 0; j < n; j++) dot += signal[at + j] * chirp[j];
      const corr = Math.abs(dot - sum * mean) / Math.sqrt(power * ac);
      if (corr > best.corr) best = { at, corr };
      if (first && best.corr >= LOCATE_CORR && at - best.at > 48) return best;
    }
    const next = signal[at + n] ?? 0;
    energy = Math.max(0, energy + next ** 2 - signal[at] ** 2);
    sum += next - signal[at];
  }
  return best;
}

const leadingZeros = x => { const i = x.findIndex(v => v !== 0); return i < 0 ? x.length : i; };

// Analog inputs always carry some noise, so a run of exact zeros is a dropout. A recorder
// may pad its start, so zeros there are allowed if they end before the signal (checkLead).
function recordingErrors(reference, returned) {
  return [['reference', reference], ['return', returned]].flatMap(([name, x]) =>
    inspectWavContinuity([x.subarray(leadingZeros(x))], RATE).errors.map(e => e.replace(/^ch0/, name)));
}

function checkLead(reference, returned, signalAt) {
  const zeros = Math.max(leadingZeros(reference), leadingZeros(returned));
  return zeros > signalAt - LEAD_SAMPLES ? ['digital silence at the start runs into the signal'] : [];
}

function withErrors(result, errors) {
  const all = [...errors, ...result.errors];
  return { ...result, ok: result.ok && !all.length, errors: all };
}

// A recorder starts at an arbitrary moment and runs on its own clock, so take each
// chirp's start from the reference channel, never from the file that was played.
// An interrupted playback is skipped in favor of the first complete one.
function findTrain(reference, train) {
  let most = 0;
  for (let from = 0; ;) {
    const start = locate(reference, train.chirp, from, reference.length, true);
    if (start.corr < LOCATE_CORR) {
      return { error: most ? `no complete chirp train in the reference channel (found ${most} of ${train.emitSamples.length} in a row)`
        : 'no chirp in the reference channel' };
    }
    const emitSamples = [];
    for (const emit of train.emitSamples) {
      const expected = start.at + emit - train.emitSamples[0];
      const hit = locate(reference, train.chirp, expected - DRIFT_SAMPLES, expected + DRIFT_SAMPLES);
      if (hit.corr < LOCATE_CORR) break;
      emitSamples.push(hit.at);
    }
    if (emitSamples.length === train.emitSamples.length) return { emitSamples };
    most = Math.max(most, emitSamples.length);
    from = start.at + train.chirp.length;
  }
}

// Level of the chirp in x at each sample of [from, to).
function levels(x, chirp, from, to) {
  const out = new Float64Array(Math.max(0, Math.min(to, x.length - chirp.length + 1) - from));
  for (let i = 0; i < out.length; i++) {
    let dot = 0;
    for (let j = 0; j < chirp.length; j++) dot += x[from + i + j] * chirp[j];
    out[i] = Math.abs(dot);
  }
  return out;
}

// The analyzer searches a limited range of delays. Look at every delay up to the next
// chirp, so that a faint early leak cannot hide the app's later and louder output.
function compareReturn(reference, returned, chirp, emitSamples, perChirp, intervalSamples) {
  const gains = [];
  let hidden = null;
  for (const [k, emit] of emitSamples.entries()) {
    const { valid, lagSamples: lag } = perChirp[k];
    if (!valid) continue; // already an error
    const heard = levels(returned, chirp, emit, emit + intervalSamples);
    const accepted = heard[Math.round(lag)];
    gains.push(accepted / levels(reference, chirp, emit, emit + 1)[0]);
    const loudest = heard.reduce((best, v, i) => v > heard[best] ? i : best, 0);
    if (Math.abs(loudest - lag) > 48 && heard[loudest] > accepted) hidden ??= loudest;
  }
  gains.sort((a, b) => a - b);
  const gain = gains[gains.length >> 1];
  return { hidden, returnLevelDb: gain > 0 ? Number((20 * Math.log10(gain)).toFixed(1)) : null };
}

export function checkChirps(reference, returned, outputTimestamps) {
  const errors = recordingErrors(reference, returned);
  if (errors.length) return { ok: false, errors };
  const train = generateChirpTrain();
  const { emitSamples, error } = findTrain(reference, train);
  if (error) return { ok: false, errors: [error] };
  const result = analyzeLoopbackChirps(returned, { ...train, emitSamples }, { outputTimestamps });
  if (result.lSysSamples.min < MIN_APP_LAG) {
    errors.push(`return arrives after ${result.lSysSamples.min} samples, faster than the app can respond (${MIN_APP_LAG}). Check for crosstalk or a copied channel`);
  }
  errors.push(...checkLead(reference, returned, emitSamples[0]));
  const { hidden, returnLevelDb } = compareReturn(reference, returned, train.chirp, emitSamples, result.perChirp,
    train.emitSamples[1] - train.emitSamples[0]);
  if (hidden !== null) {
    errors.push(`a louder return follows ${(hidden * 1000 / RATE).toFixed(1)} ms after a chirp, so the measured delay may be a leak`);
  }
  const playedS = (emitSamples.at(-1) - emitSamples[0]) / RATE;
  const spanS = outputTimestamps?.length ? outputTimestamps.at(-1)?.contextTime - outputTimestamps[0]?.contextTime : 0;
  if (!(spanS >= playedS)) errors.push(`output timestamps must span the ${playedS.toFixed(2)} s from first to last chirp`);
  return withErrors({ returnLevelDb, ...result }, errors);
}

const ms = samples => samples * 1000 / RATE;

// The rig's log of one run, or an error. Events must be complete and in order.
function readRun(run) {
  if (run?.schema !== RUN_SCHEMA || run.sampleRate !== RATE || !Array.isArray(run.events)) return { error: 'the run log is not from the rig page' };
  if (run.route === 'control') return { error: 'this was the control run, in which the app is never told to stop' };
  if (!Object.hasOwn(STOP_REASONS, run.route)) return { error: `unknown route '${run.route}' in the run log` };
  const [tones, cues, stops] = ['tone', 'cue', 'stop'].map(type => run.events.filter(e => e?.type === type));
  if (tones.length !== 1 || cues.length !== 1 || stops.length !== 1) {
    return { error: `the run log needs one tone, one marker and one stop, not ${tones.length}, ${cues.length} and ${stops.length}` };
  }
  const [[tone], [cue], [stop]] = [tones, cues, stops];
  if (!(tone.frame < cue.frame && cue.frame - LOG_SLACK_FRAMES < stop.frame && stop.frame <= stop.silentFrame)) return { error: 'the run log is out of order' };
  if (!STOP_REASONS[run.route].includes(stop.reason)) return { error: `the app stopped for '${stop.reason}' on the '${run.route}' route` };
  return { route: run.route, reason: stop.reason, toneFrames: stop.silentFrame - tone.frame };
}

// Walk back from the marker while the tone is unbroken, so that a click before it cannot pass as its
// start. The first window below half level holds at most a quarter of a window of tone, at its end.
function toneStart(output, marker, toneRms) {
  let at = marker - TONE_WINDOW;
  while (at >= 0) {
    let energy = 0;
    for (let i = at; i < at + TONE_WINDOW; i++) energy += output[i] ** 2;
    if (energy < TONE_WINDOW * (toneRms / 2) ** 2) break;
    at -= TONE_STEP;
  }
  const from = Math.max(0, at + TONE_WINDOW - TONE_WINDOW / 4 - TONE_STEP / 4);
  return from + output.subarray(from).findIndex(v => Math.abs(v) >= toneRms * ONSET_SHARE);
}

// Time the stop to -40 dB from where the tone starts in the recording plus how long the app says it played.
// Cutting the output early cannot shorten that. The heard length must agree with the log, which
// exposes a pulled cable, a log from another run and sound that outlasts the app.
function checkRun(run, output, { abandonSample, preRms, decay }) {
  const { error, route, reason, toneFrames } = readRun(run);
  if (error) return { errors: [error] };
  if (!decay) return { errors: [] }; // already failed
  const onset = toneStart(output, abandonSample, preRms);
  const stopMs = ms(onset + toneFrames - abandonSample) - FADE_END_MS, lostMs = stopMs - decay.minus40dB.ms;
  const errors = [];
  if (onset < LEAD_SAMPLES) errors.push('the recording must begin before the tone does');
  if (Math.abs(lostMs) > MAX_LENGTH_ERROR_MS) {
    errors.push(`the recorded tone is ${Math.abs(lostMs).toFixed(1)} ms ${lostMs > 0 ? 'shorter' : 'longer'} than the app played. Check the cable, for dropouts, the recorder's clock, and that the log is from this run`);
  }
  if (!(stopMs <= MAX_STOP_MS)) errors.push(`the app's output stopped ${stopMs.toFixed(1)} ms after the marker, over ${MAX_STOP_MS} ms`);
  return { errors, appStop: { route, reason, stopMs: Number(stopMs.toFixed(2)), lengthErrorMs: Number(lostMs.toFixed(2)) } };
}

export function checkStop(marker, output, run) {
  const errors = recordingErrors(marker, output);
  const result = analyzeAbandonDecay(output, { markerSignal: marker, pulseRef: generateAbandonStimulus().pulseRef });
  if (result.abandonSample !== undefined) errors.push(...checkLead(marker, output, result.abandonSample));
  const afterS = (output.length - result.abandonSample) / RATE;
  if (afterS < MIN_AFTER_MARKER_S) {
    errors.push(`recording ends ${afterS.toFixed(3)} s after the marker. Keep at least ${MIN_AFTER_MARKER_S} s`);
  }
  if (!run) return withErrors({ appStop: null, ...result }, errors);
  const { errors: runErrors, appStop = null } = checkRun(run, output, result);
  return withErrors({ appStop, ...result }, [...errors, ...runErrors]);
}

// A steady carrier stands in for speech. It ends where the marker begins.
export function stopInput() {
  const { abandonSample, pulseChannel, config } = generateAbandonStimulus({ preDurationS: BEFORE_MARKER_S, postDurationS: AFTER_MARKER_S });
  const signal = pulseChannel.slice();
  for (let i = 0; i < abandonSample; i++) {
    signal[i] = config.toneAmplitude * Math.min(1, i / (CARRIER_FADE_S * RATE)) * Math.sin(2 * Math.PI * CARRIER_HZ * i / RATE);
  }
  return signal;
}

function writeStimulus(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return Object.entries({ 'chirps.wav': generateChirpTrain().signal, 'stop-input.wav': stopInput() }).map(([name, signal]) => {
    const buf = encodePcm24([signal]);
    fs.writeFileSync(path.join(dir, name), buf, { flag: 'wx' });
    return { file: name, sha256: sha256(buf), durationS: signal.length / RATE };
  });
}

// Fill in what the file can prove. A person must supply everything left null.
function consentTemplate(file) {
  const buf = fs.readFileSync(file);
  const wav = parseWavBuffer(buf);
  if (!wav.ok) throw Error(`${file}: ${wav.errors.join('; ')}`);
  return {
    schema_version: CONSENT_SCHEMA_VERSION,
    session_id: null, speaker_alias: null, consent_timestamp_iso: null, consent_scope: null, no_redistribution: null,
    audio_interface: { name: null, driver: null, sample_rate_hz: null, buffer_frames: null },
    headphones: { model: null, type: null },
    microphone: { model: null, type: null },
    recording: {
      filename: path.basename(file), sha256: sha256(buf), sample_rate_hz: wav.fmt.sampleRate,
      format: wav.fmt.resolvedFormat, channels: wav.fmt.channels, duration_s: wav.durationS,
    },
  };
}

const USAGE = `node check.mjs stimulus DIR
node check.mjs chirps WAV --timestamps JSON [--reference 0] [--return 1]
node check.mjs stop WAV --run JSON [--reference 0] [--return 1]
node check.mjs settings JSON
node check.mjs consent-template WAV
node check.mjs recording CONSENT_JSON`;

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function run(argv) {
  const { values, positionals: [command, target, ...rest] } = parseArgs({
    args: argv, allowPositionals: true,
    options: { reference: { type: 'string', default: '0' }, return: { type: 'string', default: '1' }, timestamps: { type: 'string' }, run: { type: 'string' } },
  });
  if (!target || rest.length) throw Error(USAGE);
  if (command === 'stimulus') return { ok: true, files: writeStimulus(target) };
  if (command === 'consent-template') return consentTemplate(target);
  if (command === 'stop' && !values.run) throw Error('Pass --run with the log saved by the rig page. Without it a pulled cable looks like a stop.\n' + USAGE);
  let result, input;
  if (command === 'chirps' || command === 'stop') {
    const pair = readPair(target, Number(values.reference), Number(values.return));
    input = pair.input;
    result = command === 'stop' ? checkStop(pair.a, pair.b, values.run && json(values.run))
      : checkChirps(pair.a, pair.b, values.timestamps && json(values.timestamps));
  } else if (command === 'settings') {
    result = validateRawTrackSettings(json(target));
  } else if (command === 'recording') {
    result = validateRecordingPackage({ consentPath: target }, { minDurationS: MIN_ROOM_SECONDS });
    delete result.wavParsed; // decoded audio
  } else throw Error(USAGE);
  return { check: command, scope: SCOPE, input, ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    const result = run(process.argv.slice(2));
    console.log(JSON.stringify(result, null, 2));
    if (result.ok === false) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
