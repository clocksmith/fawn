#!/usr/bin/env node
// Write the test signals and check recorded WAV files against the calibration gates.
// Reads and writes files only. It never opens an audio device. See README.md.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { analyzeAbandonDecay, generateAbandonStimulus } from './abandon_pulse.mjs';
import { CONSENT_SCHEMA_VERSION, parseWavBuffer, validateRecordingPackage } from './consent_validator.mjs';
import { analyzeLoopbackChirps, generateChirpTrain } from './loopback_chirp.mjs';
import { validateRawTrackSettings } from './raw_constraints.mjs';

const RATE = 48000;
const MIN_ROOM_SECONDS = 15 * 60; // the consented room recording is 15 to 30 uncut minutes
const LOCATE_CORR = 0.9;          // the reference is a direct feed, so it must match closely
const DRIFT_SAMPLES = 240;        // 5 ms between the player's clock and the recorder's
const SCOPE = 'Checks the supplied files only. The wiring and the system under test are not verified.';

export function encodePcm24(channels, sampleRate = RATE) {
  const frames = channels[0].length, align = channels.length * 3;
  const buf = Buffer.alloc(44 + frames * align);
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

// Best normalized match of the chirp in signal[from..to], or the first match above
// LOCATE_CORR when first is set.
function locate(signal, chirp, from, to, first = false) {
  const n = chirp.length, last = Math.min(to, signal.length - n);
  let power = 0, energy = 0, best = { at: -1, corr: 0 };
  for (const v of chirp) power += v * v;
  from = Math.max(0, from);
  for (let i = from; i < from + n && i < signal.length; i++) energy += signal[i] ** 2;
  for (let at = from; at <= last; at++) {
    if (energy > 1e-9) {
      let dot = 0;
      for (let j = 0; j < n; j++) dot += signal[at + j] * chirp[j];
      const corr = Math.abs(dot) / Math.sqrt(power * energy);
      if (corr > best.corr) best = { at, corr };
      if (first && best.corr >= LOCATE_CORR && at - best.at > 48) return best;
    }
    energy = Math.max(0, energy + (signal[at + n] ?? 0) ** 2 - signal[at] ** 2);
  }
  return best;
}

// A recorder starts at an arbitrary moment and runs on its own clock, so take each
// chirp's start from the reference channel, never from the file that was played.
export function checkChirps(reference, returned, outputTimestamps) {
  const train = generateChirpTrain();
  const start = locate(reference, train.chirp, 0, reference.length, true);
  if (start.corr < LOCATE_CORR) {
    return { ok: false, errors: [`no chirp in the reference channel (best match ${start.corr.toFixed(3)})`] };
  }
  const emitSamples = [];
  for (const [k, emit] of train.emitSamples.entries()) {
    const expected = start.at + emit - train.emitSamples[0];
    const hit = locate(reference, train.chirp, expected - DRIFT_SAMPLES, expected + DRIFT_SAMPLES);
    if (hit.corr < LOCATE_CORR) {
      return { ok: false, errors: [`chirp ${k + 1} of ${train.emitSamples.length} is missing from the reference channel`] };
    }
    emitSamples.push(hit.at);
  }
  return analyzeLoopbackChirps(returned, { ...train, emitSamples }, { outputTimestamps });
}

export function checkStop(marker, output) {
  return analyzeAbandonDecay(output, { markerSignal: marker, pulseRef: generateAbandonStimulus().pulseRef });
}

function writeStimulus(dir) {
  // The tone runs past the marker. A tone cut in the file itself would pass the stop
  // check without the system under test doing anything.
  const stop = generateAbandonStimulus({ preDurationS: 2, postDurationS: 1, cutToneAtAbandon: false });
  fs.mkdirSync(dir, { recursive: true });
  return Object.entries({
    'chirps.wav': generateChirpTrain().signal,
    'stop-marker.wav': stop.pulseChannel,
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
