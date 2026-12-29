// Option B Capture & Loopback Qualification Kit — Module 2: Physical Abandon-Pulse Stop Certifier.
// Zero external dependencies. Deterministic Node ESM / Browser compatible.
// Generates a steady 440 Hz predicted tone + mic-channel abandon pulse marker, then measures
// loopback samples from the abandon event until output decays past -40 dB (relative to steady pre-abandon),
// -60 dBFS (absolute), and exact 0 (digital) to certify physical L_stop,phys <= 30.0 ms.

export const DEFAULT_ABANDON_CONFIG = Object.freeze({
  sampleRate: 48000,
  toneHz: 440,
  toneAmplitude: 0.25,
  preDurationS: 0.40,         // 400 ms steady tone before abandon
  postDurationS: 0.15,        // 150 ms capture window after abandon
  pulseDurationS: 0.002,      // 2 ms wideband abandon marker on mic/sync channel
  pulseAmplitude: 0.8,
  rmsWindowMs: 1.0,           // 1 ms (48 samples) causal sliding RMS for -40 dB / -60 dBFS decay
  preMeasureWindowMs: 50.0,   // 50 ms pre-abandon steady-state reference RMS
  minPreToneRms: 0.02,        // fail-closed guard against silent/muted tone channel
  minToneDominanceRatio: 0.70,// Goertzel 440 Hz tone RMS / AC RMS must be >= 0.70 (rejects DC / noise / wrong tone)
  maxDcToAcRatio: 0.25,       // |DC mean| / AC RMS must be < 0.25
  relDropDb: -40.0,           // primary physical stop threshold (-40 dB relative to pre-abandon RMS)
  absFloorDbfs: -60.0,        // secondary absolute floor (-60 dBFS = 0.001)
  maxStopMs: 30.0,            // hard physical L_stop,phys ceiling (cannot exceed 30.0 ms for qualification)
  hardStopCeilingMs: 30.0,
  minPulseSnr: 6.0,
  maxCompetingPulseRatio: 0.70,
});

/**
 * Generate a 2-channel abandon-pulse stimulus:
 * - toneChannel: steady 440 Hz tone (active through abandonSample, or continuous if caller cuts externally)
 * - pulseChannel: sharp bipolar Hann-windowed impulse starting at abandonSample (mic/trigger marker)
 */
export function generateAbandonStimulus(opts = {}) {
  const cfg = { ...DEFAULT_ABANDON_CONFIG, ...opts };
  if (cfg.sampleRate !== 48000 && !cfg.allowNon48k) {
    throw new RangeError(`sampleRate must be 48000 Hz (got ${cfg.sampleRate})`);
  }
  const abandonSample = Math.round(cfg.preDurationS * cfg.sampleRate);
  const postN = Math.round(cfg.postDurationS * cfg.sampleRate);
  const totalN = abandonSample + postN;
  const toneChannel = new Float32Array(totalN);
  const pulseChannel = new Float32Array(totalN);

  const toneEnd = cfg.cutToneAtAbandon === false ? totalN : abandonSample;
  for (let i = 0; i < toneEnd; i++) {
    toneChannel[i] = cfg.toneAmplitude * Math.sin((2 * Math.PI * cfg.toneHz * i) / cfg.sampleRate);
  }

  const pulseN = Math.max(16, Math.round(cfg.pulseDurationS * cfg.sampleRate));
  const pulseRef = new Float32Array(pulseN);
  for (let i = 0; i < pulseN; i++) {
    const win = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (pulseN - 1));
    // 2-cycle high-frequency burst (4 kHz) inside 2 ms Hann envelope -> sharp correlation peak
    const s = cfg.pulseAmplitude * win * Math.sin((2 * Math.PI * 4000 * i) / cfg.sampleRate);
    pulseRef[i] = s;
    if (abandonSample + i < totalN) pulseChannel[abandonSample + i] = s;
  }

  return {
    sampleRate: cfg.sampleRate,
    abandonSample,
    toneChannel,
    pulseChannel,
    pulseRef,
    config: cfg,
  };
}

/**
 * Locate the exact abandon pulse sample index in a captured marker/mic channel via matched filter.
 */
export function detectAbandonPulse(markerSignal, pulseRef, opts = {}) {
  const cfg = { ...DEFAULT_ABANDON_CONFIG, ...opts };
  const M = pulseRef.length;
  if (markerSignal.length < M + 16) {
    return { ok: false, reason: 'marker_signal_too_short' };
  }
  let refSq = 0;
  for (let j = 0; j < M; j++) refSq += pulseRef[j] * pulseRef[j];
  const refNorm = Math.sqrt(refSq);

  const n = markerSignal.length - M + 1;
  const scores = new Float64Array(n);
  let bestIdx = 0;
  let bestScore = -1;
  let sumSqScore = 0;
  for (let i = 0; i < n; i++) {
    let dot = 0;
    for (let j = 0; j < M; j++) {
      const v = markerSignal[i + j];
      if (!Number.isFinite(v)) return { ok: false, reason: 'non_finite_marker_sample' };
      dot += v * pulseRef[j];
    }
    const score = Math.abs(dot) / refNorm;
    scores[i] = score;
    sumSqScore += score * score;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  const rmsScore = Math.sqrt(sumSqScore / Math.max(1, n));
  const snr = bestScore / Math.max(rmsScore, 1e-9);
  if (snr < cfg.minPulseSnr || bestScore < 1e-4) {
    return { ok: false, reason: `pulse_not_found(snr=${snr.toFixed(2)},score=${bestScore.toExponential(2)})`, snr };
  }
  let maxCompeting = 0;
  let competingIdx = -1;
  for (let i = 0; i < n; i++) {
    if (Math.abs(i - bestIdx) > M && scores[i] > maxCompeting) {
      maxCompeting = scores[i];
      competingIdx = i;
    }
  }
  const competingRatio = bestScore > 1e-9 ? maxCompeting / bestScore : 0;
  if (competingRatio >= cfg.maxCompetingPulseRatio) {
    return {
      ok: false,
      reason: `ambiguous_competing_pulse(ratio=${competingRatio.toFixed(3)},at=${competingIdx})`,
      snr: Number(snr.toFixed(2)),
      competingRatio: Number(competingRatio.toFixed(4)),
    };
  }
  return {
    ok: true,
    sampleIndex: bestIdx,
    peakScore: Number(bestScore.toFixed(5)),
    snr: Number(snr.toFixed(2)),
    competingRatio: Number(competingRatio.toFixed(4)),
  };
}

function rmsRange(arr, s, e) {
  let sq = 0;
  for (let i = s; i < e; i++) sq += arr[i] * arr[i];
  return Math.sqrt(sq / Math.max(1, e - s));
}

function analyzePreTone(arr, s, e, toneHz, sampleRate) {
  const n = Math.max(1, e - s);
  let sum = 0;
  let sq = 0;
  for (let i = s; i < e; i++) {
    sum += arr[i];
    sq += arr[i] * arr[i];
  }
  const mean = sum / n;
  const totalRms = Math.sqrt(sq / n);
  let acSq = 0;
  // Exact DFT bin projection at toneHz (cosine & sine projection on AC-centered window)
  const w = (2 * Math.PI * toneHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let i = s; i < e; i++) {
    const ac = arr[i] - mean;
    acSq += ac * ac;
    const ph = w * (i - s);
    re += ac * Math.cos(ph);
    im += ac * Math.sin(ph);
  }
  const acRms = Math.sqrt(acSq / n);
  // For a sinusoid A*sin(w*t + phi) of length N, sqrt(re^2 + im^2) ~= (N/2)*A, RMS = A/sqrt(2) = sqrt(2*(re^2+im^2))/N
  const toneRms = Math.sqrt(2 * (re * re + im * im)) / n;
  const toneDominance = acRms > 1e-12 ? toneRms / acRms : 0;
  const dcToAcRatio = acRms > 1e-12 ? Math.abs(mean) / acRms : Infinity;
  return { mean, totalRms, acRms, toneRms, toneDominance, dcToAcRatio };
}

/**
 * Certify physical stop latency L_stop,phys <= 30 ms from a captured loopback tone buffer.
 * Finds the LAST sample after abandonIdx where sliding causal RMS (or instant sample magnitude)
 * exceeds the threshold, so brief zero-crossings of the 440 Hz carrier NEVER cause false early passes.
 */
export function analyzeAbandonDecay(loopbackTone, opts = {}) {
  const cfg = { ...DEFAULT_ABANDON_CONFIG, ...opts };
  const errors = [];
  if (cfg.sampleRate !== 48000) {
    errors.push(`sampleRate must be 48000 Hz for abandon qualification (got ${cfg.sampleRate})`);
  }
  if (!Number.isFinite(cfg.relDropDb) || cfg.relDropDb > -40.0) {
    errors.push(`relDropDb (${cfg.relDropDb}) must be a finite number <= -40.0 dB for qualification`);
  }
  if (!Number.isFinite(cfg.maxStopMs) || cfg.maxStopMs <= 0 || cfg.maxStopMs > 30.0) {
    errors.push(`maxStopMs (${cfg.maxStopMs}) must be in (0, 30.0] ms for physical stop qualification`);
  }
  if (!(loopbackTone instanceof Float32Array || loopbackTone instanceof Float64Array || Array.isArray(loopbackTone))) {
    throw new TypeError('loopbackTone must be a numeric array / Float32Array');
  }
  for (let i = 0; i < loopbackTone.length; i++) {
    if (!Number.isFinite(loopbackTone[i])) {
      return { ok: false, errors: [...errors, `non_finite_sample_at_${i}`] };
    }
  }

  let abandonIdx = opts.abandonSample;
  let pulseDetection = null;
  if (!Number.isInteger(abandonIdx)) {
    if (!opts.markerSignal || !opts.pulseRef) {
      throw new RangeError('Provide either integer abandonSample or { markerSignal, pulseRef }');
    }
    pulseDetection = detectAbandonPulse(opts.markerSignal, opts.pulseRef, cfg);
    if (!pulseDetection.ok) {
      return { ok: false, pulseDetection, errors: [...errors, pulseDetection.reason] };
    }
    abandonIdx = pulseDetection.sampleIndex;
  }

  const preWinN = Math.round((cfg.preMeasureWindowMs / 1000) * cfg.sampleRate);
  if (abandonIdx < preWinN) {
    return { ok: false, errors: [...errors, `abandonSample (${abandonIdx}) < preMeasureWindow (${preWinN})`] };
  }
  const effectiveStopCapMs = Math.min(30.0, Number.isFinite(cfg.maxStopMs) && cfg.maxStopMs > 0 ? cfg.maxStopMs : 30.0);
  if (loopbackTone.length - abandonIdx < Math.round((effectiveStopCapMs / 1000) * cfg.sampleRate) + 480) {
    return { ok: false, errors: [...errors, 'capture_post_abandon_window_too_short'] };
  }

  // Steady-state pre-abandon tonal check (50 ms window) PLUS immediate 5 ms full-cycle check right up to abandonIdx
  const preEnd = Math.max(preWinN, abandonIdx - Math.round(0.002 * cfg.sampleRate));
  const preStart = Math.max(0, preEnd - preWinN);
  const preTone = analyzePreTone(loopbackTone, preStart, preEnd, cfg.toneHz, cfg.sampleRate);
  const recentWinN = Math.max(120, Math.round(0.005 * cfg.sampleRate)); // 5 ms = 2.2 full cycles of 440 Hz
  const recentStart = Math.max(0, abandonIdx - recentWinN);
  const recentTone = analyzePreTone(loopbackTone, recentStart, abandonIdx, cfg.toneHz, cfg.sampleRate);
  const preRms = preTone.acRms;
  if (preTone.acRms < cfg.minPreToneRms) {
    errors.push(`pre_abandon_ac_rms_too_low (${preTone.acRms.toFixed(6)} < ${cfg.minPreToneRms})`);
  }
  if (preTone.dcToAcRatio >= cfg.maxDcToAcRatio) {
    errors.push(`pre_abandon_dc_offset_rejected (|mean|/acRms=${preTone.dcToAcRatio.toFixed(3)} >= ${cfg.maxDcToAcRatio})`);
  }
  if (preTone.toneDominance < cfg.minToneDominanceRatio) {
    errors.push(`pre_abandon_${cfg.toneHz}Hz_dominance_too_low (${preTone.toneDominance.toFixed(3)} < ${cfg.minToneDominanceRatio})`);
  }
  if (recentTone.acRms < Math.max(cfg.minPreToneRms, preTone.acRms * 0.5)) {
    errors.push(`pre_abandon_recent_5ms_tone_dropped (${recentTone.acRms.toFixed(6)} vs 50ms ${preTone.acRms.toFixed(6)})`);
  }
  if (recentTone.toneDominance < cfg.minToneDominanceRatio) {
    errors.push(`pre_abandon_recent_5ms_${cfg.toneHz}Hz_dominance_too_low (${recentTone.toneDominance.toFixed(3)} < ${cfg.minToneDominanceRatio})`);
  }

  // Always evaluate -40 dB strictly at <= -40.0 dB (never weakened by caller opts.relDropDb)
  const effectiveRelDb = Number.isFinite(cfg.relDropDb) && cfg.relDropDb <= -40.0 ? cfg.relDropDb : -40.0;
  const thresh40dB = preRms * 10 ** (effectiveRelDb / 20);      // <= -40 dB relative (<= 0.01 * preRms)
  const thresh60dBFS = 10 ** (cfg.absFloorDbfs / 20);          // -60 dBFS absolute (0.001)

  // Compute forward-causal sliding RMS (window [i - W + 1 .. i]) from abandonIdx onward.
  // Because a trailing window of width W lags decay by up to W samples, we use a centered/forward
  // half-cycle-safe RMS window [i .. i + W) of 2.5 ms (1.1 cycles of 440 Hz = 120 samples)
  // so the RMS at index i reflects energy AT AND AFTER sample i (zero lag bias AND immune to 440 Hz zero crossings!).
  const halfCycleSafeN = Math.max(48, Math.round(0.0025 * cfg.sampleRate)); // 120 samples = 2.5 ms (> 1 period of 440 Hz)
  const endIdx = loopbackTone.length - halfCycleSafeN;

  let lastAbove40dB = -1;
  let lastAbove60dBFS = -1;
  let lastNonZero = -1;

  let winSq = 0;
  for (let j = abandonIdx; j < abandonIdx + halfCycleSafeN; j++) {
    winSq += loopbackTone[j] * loopbackTone[j];
  }
  for (let i = abandonIdx; i <= endIdx; i++) {
    if (i > abandonIdx) {
      const outS = loopbackTone[i - 1];
      const inS = loopbackTone[i + halfCycleSafeN - 1];
      winSq = Math.max(0, winSq - outS * outS + inS * inS);
    }
    const r = Math.sqrt(winSq / halfCycleSafeN);
    if (r > thresh40dB) lastAbove40dB = i;
    if (r > thresh60dBFS) lastAbove60dBFS = i;
  }
  for (let i = loopbackTone.length - 1; i >= abandonIdx; i--) {
    if (loopbackTone[i] !== 0) {
      lastNonZero = i;
      break;
    }
  }

  const samplesTo40dB = lastAbove40dB >= abandonIdx ? lastAbove40dB + 1 - abandonIdx : 0;
  const samplesTo60dBFS = lastAbove60dBFS >= abandonIdx ? lastAbove60dBFS + 1 - abandonIdx : 0;
  const samplesToExact0 = lastNonZero >= abandonIdx ? lastNonZero + 1 - abandonIdx : 0;

  const msTo40dB = (samplesTo40dB * 1000) / cfg.sampleRate;
  const msTo60dBFS = (samplesTo60dBFS * 1000) / cfg.sampleRate;
  const msToExact0 = (samplesToExact0 * 1000) / cfg.sampleRate;

  // Residual floor check in the last 30 ms of capture (ensure signal truly settled, not stuck above -40 dB)
  const tailFloorRms = rmsRange(loopbackTone, Math.max(abandonIdx, loopbackTone.length - Math.round(0.03 * cfg.sampleRate)), loopbackTone.length);
  if (tailFloorRms > thresh40dB) {
    errors.push(`post_abandon_floor_never_settled_below_-40dB (tailFloorRms=${tailFloorRms.toFixed(6)} > ${thresh40dB.toFixed(6)})`);
  }
  if (msTo40dB > effectiveStopCapMs) {
    errors.push(`L_stop_40dB (${msTo40dB.toFixed(4)} ms) exceeds ceiling (${effectiveStopCapMs} ms)`);
  }

  const HARD_30MS_SAMPLES = Math.round(0.03 * 48000); // 1440 samples at 48 kHz
  return {
    ok: errors.length === 0,
    sampleRate: cfg.sampleRate,
    abandonSample: abandonIdx,
    pulseDetection,
    preRms: Number(preRms.toFixed(6)),
    preDbfs: Number((20 * Math.log10(Math.max(preRms, 1e-12))).toFixed(2)),
    preToneCheck: {
      toneHz: cfg.toneHz,
      acRms: Number(preTone.acRms.toFixed(6)),
      dcMean: Number(preTone.mean.toFixed(6)),
      toneDominance: Number(preTone.toneDominance.toFixed(4)),
    },
    tailFloorRms: Number(tailFloorRms.toFixed(6)),
    thresholds: {
      minus40dBRelRms: Number(thresh40dB.toFixed(6)),
      minus60dBFSRms: Number(thresh60dBFS.toFixed(6)),
    },
    decay: {
      minus40dB: {
        samples: samplesTo40dB,
        ms: Number(msTo40dB.toFixed(4)),
        passLe30ms: cfg.sampleRate === 48000 && samplesTo40dB <= HARD_30MS_SAMPLES && msTo40dB <= 30.0,
      },
      minus60dBFS: {
        samples: samplesTo60dBFS,
        ms: Number(msTo60dBFS.toFixed(4)),
        passLe30ms: cfg.sampleRate === 48000 && samplesTo60dBFS <= HARD_30MS_SAMPLES && msTo60dBFS <= 30.0,
      },
      exact0: {
        samples: samplesToExact0,
        ms: Number(msToExact0.toFixed(4)),
        passLe30ms: cfg.sampleRate === 48000 && samplesToExact0 <= HARD_30MS_SAMPLES && msToExact0 <= 30.0,
      },
    },
    errors,
  };
}
