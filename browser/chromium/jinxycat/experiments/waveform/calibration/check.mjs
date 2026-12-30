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
const TONE_AFTER_MARKER_S = 30;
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

// Analog inputs always carry some noise, so a run of exact zeros is a dropout.
function recordingErrors(reference, returned) {
  return inspectWavContinuity([reference, returned], RATE).errors
    .map(e => e.replace(/^ch0/, 'reference').replace(/^ch1/, 'return'));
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
  const playedS = (emitSamples.at(-1) - emitSamples[0]) / RATE;
  const spanS = outputTimestamps?.length ? outputTimestamps.at(-1)?.contextTime - outputTimestamps[0]?.contextTime : 0;
  if (!(spanS >= playedS)) errors.push(`output timestamps must span the ${playedS.toFixed(2)} s from first to last chirp`);
  return withErrors(result, errors);
}

export function checkStop(marker, output) {
  const errors = recordingErrors(marker, output);
  const result = analyzeAbandonDecay(output, { markerSignal: marker, pulseRef: generateAbandonStimulus().pulseRef });
  const afterS = (output.length - result.abandonSample) / RATE;
  if (afterS < MIN_AFTER_MARKER_S) {
    errors.push(`recording ends ${afterS.toFixed(3)} s after the marker. Keep at least ${MIN_AFTER_MARKER_S} s`);
  }
  return withErrors(result, errors);
}

function writeStimulus(dir) {
  // The tone runs far past the marker. If it ended near the marker, replaying the files
  // could pass the stop check without the system under test doing anything.
  const stop = generateAbandonStimulus({ preDurationS: 2, postDurationS: TONE_AFTER_MARKER_S, cutToneAtAbandon: false });
  fs.mkdirSync(dir, { recursive: true });
  return Object.entries({
    'chirps.wav': generateChirpTrain().signal,
    'stop-marker.wav': stop.pulseChannel.subarray(0, 3 * RATE),
    'stop-tone.wav': stop.toneChannel,
  }).map(([name, signal]) => {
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
node check.mjs stop WAV [--reference 0] [--return 1]
node check.mjs settings JSON
node check.mjs consent-template WAV
node check.mjs recording CONSENT_JSON`;

const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));

function run(argv) {
  const { values, positionals: [command, target, ...rest] } = parseArgs({
    args: argv, allowPositionals: true,
    options: { reference: { type: 'string', default: '0' }, return: { type: 'string', default: '1' }, timestamps: { type: 'string' } },
  });
  if (!target || rest.length) throw Error(USAGE);
  if (command === 'stimulus') return { ok: true, files: writeStimulus(target) };
  if (command === 'consent-template') return consentTemplate(target);
  let result, input;
  if (command === 'chirps' || command === 'stop') {
    const pair = readPair(target, Number(values.reference), Number(values.return));
    input = pair.input;
    result = command === 'stop' ? checkStop(pair.a, pair.b)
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
