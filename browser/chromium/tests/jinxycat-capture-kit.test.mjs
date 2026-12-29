// Synthetic round-trip + fail-closed adversarial test suite for Option B Capture & Loopback Qualification Kit.
// Run with: node --test capture_kit.test.mjs
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  DEFAULT_CHIRP_CONFIG,
  generateLogChirp,
  generateChirpTrain,
  analyzeLoopbackChirps,
  evaluateOutputTimestamps,
} from '../jinxycat/experiments/waveform/calibration/loopback_chirp.mjs';
import {
  generateAbandonStimulus,
  detectAbandonPulse,
  analyzeAbandonDecay,
} from '../jinxycat/experiments/waveform/calibration/abandon_pulse.mjs';
import {
  buildRawAudioConstraints,
  validateRawTrackSettings,
} from '../jinxycat/experiments/waveform/calibration/raw_constraints.mjs';
import {
  CONSENT_SCHEMA_VERSION,
  validateConsentSchema,
  parseWavBuffer,
  inspectWavContinuity,
  validateRecordingPackage,
} from '../jinxycat/experiments/waveform/calibration/consent_validator.mjs';

function makeDeterministicNoise(length, amp = 0.002, seed = 42) {
  let s = seed >>> 0;
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    out[i] = (s / 2147483648 - 1) * amp;
  }
  return out;
}

// Helper: encode a valid RIFF/WAVE Buffer (pcm24, float32, or extensible pcm24/float32)
function encodeWav(channelsData, { sampleRate = 48000, format = 'pcm24', extensible = false } = {}) {
  const numChannels = channelsData.length;
  const frameCount = channelsData[0].length;
  const isFloat = format === 'float32';
  const bitsPerSample = isFloat ? 32 : 24;
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = frameCount * blockAlign;
  const fmtSize = extensible ? 40 : 16;
  const totalSize = 12 + 8 + fmtSize + 8 + dataSize;
  const buf = Buffer.alloc(totalSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(totalSize - 8, 4);
  buf.write('WAVE', 8, 'ascii');

  let pos = 12;
  buf.write('fmt ', pos, 'ascii');
  buf.writeUInt32LE(fmtSize, pos + 4);
  pos += 8;
  buf.writeUInt16LE(extensible ? 0xfffe : isFloat ? 3 : 1, pos);
  buf.writeUInt16LE(numChannels, pos + 2);
  buf.writeUInt32LE(sampleRate, pos + 4);
  buf.writeUInt32LE(byteRate, pos + 8);
  buf.writeUInt16LE(blockAlign, pos + 12);
  buf.writeUInt16LE(bitsPerSample, pos + 14);
  if (extensible) {
    buf.writeUInt16LE(22, pos + 16); // cbSize
    buf.writeUInt16LE(bitsPerSample, pos + 18); // wValidBitsPerSample
    buf.writeUInt32LE(numChannels === 1 ? 4 : 3, pos + 20); // channelMask
    const guidHex = isFloat
      ? '0300000000001000800000aa00389b71'
      : '0100000000001000800000aa00389b71';
    Buffer.from(guidHex, 'hex').copy(buf, pos + 24);
  }
  pos += fmtSize;

  buf.write('data', pos, 'ascii');
  buf.writeUInt32LE(dataSize, pos + 4);
  pos += 8;

  if (isFloat) {
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < numChannels; c++) {
        buf.writeFloatLE(channelsData[c][f], pos);
        pos += 4;
      }
    }
  } else {
    for (let f = 0; f < frameCount; f++) {
      for (let c = 0; c < numChannels; c++) {
        const clamped = Math.max(-1, Math.min(1 - 1 / 8388608, channelsData[c][f]));
        let iv = Math.round(clamped * 8388608);
        if (iv < -8388608) iv = -8388608;
        if (iv > 8388607) iv = 8388607;
        buf[pos] = iv & 0xff;
        buf[pos + 1] = (iv >> 8) & 0xff;
        buf[pos + 2] = (iv >> 16) & 0xff;
        pos += 3;
      }
    }
  }
  return buf;
}

// =============================================================================
// 1. loopback_chirp.mjs tests
// =============================================================================
test('loopback_chirp: recovers exact L_sys + Slow Path horizon H=250+L_sys across 25 chirps with noise & polarity inversion', () => {
  const train = generateChirpTrain({ numChirps: 25, sampleRate: 48000 });
  assert.equal(train.emitSamples.length, 25);
  assert.equal(train.sampleRate, 48000);

  // Simulate 14.25 ms (684 samples) wired loopback delay + realistic ±2 sample jitter + ambient noise + polarity flip
  const baseLag = 684; // 14.25 ms
  const captured = makeDeterministicNoise(train.signal.length + 2000, 0.008, 777);
  for (let k = 0; k < train.emitSamples.length; k++) {
    const jitter = (k % 5) - 2; // -2..+2 samples (±0.042 ms)
    const dst = train.emitSamples[k] + baseLag + jitter;
    for (let j = 0; j < train.chirp.length; j++) {
      captured[dst + j] += -0.65 * train.chirp[j]; // inverted polarity + attenuation
    }
  }

  const timestamps = Array.from({ length: 10 }, (_, i) => ({
    contextTime: 1.0 + i * 0.5,
    performanceTime: 1000.0 + i * 500.0 + 0.1 * Math.sin(i),
    baseLatency: 0.00533,
    outputLatency: 0.008,
  }));

  const res = analyzeLoopbackChirps(captured, train, { outputTimestamps: timestamps });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
  assert.equal(res.chirpsValid, 25);
  assert.ok(Math.abs(res.lSysMs.p50 - 14.25) < 0.05, `p50=${res.lSysMs.p50}`);
  assert.ok(res.jitterMs.p95MinusP50 < 0.1);
  assert.ok(Math.abs(res.slowPathHorizonMs.fromP50 - (250 + res.lSysMs.p50)) < 0.001);
  assert.ok(Math.abs(res.slowPathHorizonMs.fromP95 - (250 + res.lSysMs.p95)) < 0.001);
  assert.equal(res.outputTimestampCheck.ok, true);
});

test('loopback_chirp: fails closed on < 25 chirps, missing chirps, excessive jitter, or timestamp drift', () => {
  assert.throws(() => generateChirpTrain({ numChirps: 24 }), RangeError);
  assert.throws(() => generateChirpTrain({ sampleRate: 44100 }), RangeError);

  const train = generateChirpTrain({ numChirps: 25 });
  // Pure noise capture (no chirps) -> must fail closed
  const deadCapture = makeDeterministicNoise(train.signal.length, 0.005, 99);
  const deadRes = analyzeLoopbackChirps(deadCapture, train);
  assert.equal(deadRes.ok, false);
  assert.equal(deadRes.chirpsValid, 0);

  // Excessive jitter (12 ms jump on 3 chirps -> p95 - p50 > 2 ms) -> must fail closed
  const jittered = new Float32Array(train.signal.length + 2000);
  for (let k = 0; k < train.emitSamples.length; k++) {
    const lag = k >= 22 ? 600 + 576 : 600; // +12 ms spike on last 3 chirps
    jittered.set(train.chirp, train.emitSamples[k] + lag);
  }
  const jitRes = analyzeLoopbackChirps(jittered, train);
  assert.equal(jitRes.ok, false);
  assert.ok(jitRes.errors.some((e) => e.includes('jitter')));

  // Dual equally strong loopback paths (10 ms at k+480 AND 70 ms at k+3360) -> MUST FAIL closed!
  const dualPath = new Float32Array(train.signal.length + 4800);
  for (const emit of train.emitSamples) {
    for (let j = 0; j < train.chirp.length; j++) {
      dualPath[emit + 480 + j] += train.chirp[j];
      dualPath[emit + 3360 + j] += train.chirp[j];
    }
  }
  const dualRes = analyzeLoopbackChirps(dualPath, train);
  assert.equal(dualRes.ok, false);
  assert.equal(dualRes.chirpsValid, 0);
  assert.ok(dualRes.perChirp.every((c) => !c.valid && c.reason.includes('ambiguous_competing_peak')));

  // Strong secondary echo (0.8x amplitude at +60 ms) -> MUST FAIL closed; weak room reflection (0.3x) -> MUST PASS
  const strongEcho = new Float32Array(train.signal.length + 4800);
  const weakEcho = new Float32Array(train.signal.length + 4800);
  for (const emit of train.emitSamples) {
    for (let j = 0; j < train.chirp.length; j++) {
      strongEcho[emit + 480 + j] += train.chirp[j];
      strongEcho[emit + 3360 + j] += 0.85 * train.chirp[j];
      weakEcho[emit + 480 + j] += train.chirp[j];
      weakEcho[emit + 3360 + j] += 0.30 * train.chirp[j];
    }
  }
  const validTs = Array.from({ length: 6 }, (_, i) => ({
    contextTime: 1.0 + i * 0.25,
    performanceTime: 1000.0 + i * 250.0,
    baseLatency: 0.005,
    outputLatency: 0.005,
  }));

  // Missing outputTimestamps -> MUST FAIL closed
  const noTsRes = analyzeLoopbackChirps(weakEcho, train);
  assert.equal(noTsRes.ok, false);
  assert.ok(noTsRes.errors.some((e) => e.includes('missing_output_timestamps')));

  // 25 identical outputTimestamps -> MUST FAIL closed
  const dupTs = Array.from({ length: 25 }, () => ({ contextTime: 1.0, performanceTime: 1000.0 }));
  const dupTsRes = analyzeLoopbackChirps(weakEcho, train, { outputTimestamps: dupTs });
  assert.equal(dupTsRes.ok, false);
  assert.ok(dupTsRes.errors.some((e) => e.includes('not strictly increasing')));

  // Duplicate emitSamples (25 copies of the same emit index) -> MUST FAIL closed
  const dupEmitTrain = { ...train, emitSamples: Array(25).fill(train.emitSamples[0]) };
  const dupEmitRes = analyzeLoopbackChirps(weakEcho, dupEmitTrain, { outputTimestamps: validTs });
  assert.equal(dupEmitRes.ok, false);
  assert.ok(dupEmitRes.errors.some((e) => e.includes('duplicate_or_non_increasing_emitSamples')));

  // Top-level train.sampleRate=44100 (even if config.sampleRate=48000) -> MUST FAIL closed
  const badTrainRate = { ...train, sampleRate: 44100 };
  const badTrainRateRes = analyzeLoopbackChirps(weakEcho, badTrainRate, { outputTimestamps: validTs });
  assert.equal(badTrainRateRes.ok, false);
  assert.ok(badTrainRateRes.errors.some((e) => e.includes('train.sampleRate')));

  assert.equal(analyzeLoopbackChirps(strongEcho, train, { outputTimestamps: validTs }).ok, false);
  const weakRes = analyzeLoopbackChirps(weakEcho, train, { outputTimestamps: validTs });
  assert.equal(weakRes.ok, true, `weak 0.3x echo should pass: ${weakRes.errors.join('; ')}`);
  assert.ok(Math.abs(weakRes.lSysMs.p50 - 10.0) < 0.05);

  // Regressing/drifting AudioContext.getOutputTimestamp() -> must fail closed
  const badTs = evaluateOutputTimestamps([
    { contextTime: 1.0, performanceTime: 1000 },
    { contextTime: 1.48, performanceTime: 1500 }, // 20 ms drift!
  ], 14.0);
  assert.equal(badTs.ok, false);
});

// =============================================================================
// 2. abandon_pulse.mjs tests
// =============================================================================
test('abandon_pulse: certifies physical L_stop,phys <= 30 ms via matched-filter pulse & -40 dB / -60 dBFS / exact-0 decay', () => {
  const stim = generateAbandonStimulus({ preDurationS: 0.4, postDurationS: 0.15 });
  const totalN = stim.toneChannel.length;
  const ab = stim.abandonSample;

  // Simulate a 22.0 ms physical stop: 10 ms DAC/OS delay + 12 ms cosine fade-out + -75 dBFS acoustic room floor
  const delaySamples = Math.round(0.010 * 48000); // 480 samples
  const fadeSamples = Math.round(0.012 * 48000);  // 576 samples -> total 1056 samples = 22.0 ms
  const capturedTone = makeDeterministicNoise(totalN, 0.0002, 55); // ~-79 dBFS quiet room
  for (let i = 0; i < totalN; i++) {
    const toneVal = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 48000);
    let env = 1.0;
    const sinceAb = i - ab;
    if (sinceAb >= delaySamples) {
      const f = sinceAb - delaySamples;
      env = f < fadeSamples ? 0.5 + 0.5 * Math.cos((Math.PI * f) / fadeSamples) : 0;
    }
    capturedTone[i] += toneVal * env;
  }

  // Marker channel has small ambient noise + exact pulse
  const capturedMarker = makeDeterministicNoise(totalN, 0.005, 88);
  for (let i = 0; i < totalN; i++) capturedMarker[i] += stim.pulseChannel[i];

  const pulse = detectAbandonPulse(capturedMarker, stim.pulseRef);
  assert.equal(pulse.ok, true);
  assert.equal(pulse.sampleIndex, ab);

  const res = analyzeAbandonDecay(capturedTone, {
    markerSignal: capturedMarker,
    pulseRef: stim.pulseRef,
  });
  assert.equal(res.ok, true, `unexpected errors: ${res.errors.join('; ')}`);
  assert.equal(res.abandonSample, ab);
  assert.ok(res.decay.minus40dB.ms > 19.0 && res.decay.minus40dB.ms <= 22.5, `ms=${res.decay.minus40dB.ms}`);
  assert.equal(res.decay.minus40dB.passLe30ms, true);
  assert.equal(res.decay.minus60dBFS.passLe30ms, true);
});

test('abandon_pulse: fails closed on > 30 ms stop tail, muted pre-tone, or missing abandon pulse', () => {
  const stim = generateAbandonStimulus();
  const totalN = stim.toneChannel.length;
  const ab = stim.abandonSample;

  // 36 ms slow stop -> MUST FAIL
  const slowTone = new Float32Array(totalN);
  const slowFade = Math.round(0.036 * 48000);
  for (let i = 0; i < ab + slowFade; i++) {
    const env = i < ab ? 1.0 : 0.5 + 0.5 * Math.cos((Math.PI * (i - ab)) / slowFade);
    slowTone[i] = 0.25 * env * Math.sin((2 * Math.PI * 440 * i) / 48000);
  }
  const slowRes = analyzeAbandonDecay(slowTone, { abandonSample: ab });
  assert.equal(slowRes.ok, false);
  assert.equal(slowRes.decay.minus40dB.passLe30ms, false);
  assert.ok(slowRes.decay.minus40dB.ms > 30.0);

  // Silent tone -> MUST FAIL (anti-cheat muted guard)
  const silentRes = analyzeAbandonDecay(new Float32Array(totalN), { abandonSample: ab });
  assert.equal(silentRes.ok, false);
  assert.ok(silentRes.errors.some((e) => e.includes('pre_abandon_ac_rms_too_low')));

  // DC preamble (not 440 Hz!) -> MUST FAIL
  const dcTone = new Float32Array(totalN);
  dcTone.fill(0.25, 0, ab);
  const dcRes = analyzeAbandonDecay(dcTone, { abandonSample: ab });
  assert.equal(dcRes.ok, false);
  assert.ok(dcRes.errors.some((e) => e.includes('dc_offset_rejected') || e.includes('440Hz_dominance')));

  // Non-48kHz sampleRate -> MUST FAIL
  const rate441Res = analyzeAbandonDecay(slowTone, { abandonSample: ab, sampleRate: 44100 });
  assert.equal(rate441Res.ok, false);
  assert.ok(rate441Res.errors.some((e) => e.includes('48000')));

  // Tone stopping 20 ms BEFORE abandonSample -> MUST FAIL closed (recent 5 ms tone check!)
  const earlyStopTone = stim.toneChannel.slice();
  earlyStopTone.fill(0, ab - 960);
  const earlyRes = analyzeAbandonDecay(earlyStopTone, { abandonSample: ab });
  assert.equal(earlyRes.ok, false);
  assert.ok(earlyRes.errors.some((e) => e.includes('recent_5ms')));

  // Sustained -30 dB tail for 40 ms with weakened relDropDb=-20 or NaN -> MUST FAIL closed
  const tail30db = new Float32Array(totalN);
  for (let i = 0; i < ab; i++) tail30db[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 48000);
  for (let i = ab; i < ab + 1920; i++) tail30db[i] = 0.25 * 10 ** (-30 / 20) * Math.sin((2 * Math.PI * 440 * i) / 48000);
  const weakDbRes = analyzeAbandonDecay(tail30db, { abandonSample: ab, relDropDb: -20 });
  assert.equal(weakDbRes.ok, false);
  assert.equal(weakDbRes.decay.minus40dB.passLe30ms, false);
  const nanDbRes = analyzeAbandonDecay(tail30db, { abandonSample: ab, relDropDb: NaN });
  assert.equal(nanDbRes.ok, false);
  assert.equal(nanDbRes.decay.minus40dB.passLe30ms, false);

  // Widened maxStopMs: 40 MUST FAIL qualification AND never set passLe30ms=true for > 30 ms tail
  const widenedRes = analyzeAbandonDecay(slowTone, { abandonSample: ab, maxStopMs: 40 });
  assert.equal(widenedRes.ok, false);
  assert.equal(widenedRes.decay.minus40dB.passLe30ms, false);
  assert.ok(widenedRes.errors.some((e) => e.includes('maxStopMs')));

  // Missing pulse marker -> MUST FAIL
  const noPulse = detectAbandonPulse(makeDeterministicNoise(totalN, 0.002, 11), stim.pulseRef);
  assert.equal(noPulse.ok, false);

  // Dual equally strong abandon pulses -> MUST FAIL closed
  const dualMarker = stim.pulseChannel.slice();
  dualMarker.set(stim.pulseRef, ab + 960);
  const dualPulse = detectAbandonPulse(dualMarker, stim.pulseRef);
  assert.equal(dualPulse.ok, false);
  assert.ok(dualPulse.reason.includes('ambiguous_competing_pulse'));
});

// =============================================================================
// 3. raw_constraints.mjs tests
// =============================================================================
test('raw_constraints: builds strict 48 kHz raw constraints and fails closed on any DSP or rate mismatch', () => {
  const c = buildRawAudioConstraints({ deviceId: 'usb-interface-1', channelCount: 2, includeLegacyChromiumFlags: true });
  assert.equal(c.video, false);
  assert.deepEqual(c.audio.echoCancellation, { exact: false });
  assert.deepEqual(c.audio.noiseSuppression, { exact: false });
  assert.deepEqual(c.audio.autoGainControl, { exact: false });
  assert.deepEqual(c.audio.sampleRate, { exact: 48000 });
  assert.deepEqual(c.audio.channelCount, { exact: 2 });
  assert.equal(c.audio.googHighpassFilter, false);

  assert.throws(() => buildRawAudioConstraints({ sampleRate: 44100 }), RangeError);

  // Valid track.getSettings()
  const okRes = validateRawTrackSettings({
    sampleRate: 48000,
    channelCount: 2,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    voiceIsolation: false,
    deviceId: 'usb-interface-1',
    sampleSize: 24,
  }, { requiredChannelCount: 2, audioContextSampleRate: 48000, expectedDeviceId: 'usb-interface-1' });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.errors.length, 0);

  // Rejects enabled noiseSuppression
  const nsOn = validateRawTrackSettings({
    sampleRate: 48000, channelCount: 1,
    echoCancellation: false, noiseSuppression: true, autoGainControl: false,
  });
  assert.equal(nsOn.ok, false);
  assert.ok(nsOn.errors.some((e) => e.includes('noiseSuppression')));

  // Rejects missing autoGainControl (fail-closed)
  const agcMissing = validateRawTrackSettings({
    sampleRate: 48000, channelCount: 1,
    echoCancellation: false, noiseSuppression: false,
  });
  assert.equal(agcMissing.ok, false);
  assert.ok(agcMissing.errors.some((e) => e.includes('autoGainControl')));

  // Rejects 44.1 kHz or mismatched AudioContext rate
  const rateBad = validateRawTrackSettings({
    sampleRate: 44100, channelCount: 1,
    echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  });
  assert.equal(rateBad.ok, false);
  const ctxRateBad = validateRawTrackSettings({
    sampleRate: 48000, channelCount: 1,
    echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  }, { audioContextSampleRate: 44100 });
  assert.equal(ctxRateBad.ok, false);

  // Rejects voiceIsolation: true
  const viOn = validateRawTrackSettings({
    sampleRate: 48000, channelCount: 1,
    echoCancellation: false, noiseSuppression: false, autoGainControl: false, voiceIsolation: true,
  });
  assert.equal(viOn.ok, false);
});

// =============================================================================
// 4. consent_validator.mjs tests
// =============================================================================
function makeValidConsent(wavBuf, { format = 'pcm24', channels = 1, durationS = 2.0 } = {}) {
  return {
    schema_version: CONSENT_SCHEMA_VERSION,
    session_id: 'session-optb-20261229-001',
    speaker_alias: 'spk_alpha_01',
    consent_timestamp_iso: '2026-12-29T13:00:00Z',
    consent_scope: ['local_offline_eval', 'option_b_latency_qualification'],
    no_redistribution: true,
    audio_interface: {
      name: 'Focusrite Scarlett 2i2 4th Gen',
      driver: 'CoreAudio',
      sample_rate_hz: 48000,
      buffer_frames: 64,
    },
    headphones: {
      model: 'Sennheiser HD 280 Pro',
      type: 'wired_closed_back',
    },
    microphone: {
      model: 'Shure SM58',
      type: 'dynamic_cardioid',
    },
    recording: {
      filename: 'raw_48k.wav',
      sha256: crypto.createHash('sha256').update(wavBuf).digest('hex'),
      sample_rate_hz: 48000,
      format,
      channels,
      duration_s: durationS,
    },
  };
}

test('consent_validator: accepts valid 48 kHz PCM24, IEEE Float32, and WAVE_FORMAT_EXTENSIBLE packages on disk', () => {
  const N = 2 * 48000; // 2.0 s
  const ch0 = makeDeterministicNoise(N, 0.0025, 101); // continuous uncut room floor
  for (let i = 24000; i < 72000; i++) {
    ch0[i] += 0.18 * Math.sin((2 * Math.PI * 165 * i) / 48000);
  }

  for (const [format, extensible] of [['pcm24', false], ['float32', false], ['pcm24', true], ['float32', true]]) {
    const wavBuf = encodeWav([ch0], { sampleRate: 48000, format, extensible });
    const consent = makeValidConsent(wavBuf, { format, channels: 1, durationS: 2.0 });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'optb-consent-'));
    try {
      const wavPath = path.join(tmpDir, 'raw_48k.wav');
      const consentPath = path.join(tmpDir, 'consent.json');
      fs.writeFileSync(wavPath, wavBuf);
      fs.writeFileSync(consentPath, JSON.stringify(consent, null, 2));

      const res = validateRecordingPackage({ consentPath });
      assert.equal(res.ok, true, `failed (${format}, ext=${extensible}): ${res.errors.join('; ')}`);
      assert.equal(res.header.sampleRate, 48000);
      assert.equal(res.header.format, format);
      assert.equal(res.continuity.channelStats[0].maxZeroRunSamples < 10, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('consent_validator: fails closed on digital-zero gaps, SHA mismatch, 44.1 kHz, Bluetooth headphones, PII, or 16-bit WAV', () => {
  const N = 2 * 48000;
  const ch0 = makeDeterministicNoise(N, 0.0025, 202);
  // Inject a 20 ms exact digital-zero gap (960 samples >= 480 limit) -> MUST FAIL continuity check
  const gapped = ch0.slice();
  gapped.fill(0, 40000, 40960);
  const gappedWav = encodeWav([gapped], { sampleRate: 48000, format: 'float32' });
  const gappedConsent = makeValidConsent(gappedWav, { format: 'float32' });
  const gapRes = validateRecordingPackage({ consent: gappedConsent, wavBuffer: gappedWav });
  assert.equal(gapRes.ok, false);
  assert.ok(gapRes.errors.some((e) => e.includes('digital-zero gap')));

  // SHA-256 mismatch -> MUST FAIL
  const goodWav = encodeWav([ch0], { sampleRate: 48000, format: 'pcm24' });
  const badShaConsent = makeValidConsent(goodWav, { format: 'pcm24' });
  badShaConsent.recording.sha256 = '0'.repeat(64);
  const shaRes = validateRecordingPackage({ consent: badShaConsent, wavBuffer: goodWav });
  assert.equal(shaRes.ok, false);
  assert.ok(shaRes.errors.some((e) => e.includes('SHA-256 mismatch')));

  // 44.1 kHz WAV -> MUST FAIL
  const wav441 = encodeWav([ch0.subarray(0, 88200)], { sampleRate: 44100, format: 'pcm24' });
  const c441 = makeValidConsent(wav441, { format: 'pcm24', durationS: 2.0 });
  const res441 = validateRecordingPackage({ consent: c441, wavBuffer: wav441 });
  assert.equal(res441.ok, false);
  assert.ok(res441.errors.some((e) => e.includes('44100')));

  // Bluetooth headphones + email PII + missing no_redistribution -> MUST FAIL schema
  const badSchema = makeValidConsent(goodWav);
  badSchema.speaker_alias = 'alice@example.com';
  badSchema.headphones.type = 'bluetooth_anc';
  badSchema.no_redistribution = false;
  const schemaRes = validateConsentSchema(badSchema);
  assert.equal(schemaRes.ok, false);
  assert.ok(schemaRes.errors.some((e) => e.includes('PII')));
  assert.ok(schemaRes.errors.some((e) => e.includes('disallowed')));
  assert.ok(schemaRes.errors.some((e) => e.includes('no_redistribution')));

  // Unsupported 16-bit PCM WAV -> MUST FAIL header check
  const pcm16 = Buffer.alloc(44 + 48000 * 2);
  pcm16.write('RIFF', 0); pcm16.writeUInt32LE(pcm16.length - 8, 4); pcm16.write('WAVE', 8);
  pcm16.write('fmt ', 12); pcm16.writeUInt32LE(16, 16);
  pcm16.writeUInt16LE(1, 20); pcm16.writeUInt16LE(1, 22); pcm16.writeUInt32LE(48000, 24);
  pcm16.writeUInt32LE(96000, 28); pcm16.writeUInt16LE(2, 32); pcm16.writeUInt16LE(16, 34);
  pcm16.write('data', 36); pcm16.writeUInt32LE(48000 * 2, 40);
  const p16 = parseWavBuffer(pcm16);
  assert.equal(p16.ok, false);
  assert.ok(p16.errors.some((e) => e.includes('Unsupported WAV format')));

  // RIFF header declaring size 36 (ignoring trailing audio data) -> MUST FAIL even with matching SHA-256
  const forgedRiff = Buffer.from(goodWav);
  forgedRiff.writeUInt32LE(36, 4);
  const forgedConsent = makeValidConsent(forgedRiff, { format: 'pcm24' });
  const forgedRes = validateRecordingPackage({ consent: forgedConsent, wavBuffer: forgedRiff });
  assert.equal(forgedRes.ok, false);
  assert.ok(forgedRes.errors.some((e) => e.includes('RIFF size mismatch')));
});
