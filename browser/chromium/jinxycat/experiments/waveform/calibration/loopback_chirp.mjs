// Option B Capture & Loopback Qualification Kit — Module 1: Log-Swept Chirp Loopback Latency.
// Zero external dependencies. Deterministic Node ESM / Browser compatible.
// Generates >= 25 48 kHz exponential (log-swept) chirps, measures per-chirp acoustic/loopback
// round-trip latency L_sys via normalized cross-correlation with parabolic sub-sample interpolation,
// checks jitter + AudioContext.getOutputTimestamp() consistency, and computes required Slow Path
// horizon H = 250 + L_sys.

export const DEFAULT_CHIRP_CONFIG = Object.freeze({
  sampleRate: 48000,
  numChirps: 25,
  chirpDurationS: 0.04,       // 40 ms log-swept chirp (1920 samples)
  fStartHz: 200,
  fEndHz: 8000,
  amplitude: 0.5,
  leadSilenceS: 0.10,         // 100 ms initial silence
  intervalS: 0.25,            // 250 ms between chirp starts (>= 210 ms quiet guard)
  tailSilenceS: 0.15,         // 150 ms capture tail after last chirp
  maxSearchLagS: 0.15,        // search [0, 150 ms] round-trip
  minSearchLagS: 0.0,
  minPeakCorr: 0.65,          // fail-closed normalized correlation threshold
  minSnrRatio: 4.0,           // peak-to-RMS-sidelobe ratio
  mainLobeGuardSamples: 48,   // 1.0 ms main-lobe guard around primary correlation peak
  maxCompetingPeakRatio: 0.70,// reject any independent competing peak >= 0.70 * peakCorr outside guard
  maxJitterMs: 2.0,           // p95 - p50 jitter bound
  maxSpanMs: 5.0,             // max - min spread bound
  slowPathBaseMs: 250.0,      // required Slow Path base horizon
  requireOutputTimestamps: true,
  minOutputTimestamps: 2,
  maxTimestampDriftMs: 3.0,   // max |contextTime - expected| drift
  maxTimestampMismatchMs: 20.0,
});

function validatePositiveFinite(name, v) {
  if (!Number.isFinite(v) || v <= 0) {
    throw new RangeError(`${name} must be a positive finite number, got ${v}`);
  }
}

/**
 * Generate a single Hann-tapered exponential (log-swept) chirp at sampleRate.
 */
export function generateLogChirp(opts = {}) {
  const cfg = { ...DEFAULT_CHIRP_CONFIG, ...opts };
  validatePositiveFinite('sampleRate', cfg.sampleRate);
  validatePositiveFinite('chirpDurationS', cfg.chirpDurationS);
  validatePositiveFinite('fStartHz', cfg.fStartHz);
  validatePositiveFinite('fEndHz', cfg.fEndHz);
  if (cfg.fEndHz <= cfg.fStartHz || cfg.fEndHz >= cfg.sampleRate / 2) {
    throw new RangeError(`Invalid chirp band [${cfg.fStartHz}, ${cfg.fEndHz}] for rate ${cfg.sampleRate}`);
  }
  const n = Math.max(32, Math.round(cfg.sampleRate * cfg.chirpDurationS));
  const chirp = new Float32Array(n);
  const T = n / cfg.sampleRate;
  const k = Math.log(cfg.fEndHz / cfg.fStartHz);
  const w0 = 2 * Math.PI * cfg.fStartHz * T / k;
  const taperN = Math.max(8, Math.round(n * 0.1));
  for (let i = 0; i < n; i++) {
    const t = i / cfg.sampleRate;
    const ph = w0 * (Math.exp((k * t) / T) - 1);
    let win = 1.0;
    if (i < taperN) win = 0.5 - 0.5 * Math.cos((Math.PI * i) / taperN);
    else if (i >= n - taperN) win = 0.5 - 0.5 * Math.cos((Math.PI * (n - 1 - i)) / taperN);
    chirp[i] = cfg.amplitude * win * Math.sin(ph);
  }
  return chirp;
}

/**
 * Generate a full stimulus train containing >= 25 log-swept chirps at known exact sample starts.
 */
export function generateChirpTrain(opts = {}) {
  const cfg = { ...DEFAULT_CHIRP_CONFIG, ...opts };
  if (!Number.isInteger(cfg.numChirps) || cfg.numChirps < 25) {
    throw new RangeError(`numChirps must be an integer >= 25, got ${cfg.numChirps}`);
  }
  if (cfg.sampleRate !== 48000 && !cfg.allowNon48k) {
    throw new RangeError(`sampleRate must be 48000 Hz (got ${cfg.sampleRate})`);
  }
  const chirp = generateLogChirp(cfg);
  const leadN = Math.round(cfg.leadSilenceS * cfg.sampleRate);
  const stepN = Math.round(cfg.intervalS * cfg.sampleRate);
  const tailN = Math.round(cfg.tailSilenceS * cfg.sampleRate);
  if (stepN <= chirp.length + Math.round(cfg.maxSearchLagS * cfg.sampleRate)) {
    throw new RangeError(
      `intervalS (${cfg.intervalS}s) must exceed chirpDurationS + maxSearchLagS (${cfg.chirpDurationS + cfg.maxSearchLagS}s)`,
    );
  }
  const totalN = leadN + (cfg.numChirps - 1) * stepN + chirp.length + tailN;
  const signal = new Float32Array(totalN);
  const emitSamples = [];
  for (let k = 0; k < cfg.numChirps; k++) {
    const start = leadN + k * stepN;
    emitSamples.push(start);
    signal.set(chirp, start);
  }
  return {
    sampleRate: cfg.sampleRate,
    chirp,
    signal,
    emitSamples,
    config: cfg,
  };
}

/**
 * Exact normalized cross-correlation over [minLag, maxLag] with parabolic peak refinement.
 */
function findChirpLag(captured, emitIdx, chirp, minLag, maxLag, mainLobeGuardSamples = 48) {
  const M = chirp.length;
  let refEnergy = 0;
  for (let j = 0; j < M; j++) refEnergy += chirp[j] * chirp[j];
  const refNorm = Math.sqrt(refEnergy);

  const hiLag = Math.min(maxLag, captured.length - emitIdx - M);
  const loLag = Math.max(minLag, -emitIdx);
  if (hiLag < loLag) {
    return { ok: false, reason: 'capture_too_short' };
  }

  const count = hiLag - loLag + 1;
  const corrs = new Float64Array(count);   // normalized correlation r(lag) in [-1, 1]
  const mfScores = new Float64Array(count); // energy-preserving matched-filter amplitude |dot| / refNorm
  // Precompute prefix sum of squares for O(1) window energy
  const segStart = emitIdx + loLag;
  const segEnd = emitIdx + hiLag + M;
  const prefSq = new Float64Array(segEnd - segStart + 1);
  for (let i = segStart; i < segEnd; i++) {
    const v = captured[i];
    if (!Number.isFinite(v)) return { ok: false, reason: 'non_finite_sample' };
    prefSq[i - segStart + 1] = prefSq[i - segStart] + v * v;
  }

  let bestIdx = 0;
  let bestMf = -1;
  let bestSigned = 0;
  for (let idx = 0; idx < count; idx++) {
    const base = emitIdx + loLag + idx;
    const winEnergy = prefSq[idx + M] - prefSq[idx];
    if (winEnergy <= 1e-18) {
      corrs[idx] = 0;
      mfScores[idx] = 0;
      continue;
    }
    let dot = 0;
    for (let j = 0; j < M; j++) dot += captured[base + j] * chirp[j];
    const r = dot / (refNorm * Math.sqrt(winEnergy));
    const mf = Math.abs(dot) / refNorm;
    corrs[idx] = r;
    mfScores[idx] = mf;
    if (mf > bestMf) {
      bestMf = mf;
      bestSigned = r;
      bestIdx = idx;
    }
  }
  const bestAbs = Math.abs(bestSigned);

  // Parabolic sub-sample interpolation around bestIdx (on matched-filter amplitude)
  let frac = 0;
  if (bestIdx > 0 && bestIdx < count - 1) {
    const y0 = mfScores[bestIdx - 1];
    const y1 = mfScores[bestIdx];
    const y2 = mfScores[bestIdx + 1];
    const denom = y0 - 2 * y1 + y2;
    if (Math.abs(denom) > 1e-12) {
      frac = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / denom));
    }
  }

  // Compute sidelobe RMS AND max independent competing peak (matched-filter energy ratio) outside main-lobe guard
  const guard = Math.max(8, mainLobeGuardSamples);
  const excl = Math.max(guard, Math.round(M * 0.15));
  let sideSq = 0;
  let sideN = 0;
  let maxCompetingMf = 0;
  let maxCompetingLag = null;
  for (let idx = 0; idx < count; idx++) {
    const dist = Math.abs(idx - bestIdx);
    const mf = mfScores[idx];
    if (dist > guard && mf > maxCompetingMf) {
      maxCompetingMf = mf;
      maxCompetingLag = loLag + idx;
    }
    if (dist > excl) {
      sideSq += mf * mf;
      sideN++;
    }
  }
  const sideRms = sideN > 0 ? Math.sqrt(sideSq / sideN) : 1e-6;
  const snrRatio = bestMf / Math.max(sideRms, 1e-9);
  const competingRatio = bestMf > 1e-9 ? maxCompetingMf / bestMf : 0;

  return {
    ok: true,
    lagSamples: loLag + bestIdx + frac,
    intLagSamples: loLag + bestIdx,
    peakCorr: bestAbs,
    polarity: bestSigned >= 0 ? 1 : -1,
    snrRatio,
    maxCompetingCorr: maxCompetingMf,
    maxCompetingLag,
    competingRatio,
  };
}

function quantile(sorted, p) {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * p;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Check AudioContext.getOutputTimestamp() samples collected during playback/capture.
 * Each entry: { contextTime: number, performanceTime: number, expectedContextTime?: number, baseLatency?: number, outputLatency?: number }
 */
export function evaluateOutputTimestamps(timestamps, lSysP50Ms, opts = {}) {
  const cfg = { ...DEFAULT_CHIRP_CONFIG, ...opts };
  if (!Array.isArray(timestamps) || timestamps.length === 0) {
    if (cfg.requireOutputTimestamps !== false) {
      return {
        provided: false,
        ok: false,
        count: 0,
        errors: ['missing_output_timestamps: AudioContext.getOutputTimestamp() samples are required for qualification'],
        warnings: [],
      };
    }
    return { provided: false, ok: true, count: 0, errors: [], warnings: ['no_output_timestamps_provided'] };
  }
  const errors = [];
  const warnings = [];
  if (timestamps.length < (cfg.minOutputTimestamps ?? 2)) {
    errors.push(`insufficient_output_timestamps: need >= ${cfg.minOutputTimestamps ?? 2}, got ${timestamps.length}`);
  }
  let maxDriftMs = 0;
  let prevCtx = -Infinity;
  let prevPerf = -Infinity;
  const reportedLatenciesMs = [];

  for (let i = 0; i < timestamps.length; i++) {
    const t = timestamps[i];
    if (!t || !Number.isFinite(t.contextTime) || !Number.isFinite(t.performanceTime)) {
      errors.push(`timestamp[${i}] has non-finite contextTime or performanceTime`);
      continue;
    }
    if (i > 0) {
      if (t.contextTime <= prevCtx) {
        errors.push(`timestamp[${i}] contextTime not strictly increasing (${t.contextTime} <= ${prevCtx})`);
      }
      if (t.performanceTime <= prevPerf) {
        errors.push(`timestamp[${i}] performanceTime not strictly increasing (${t.performanceTime} <= ${prevPerf})`);
      }
    }
    prevCtx = t.contextTime;
    prevPerf = t.performanceTime;

    if (i > 0 && Number.isFinite(timestamps[0]?.contextTime) && Number.isFinite(timestamps[0]?.performanceTime)) {
      const dCtxMs = (t.contextTime - timestamps[0].contextTime) * 1000;
      const dPerfMs = t.performanceTime - timestamps[0].performanceTime;
      const drift = Math.abs(dCtxMs - dPerfMs);
      if (drift > maxDriftMs) maxDriftMs = drift;
    }
    if (Number.isFinite(t.baseLatency) || Number.isFinite(t.outputLatency)) {
      reportedLatenciesMs.push(((t.baseLatency || 0) + (t.outputLatency || 0)) * 1000);
    }
  }

  if (timestamps.length >= 2) {
    const spanCtx = timestamps[timestamps.length - 1]?.contextTime - timestamps[0]?.contextTime;
    const spanPerf = timestamps[timestamps.length - 1]?.performanceTime - timestamps[0]?.performanceTime;
    if (!Number.isFinite(spanCtx) || spanCtx <= 0 || !Number.isFinite(spanPerf) || spanPerf <= 0) {
      errors.push(`degenerate_output_timestamp_span (contextSpan=${spanCtx}, perfSpan=${spanPerf})`);
    }
  }

  if (maxDriftMs > cfg.maxTimestampDriftMs) {
    errors.push(`contextTime vs performanceTime drift ${maxDriftMs.toFixed(3)} ms > ${cfg.maxTimestampDriftMs} ms`);
  }

  let meanReportedLatencyMs = null;
  let acousticVsReportedDeltaMs = null;
  if (reportedLatenciesMs.length > 0 && Number.isFinite(lSysP50Ms)) {
    meanReportedLatencyMs = reportedLatenciesMs.reduce((a, b) => a + b, 0) / reportedLatenciesMs.length;
    acousticVsReportedDeltaMs = lSysP50Ms - meanReportedLatencyMs;
    if (Math.abs(acousticVsReportedDeltaMs) > cfg.maxTimestampMismatchMs) {
      warnings.push(
        `acoustic L_sys (${lSysP50Ms.toFixed(2)} ms) differs from AudioContext reported latency (${meanReportedLatencyMs.toFixed(2)} ms) by ${acousticVsReportedDeltaMs.toFixed(2)} ms`,
      );
    }
  }

  return {
    provided: true,
    ok: errors.length === 0,
    count: timestamps.length,
    maxDriftMs: Number(maxDriftMs.toFixed(4)),
    meanReportedLatencyMs: meanReportedLatencyMs === null ? null : Number(meanReportedLatencyMs.toFixed(4)),
    acousticVsReportedDeltaMs: acousticVsReportedDeltaMs === null ? null : Number(acousticVsReportedDeltaMs.toFixed(4)),
    errors,
    warnings,
  };
}

/**
 * Analyze a captured 48 kHz loopback buffer against a chirp train generated by generateChirpTrain().
 */
export function analyzeLoopbackChirps(captured, train, opts = {}) {
  const cfg = { ...DEFAULT_CHIRP_CONFIG, ...train.config, ...opts };
  if (!(captured instanceof Float32Array || captured instanceof Float64Array || Array.isArray(captured))) {
    throw new TypeError('captured must be a numeric array / Float32Array');
  }
  if (!train || !Array.isArray(train.emitSamples) || train.emitSamples.length < 25) {
    throw new RangeError('train must contain >= 25 emitSamples');
  }
  if (!train.chirp || train.chirp.length < 32) {
    throw new RangeError('train.chirp must have length >= 32');
  }
  const minLag = Math.round(cfg.minSearchLagS * cfg.sampleRate);
  const maxLag = Math.round(cfg.maxSearchLagS * cfg.sampleRate);
  const perChirp = [];
  const validLags = [];
  const errors = [];

  if (cfg.sampleRate !== 48000) {
    errors.push(`sampleRate must be 48000 Hz for loopback qualification (got ${cfg.sampleRate})`);
  }
  if (train.sampleRate !== undefined && train.sampleRate !== 48000) {
    errors.push(`train.sampleRate must be 48000 Hz for loopback qualification (got ${train.sampleRate})`);
  }
  if (opts.sampleRate !== undefined && opts.sampleRate !== 48000) {
    errors.push(`opts.sampleRate must be 48000 Hz for loopback qualification (got ${opts.sampleRate})`);
  }

  // Enforce strictly increasing, non-overlapping chirp emitSamples (no duplicate emit indices!)
  const minEmitSpacing = train.chirp.length + Math.max(0, maxLag - minLag);
  for (let k = 0; k < train.emitSamples.length; k++) {
    const cur = train.emitSamples[k];
    if (!Number.isInteger(cur) || cur < 0) {
      errors.push(`emitSamples[${k}] must be a non-negative integer, got ${cur}`);
      break;
    }
    if (k > 0) {
      const prev = train.emitSamples[k - 1];
      if (cur <= prev) {
        errors.push(`duplicate_or_non_increasing_emitSamples: emitSamples[${k}]=${cur} <= emitSamples[${k - 1}]=${prev}`);
        break;
      }
      if (cur - prev < minEmitSpacing) {
        errors.push(`overlapping_emitSamples: spacing ${cur - prev} < required ${minEmitSpacing} samples`);
        break;
      }
    }
  }

  for (let k = 0; k < train.emitSamples.length; k++) {
    const emitIdx = train.emitSamples[k];
    const r = findChirpLag(captured, emitIdx, train.chirp, minLag, maxLag, cfg.mainLobeGuardSamples);
    const ambiguous = r.ok && r.competingRatio >= cfg.maxCompetingPeakRatio;
    const valid = r.ok && !ambiguous && r.peakCorr >= cfg.minPeakCorr && r.snrRatio >= cfg.minSnrRatio;
    perChirp.push({
      index: k,
      emitSample: emitIdx,
      valid,
      lagSamples: r.ok ? Number(r.lagSamples.toFixed(4)) : null,
      lagMs: r.ok ? Number(((r.lagSamples * 1000) / cfg.sampleRate).toFixed(4)) : null,
      peakCorr: r.ok ? Number(r.peakCorr.toFixed(4)) : null,
      snrRatio: r.ok ? Number(r.snrRatio.toFixed(2)) : null,
      competingRatio: r.ok ? Number(r.competingRatio.toFixed(4)) : null,
      competingLagSamples: r.ok ? r.maxCompetingLag : null,
      polarity: r.ok ? r.polarity : null,
      reason: valid
        ? null
        : ambiguous
          ? `ambiguous_competing_peak(ratio=${r.competingRatio.toFixed(3)},competingLag=${r.maxCompetingLag})`
          : (r.reason ?? `low_corr_or_snr(corr=${r.peakCorr?.toFixed(3)},snr=${r.snrRatio?.toFixed(2)})`),
    });
    if (valid) validLags.push(r.lagSamples);
  }

  if (validLags.length < train.emitSamples.length) {
    errors.push(`only ${validLags.length}/${train.emitSamples.length} chirps passed correlation/SNR gates`);
  }
  if (validLags.length < 25) {
    errors.push(`fewer than 25 valid chirps (${validLags.length})`);
  }

  const sorted = [...validLags].sort((a, b) => a - b);
  const toMs = (s) => (s * 1000) / cfg.sampleRate;
  const p50Samples = quantile(sorted, 0.5);
  const p95Samples = quantile(sorted, 0.95);
  const minSamples = sorted[0] ?? NaN;
  const maxSamples = sorted[sorted.length - 1] ?? NaN;
  const meanSamples = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : NaN;
  const variance = sorted.length
    ? sorted.reduce((a, b) => a + (b - meanSamples) ** 2, 0) / sorted.length
    : NaN;
  const stdSamples = Math.sqrt(variance);

  const lSysP50Ms = toMs(p50Samples);
  const lSysP95Ms = toMs(p95Samples);
  const lSysMinMs = toMs(minSamples);
  const lSysMaxMs = toMs(maxSamples);
  const jitterP95MinusP50Ms = lSysP95Ms - lSysP50Ms;
  const spreadMaxMinusMinMs = lSysMaxMs - lSysMinMs;

  if (!Number.isFinite(jitterP95MinusP50Ms) || jitterP95MinusP50Ms > cfg.maxJitterMs) {
    errors.push(`jitter (p95 - p50 = ${jitterP95MinusP50Ms.toFixed(4)} ms) exceeds ${cfg.maxJitterMs} ms`);
  }
  if (!Number.isFinite(spreadMaxMinusMinMs) || spreadMaxMinusMinMs > cfg.maxSpanMs) {
    errors.push(`spread (max - min = ${spreadMaxMinusMinMs.toFixed(4)} ms) exceeds ${cfg.maxSpanMs} ms`);
  }

  const tsCheck = evaluateOutputTimestamps(opts.outputTimestamps, lSysP50Ms, cfg);
  if (!tsCheck.ok) errors.push(...tsCheck.errors);

  const requiredHorizonP50Ms = cfg.slowPathBaseMs + lSysP50Ms;
  const requiredHorizonP95Ms = cfg.slowPathBaseMs + lSysP95Ms;

  return {
    ok: errors.length === 0,
    sampleRate: cfg.sampleRate,
    chirpsTotal: train.emitSamples.length,
    chirpsValid: validLags.length,
    lSysSamples: {
      min: Number(minSamples.toFixed(4)),
      p50: Number(p50Samples.toFixed(4)),
      p95: Number(p95Samples.toFixed(4)),
      max: Number(maxSamples.toFixed(4)),
      std: Number(stdSamples.toFixed(4)),
    },
    lSysMs: {
      min: Number(lSysMinMs.toFixed(4)),
      p50: Number(lSysP50Ms.toFixed(4)),
      p95: Number(lSysP95Ms.toFixed(4)),
      max: Number(lSysMaxMs.toFixed(4)),
      std: Number(toMs(stdSamples).toFixed(4)),
    },
    jitterMs: {
      p95MinusP50: Number(jitterP95MinusP50Ms.toFixed(4)),
      maxMinusMin: Number(spreadMaxMinusMinMs.toFixed(4)),
    },
    slowPathHorizonMs: {
      baseMs: cfg.slowPathBaseMs,
      fromP50: Number(requiredHorizonP50Ms.toFixed(4)),
      fromP95: Number(requiredHorizonP95Ms.toFixed(4)),
    },
    outputTimestampCheck: tsCheck,
    errors,
    perChirp,
  };
}
