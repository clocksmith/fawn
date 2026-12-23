// Real-time anticipatory speech accompaniment engine (Jinxycat Unison v2).
// Zero external dependencies. Runs identically in Browser AudioWorklet and Node.js.
//
// Four pillars:
//  1. 5 ms hop, 21-23 ms Hann radix-2 FFT -> 20 CMN log-Mel bands + 20 ms delta + adaptive VAD
//  2. Causal full-utterance forward-algorithm HMM + joint (position, velocity) anticipatory filter
//     with automatic analysis/buffering group-delay compensation
//  3. Artifact-free 2-grain COLA Hann WSOLA time-scaler + real-time pitch harmony + DTW cross-voice warp
//  4. 6 ms sliding-RMS hysteresis stop gate (~20 ms crisp stop, zero vowel/consonant chopping)

export const HOP_MS = 5;

// ---- Fast zero-allocation radix-2 real FFT (N = 1024) ----
const FFT_N = 1024;
const FFT_HALF = FFT_N >> 1;
const BITREV = new Uint16Array(FFT_N);
const COS_TBL = new Float32Array(FFT_HALF);
const SIN_TBL = new Float32Array(FFT_HALF);
const HANN_FFT = new Float32Array(FFT_N);

{
  let bits = 0;
  for (let n = FFT_N; n > 1; n >>= 1) bits++;
  for (let i = 0; i < FFT_N; i++) {
    let r = 0, x = i;
    for (let b = 0; b < bits; b++) { r = (r << 1) | (x & 1); x >>= 1; }
    BITREV[i] = r;
    HANN_FFT[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_N);
  }
  for (let i = 0; i < FFT_HALF; i++) {
    const ang = (-2 * Math.PI * i) / FFT_N;
    COS_TBL[i] = Math.cos(ang);
    SIN_TBL[i] = Math.sin(ang);
  }
}

function fftInPlace(re, im) {
  for (let i = 0; i < FFT_N; i++) {
    const j = BITREV[i];
    if (j > i) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= FFT_N; len <<= 1) {
    const half = len >> 1;
    const step = FFT_N / len;
    for (let i = 0; i < FFT_N; i += len) {
      for (let j = 0; j < half; j++) {
        const idx = j * step;
        const wr = COS_TBL[idx], wi = SIN_TBL[idx];
        const u = i + j, v = u + half;
        const vr = re[v] * wr - im[v] * wi;
        const vi = re[v] * wi + im[v] * wr;
        re[v] = re[u] - vr;
        im[v] = im[u] - vi;
        re[u] += vr;
        im[u] += vi;
      }
    }
  }
}

// ---- Sparse 20-band Mel filterbank ----
const N_MEL = 20;
const DELTA_LAG = 4; // 4 * 5 ms = 20 ms causal spectral velocity span
const melBankCache = new Map();

function hzToMel(hz) { return 2595 * Math.log10(1 + hz / 700); }
function melToHz(mel) { return 700 * (10 ** (mel / 2595) - 1); }

function getMelBank(rate) {
  let bank = melBankCache.get(rate);
  if (bank) return bank;
  const fMin = 120;
  const fMax = Math.min(7600, rate * 0.45);
  const mMin = hzToMel(fMin), mMax = hzToMel(fMax);
  const bins = new Float32Array(N_MEL + 2);
  for (let i = 0; i < N_MEL + 2; i++) {
    const hz = melToHz(mMin + (i / (N_MEL + 1)) * (mMax - mMin));
    bins[i] = (hz * FFT_N) / rate;
  }
  const filters = [];
  for (let m = 0; m < N_MEL; m++) {
    const left = bins[m], center = bins[m + 1], right = bins[m + 2];
    const start = Math.max(1, Math.floor(left));
    const end = Math.min(FFT_HALF - 1, Math.ceil(right));
    const weights = new Float32Array(Math.max(1, end - start + 1));
    for (let k = start; k <= end; k++) {
      let w = 0;
      if (k >= left && k <= center && center > left) w = (k - left) / (center - left);
      else if (k > center && k <= right && right > center) w = (right - k) / (right - center);
      weights[k - start] = w;
    }
    filters.push({start, weights});
  }
  const hfSplitBin = Math.min(FFT_HALF - 1, Math.max(2, Math.round((2400 * FFT_N) / rate)));
  bank = {filters, hfSplitBin};
  melBankCache.set(rate, bank);
  return bank;
}

export class MelFrontend {
  constructor(rate) {
    this.rate = rate;
    this.hop = Math.round((rate * HOP_MS) / 1000);
    this.bank = getMelBank(rate);
    // 1st-order ~320 Hz high-pass filter removes 60 Hz hum & room rumble (+6-10 dB speech SNR)
    this.hpAlpha = Math.exp((-2 * Math.PI * 320) / rate);
    this.hpPrevX = 0;
    this.hpPrevY = 0;
    this.ring = new Float32Array(FFT_N);
    this.re = new Float32Array(FFT_N);
    this.im = new Float32Array(FFT_N);
    this.power = new Float32Array(FFT_HALF + 1);
    this.mel = new Float32Array(N_MEL);
    this.hist = Array.from({length: DELTA_LAG}, () => new Float32Array(N_MEL));
    this.histPtr = 0;
    this.histCount = 0;
    // Pre-allocated 4x-decimated buffer for zero-allocation pitch & voicing estimation (75-380 Hz)
    this.decimLen = FFT_N >> 2;
    this.decim = new Float32Array(this.decimLen);
    this.pitchMinLag = Math.max(4, Math.floor((rate / 4) / 380));
    this.pitchMaxLag = Math.min(this.decimLen - 32, Math.ceil((rate / 4) / 75));
  }

  reset() {
    this.ring.fill(0);
    this.hpPrevX = 0;
    this.hpPrevY = 0;
    for (const h of this.hist) h.fill(0);
    this.histPtr = 0;
    this.histCount = 0;
  }

  push(samples, copy = false) {
    const n = samples.length;
    if (n >= FFT_N) {
      this.ring.set(samples.subarray(n - FFT_N));
    } else {
      this.ring.copyWithin(0, n);
      this.ring.set(samples, FFT_N - n);
    }

    // Raw RMS + high-pass speech-band RMS (immune to low-frequency room/HVAC rumble)
    let hopPow = 0, hpPow = 0;
    let px = this.hpPrevX, py = this.hpPrevY;
    const a = this.hpAlpha;
    for (let i = 0; i < n; i++) {
      const x = samples[i];
      hopPow += x * x;
      const y = a * (py + x - px);
      px = x; py = y;
      hpPow += y * y;
    }
    this.hpPrevX = px; this.hpPrevY = py;
    const rms = Math.sqrt(hopPow / Math.max(1, n));
    const hpRms = Math.sqrt(hpPow / Math.max(1, n));

    // Normalize window before FFT so log-Mel shape is 100% invariant from -60 dBFS to 0 dBFS
    const {ring, re, im, power, mel} = this;
    let winPow = 1e-12;
    for (let i = 0; i < FFT_N; i++) winPow += ring[i] * ring[i];
    const invGain = 1 / Math.sqrt(winPow / FFT_N);
    let prev = ring[0] * invGain;
    for (let i = 0; i < FFT_N; i++) {
      const cur = ring[i] * invGain;
      re[i] = (cur - 0.97 * prev) * HANN_FFT[i];
      im[i] = 0;
      prev = cur;
    }
    fftInPlace(re, im);

    let totalPow = 1e-12, hfPow = 0;
    const hfBin = this.bank.hfSplitBin;
    for (let k = 1; k <= FFT_HALF; k++) {
      const p = re[k] * re[k] + im[k] * im[k];
      power[k] = p;
      totalPow += p;
      if (k >= hfBin) hfPow += p;
    }
    const hfRatio = hfPow / totalPow;

    const filters = this.bank.filters;
    let sum = 0;
    for (let m = 0; m < N_MEL; m++) {
      const {start, weights} = filters[m];
      let e = 1e-9;
      for (let j = 0; j < weights.length; j++) e += power[start + j] * weights[j];
      const v = Math.log(e);
      mel[m] = v;
      sum += v;
    }
    const mean = sum / N_MEL;
    let varSum = 0;
    for (let m = 0; m < N_MEL; m++) {
      const d = mel[m] - mean;
      mel[m] = d;
      varSum += d * d;
    }
    const invStd = 1 / (Math.sqrt(varSum / N_MEL) + 0.5);
    let sNormSq = 0;
    const s = copy ? new Float32Array(N_MEL) : (this._s ??= new Float32Array(N_MEL));
    const delta = copy ? new Float32Array(N_MEL) : (this._delta ??= new Float32Array(N_MEL));
    for (let m = 0; m < N_MEL; m++) {
      const v = mel[m] * invStd;
      s[m] = v;
      sNormSq += v * v;
    }
    const invSNorm = 1 / (Math.sqrt(sNormSq) || 1);
    for (let m = 0; m < N_MEL; m++) s[m] *= invSNorm;

    // Causal 20 ms delta
    let dNormSq = 0;
    if (this.histCount > 0) {
      const refHist = this.histCount >= DELTA_LAG ? this.hist[this.histPtr] : this.hist[0];
      for (let m = 0; m < N_MEL; m++) {
        const dv = 0.5 * (s[m] - refHist[m]);
        delta[m] = dv;
        dNormSq += dv * dv;
      }
    } else {
      delta.fill(0);
    }
    const dMag = Math.sqrt(dNormSq);
    if (dMag > 1e-6) {
      const invD = 1 / dMag;
      for (let m = 0; m < N_MEL; m++) delta[m] *= invD;
    }

    this.hist[this.histPtr].set(s);
    this.histPtr = (this.histPtr + 1) % DELTA_LAG;
    if (this.histCount < DELTA_LAG) this.histCount++;

    // Zero-allocation normalized autocorrelation on 4x-decimated ring (75-380 Hz)
    // Provides voicing strength (0..1) and F0 estimate (Hz) for Stage 1 onset & expression.
    let voicing = 0, pitchHz = 0;
    if (hpRms >= 0.0004) {
      const dec = this.decim;
      const dLen = this.decimLen;
      let dMean = 0;
      for (let i = 0; i < dLen; i++) {
        const b = i << 2;
        const v = 0.25 * (ring[b] + ring[b + 1] + ring[b + 2] + ring[b + 3]);
        dec[i] = v;
        dMean += v;
      }
      dMean /= dLen;
      for (let i = 0; i < dLen; i++) dec[i] -= dMean;

      const minL = this.pitchMinLag;
      const maxL = this.pitchMaxLag;
      let bestCorr = 0, bestLag = 0;
      let prevC = 0, prevLag = 0, peakC = 0;
      // Compute lag-normalized correlation (immune to window taper bias)
      for (let lag = minL; lag <= maxL; lag++) {
        const span = dLen - lag;
        let dot = 0, e0 = 1e-12, e1 = 1e-12;
        for (let i = 0; i < span; i++) {
          const a = dec[i], b = dec[i + lag];
          dot += a * b;
          e0 += a * a;
          e1 += b * b;
        }
        const c = dot / Math.sqrt(e0 * e1);
        if (c > bestCorr) {
          bestCorr = c;
          bestLag = lag;
        }
        // Track first strong local peak (>= 0.85 * global best later) to avoid subharmonic halving
        if (lag > minL + 1 && prevC > 0.45 && prevC >= c && prevC >= peakC) {
          if (peakC === 0) { peakC = prevC; prevLag = lag - 1; }
        }
        prevC = c;
      }
      voicing = Math.max(0, Math.min(1, bestCorr));
      const chosenLag = (peakC >= bestCorr * 0.88 && prevLag > 0) ? prevLag : bestLag;
      if (voicing >= 0.35 && chosenLag > 0) {
        pitchHz = (this.rate / 4) / chosenLag;
      }
    }

    return {s, delta, dMag, rms, hpRms, hfRatio, voicing, pitchHz};
  }
}

function frameDistance(a, b, crossSpeaker = false) {
  let dotS = 0, dotD = 0;
  const as = a.s, bs = b.s, ad = a.delta, bd = b.delta;
  for (let m = 0; m < N_MEL; m++) {
    dotS += as[m] * bs[m];
    dotD += ad[m] * bd[m];
  }
  const dS = Math.max(0, 1 - dotS);
  const dD = (a.dMag > 0.04 && b.dMag > 0.04) ? Math.max(0, 1 - dotD) : 0.25;
  const dHf = Math.abs(a.hfRatio - b.hfRatio);
  if (crossSpeaker) {
    const dEnv = Math.abs(Math.log((a.rms + 0.004) / (b.rms + 0.004))) * 0.28;
    return 0.65 * dS + 0.45 * dD + 0.85 * dHf + dEnv;
  }
  return 1.15 * dS + 0.55 * dD + 0.55 * dHf;
}

export function extractSequence(samples, rate) {
  const fe = new MelFrontend(rate);
  const hop = fe.hop;
  const frames = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    frames.push(fe.push(samples.subarray(i, i + hop), true));
  }
  return frames;
}

// Offline DTW mapping ref frame j -> fractional partner frame index.
// Decouples tracking (against your own voice) from synthesis (alternate take or different speaker).
export function alignPartnerWarp(refFrames, partnerFrames, crossSpeaker = true) {
  const N = refFrames.length;
  const M = partnerFrames.length;
  if (!N || !M) return new Float32Array(0);

  // Downsample by 2 (10 ms grid) for blazing-fast O(N*M/4) offline DTW, then upsample smoothly
  const step = N > 300 || M > 300 ? 2 : 1;
  const sub = (arr) => {
    const vals = arr.map(f => f.rms).sort((a, b) => a - b);
    const scale = Math.max(0.01, vals[Math.floor(vals.length * 0.95)] || 0.1);
    const out = [];
    for (let i = 0; i < arr.length; i += step) out.push({...arr[i], rms: arr[i].rms / scale});
    return out;
  };
  const A = sub(refFrames);
  const B = sub(partnerFrames);
  const nA = A.length, nB = B.length;

  const dp = new Float32Array((nA + 1) * (nB + 1)).fill(1e9);
  const ptr = new Uint8Array((nA + 1) * (nB + 1));
  const width = nB + 1;
  dp[0] = 0;

  const ratio = nB / nA;
  const band = Math.max(25, Math.round(Math.max(nA, nB) * 0.35));

  for (let i = 1; i <= nA; i++) {
    const center = Math.round(i * ratio);
    const jLo = Math.max(1, center - band);
    const jHi = Math.min(nB, center + band);
    for (let j = jLo; j <= jHi; j++) {
      const cost = frameDistance(A[i - 1], B[j - 1], crossSpeaker);
      const cDiag = dp[(i - 1) * width + (j - 1)];
      const cUp = dp[(i - 1) * width + j] + 0.18;
      const cLeft = dp[i * width + (j - 1)] + 0.18;
      let best = cDiag, move = 0;
      if (cUp < best) { best = cUp; move = 1; }
      if (cLeft < best) { best = cLeft; move = 2; }
      dp[i * width + j] = best + cost;
      ptr[i * width + j] = move;
    }
  }

  const sumJ = new Float64Array(nA);
  const cntJ = new Uint32Array(nA);
  let i = nA, j = nB;
  while (i > 0 && j > 0) {
    sumJ[i - 1] += j - 1;
    cntJ[i - 1]++;
    const m = ptr[i * width + j];
    if (m === 0) { i--; j--; }
    else if (m === 1) i--;
    else j--;
  }
  const coarse = new Float32Array(nA);
  let last = 0;
  for (let k = 0; k < nA; k++) {
    if (cntJ[k] > 0) last = (sumJ[k] / cntJ[k]) * step;
    coarse[k] = Math.min(M - 1, last);
  }

  // Upsample back to full N-frame resolution with linear interpolation + smoothing
  const raw = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    const pos = k / step;
    const i0 = Math.min(nA - 1, Math.floor(pos));
    const i1 = Math.min(nA - 1, i0 + 1);
    const f = pos - i0;
    raw[k] = coarse[i0] + f * (coarse[i1] - coarse[i0]);
  }
  const smooth = new Float32Array(N);
  for (let k = 0; k < N; k++) {
    let acc = 0, wSum = 0;
    for (let d = -3; d <= 3; d++) {
      const idx = Math.max(0, Math.min(N - 1, k + d));
      const w = 4 - Math.abs(d);
      acc += raw[idx] * w;
      wSum += w;
    }
    smooth[k] = acc / wSum;
  }
  for (let k = 1; k < N; k++) {
    if (smooth[k] < smooth[k - 1]) smooth[k] = smooth[k - 1];
  }
  return smooth;
}

// Trim leading/trailing silence cleanly using high-pass speech-band SNR (works even at -40 dBFS!)
export function trimTake(samples, rate) {
  const hop = Math.round((rate * HOP_MS) / 1000);
  const a = Math.exp((-2 * Math.PI * 320) / rate);
  const rmsList = [];
  let px = 0, py = 0;
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let e = 0;
    for (let j = i; j < i + hop; j++) {
      const x = samples[j];
      const y = a * (py + x - px);
      px = x; py = y;
      e += y * y;
    }
    rmsList.push(Math.sqrt(e / hop));
  }
  if (!rmsList.length) return samples;
  const sorted = [...rmsList].sort((a, b) => a - b);
  const peak = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const noise = Math.min(peak * 0.25, sorted[Math.floor(sorted.length * 0.15)] || 0.0002);
  const thresh = Math.max(0.0008, noise * 2.8, peak * 0.08);
  let first = -1, last = -1;
  for (let i = 0; i < rmsList.length; i++) {
    if (rmsList[i] >= thresh) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0) return samples;
  const startSample = Math.max(0, (first - 3) * hop);
  const endSample = Math.min(samples.length, (last + 4) * hop);
  return samples.slice(startSample, endSample);
}

// Prepare a self-contained Unison template (works on ANY sentence, ANY mic level, & optional partner take!)
export function prepareUnison(take, rate, options = {}) {
  const hop = Math.round((rate * HOP_MS) / 1000);
  const frames = extractSequence(take, rate);
  if (frames.length < 20) throw Error('Template too short (need at least 100 ms of speech).');

  const hpSorted = frames.map(f => f.hpRms).sort((a, b) => a - b);
  const peakRms = hpSorted[Math.floor(hpSorted.length * 0.95)] || 0.01;
  const quietFloor = Math.max(0.00015, Math.min(0.01, hpSorted[Math.floor(hpSorted.length * 0.08)] || 0.0005));
  const activeThresh = Math.max(0.0005, quietFloor * 2.2, peakRms * 0.06);

  const rawActive = frames.map(f => f.hpRms >= activeThresh);
  const active = new Uint8Array(frames.length);
  for (let i = 0; i < frames.length; i++) {
    if (rawActive[i] || rawActive[i - 1] || rawActive[i + 1] || rawActive[i - 2] || rawActive[i + 2]) {
      active[i] = 1;
    }
  }
  let firstActive = 0, lastActive = frames.length - 1;
  for (let i = 0; i < frames.length; i++) { if (active[i]) { firstActive = i; break; } }
  for (let i = frames.length - 1; i >= 0; i--) { if (active[i]) { lastActive = i; break; } }

  // Stage 1 opening-"I" signature: locate true voiced onset (avoiding pre-speech edge noise)
  // and measure median opening pitch and loudness for initial delivery estimation.
  let firstVoiced = firstActive;
  for (let i = firstActive; i <= Math.min(lastActive, firstActive + 40); i++) {
    if (active[i] && frames[i].voicing >= 0.38) { firstVoiced = i; break; }
  }
  const openPitches = [], openRmsVals = [];
  const openEndIdx = Math.min(lastActive, firstVoiced + 45);
  for (let i = firstVoiced; i <= openEndIdx; i++) {
    if (active[i]) {
      openRmsVals.push(frames[i].hpRms);
      if (frames[i].pitchHz > 0) openPitches.push(frames[i].pitchHz);
    }
  }
  openPitches.sort((a, b) => a - b);
  openRmsVals.sort((a, b) => a - b);
  const openingPitchHz = openPitches.length ? openPitches[Math.floor(openPitches.length * 0.5)] : 0;
  const openingRms = openRmsVals.length ? openRmsVals[Math.floor(openRmsVals.length * 0.5)] : peakRms * 0.5;

  // Precompute silence-gap skip topology (Bakis optional-pause arcs) so live continuous
  // speech glides cleanly past internal pauses recorded in the template (e.g. 285-480 ms gaps).
  const M = frames.length;
  const gapSkipFrom = new Int32Array(M).fill(-1);
  const nextActiveAfter = new Int32Array(M);
  let nextAct = lastActive;
  for (let i = M - 1; i >= 0; i--) {
    if (active[i]) nextAct = i;
    nextActiveAfter[i] = nextAct;
  }
  let gStart = -1;
  for (let i = firstActive; i <= lastActive; i++) {
    if (!active[i] && gStart < 0) {
      gStart = i;
    } else if (active[i] && gStart >= 0) {
      if (i - gStart >= 3 && gStart > firstActive) {
        const launch = gStart - 1;
        const landHi = Math.min(lastActive, i + 3);
        for (let land = i; land <= landHi; land++) {
          if (gapSkipFrom[land] < 0) gapSkipFrom[land] = launch;
        }
      }
      gStart = -1;
    }
  }
  let firstGapEnd = -1;
  for (let i = firstVoiced + 4; i <= Math.min(lastActive, firstVoiced + 130); i++) {
    if (gapSkipFrom[i] >= 0) { firstGapEnd = i; break; }
  }

  let partnerTake = take;
  let warpMap = null;
  if (options.partnerTake && options.partnerTake.length >= hop * 20) {
    partnerTake = options.partnerTake;
    const pFrames = extractSequence(partnerTake, rate);
    warpMap = alignPartnerWarp(frames, pFrames, options.crossSpeaker !== false);
  }

  // A quiet interval in the saved take is a possible closure, not a
  // prediction that the speaker will actually make the next consonant.
  const releases = [];
  if (options.followDelivery && !warpMap) {
    let quiet = 0;
    for (let i = firstActive; i <= lastActive; i++) {
      if (!rawActive[i]) { quiet++; continue; }
      if (quiet >= 4 && i - quiet > firstActive) releases.push({start: i - quiet, end: i});
      quiet = 0;
    }
  }
  const sFlat = new Float32Array(M * N_MEL);
  const dFlat = new Float32Array(M * N_MEL);
  const dMag = new Float32Array(M);
  const rms = new Float32Array(M);
  const hfRatio = new Float32Array(M);
  for (let i = 0; i < M; i++) {
    sFlat.set(frames[i].s, i * N_MEL);
    dFlat.set(frames[i].delta, i * N_MEL);
    dMag[i] = frames[i].dMag;
    rms[i] = frames[i].rms;
    hfRatio[i] = frames[i].hfRatio;
  }

  return {
    unison: true,
    releases,
    referenceHz: options.followDelivery ? Float32Array.from(frames,
      f => f.voicing >= 0.55 ? f.pitchHz : 0) : null,
    rate,
    hop,
    length: M,
    take,
    partnerTake,
    warpMap,
    sFlat,
    dFlat,
    dMag,
    rms,
    hfRatio,
    active,
    gapSkipFrom,
    nextActiveAfter,
    peakRms,
    quietFloor,
    firstActive,
    lastActive,
    firstVoiced,
    firstGapEnd,
    openingPitchHz,
    openingRms,
  };
}

// ---- Artifact-free 2-grain COLA Hann WSOLA Synthesizer + Real-Time Harmony ----
export class WSOLASynth {
  constructor(partnerTake, rate, pitchSemitones = 0) {
    this.src = partnerTake;
    this.readLimit = partnerTake.length;
    this.rate = rate;
    this.winLen = Math.round(rate * 0.024) & ~1; // even, ~24 ms
    this.half = this.winLen >> 1;                // 12 ms exact 50% COLA overlap
    this.tol = Math.round(rate * 0.005);         // ±5 ms correlation phase search
    this.win = new Float32Array(this.winLen);
    for (let i = 0; i < this.winLen; i++) {
      this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.winLen);
    }
    this.setPitch(pitchSemitones);
    this.reset();
  }

  setPitch(semitones = 0) {
    this.pitchSemitones = semitones;
    this.pitchRatio = Math.pow(2, semitones / 12);
  }

  reset(startSample = 0) {
    const maxStart = Math.max(0, this.src.length - this.winLen - 2);
    const s = Math.max(0, Math.min(maxStart, startSample));
    this.gA = {start: s, phase: 0, ratio: this.pitchRatio};
    this.gB = {start: s, phase: this.half, ratio: this.pitchRatio};
    this.active = false;
  }

  resumeAt(sample) {
    this.reset(sample);
    this.gB.start -= this.half * this.pitchRatio;
    this.active = true;
  }

  _readSample(pos) {
    const src = this.src;
    const maxIdx = src.length - 2;
    if (pos < 0 || pos > maxIdx || pos >= this.readLimit - 1) return 0;
    const i = pos | 0;
    const frac = pos - i;
    return src[i] + frac * (src[i + 1] - src[i]);
  }

  _bestStart(target, nat) {
    const src = this.src;
    const maxStart = src.length - Math.ceil(this.winLen * Math.max(1, this.pitchRatio)) - 2;
    if (maxStart <= 0) return 0;
    const clampedTarget = Math.max(0, Math.min(maxStart, Math.round(target)));
    const clampedNat = Math.max(0, Math.min(maxStart, Math.round(nat)));

    if (Math.abs(clampedTarget - clampedNat) <= Math.round(this.rate * 0.0018) &&
        Math.abs(this.pitchRatio - 1) < 1e-4) {
      return clampedNat;
    }

    const half = this.half;
    const tol = this.tol;
    const lo = Math.max(0, clampedTarget - tol);
    const hi = Math.min(maxStart, clampedTarget + tol);

    let bestPos = clampedTarget, bestScore = -1e9;
    let natEnergy = 1e-9;
    for (let k = 0; k < half; k += 4) {
      const v = src[clampedNat + k];
      natEnergy += v * v;
    }

    for (let cand = lo; cand <= hi; cand += 4) {
      let dot = 0, candEnergy = 1e-9;
      for (let k = 0; k < half; k += 4) {
        const a = src[clampedNat + k];
        const b = src[cand + k];
        dot += a * b;
        candEnergy += b * b;
      }
      const corr = dot / Math.sqrt(natEnergy * candEnergy);
      const score = corr - 0.04 * Math.abs(cand - clampedTarget) / Math.max(1, tol);
      if (score > bestScore) { bestScore = score; bestPos = cand; }
    }

    const fLo = Math.max(lo, bestPos - 3);
    const fHi = Math.min(hi, bestPos + 3);
    for (let cand = fLo; cand <= fHi; cand++) {
      let dot = 0, candEnergy = 1e-9;
      for (let k = 0; k < half; k += 2) {
        const a = src[clampedNat + k];
        const b = src[cand + k];
        dot += a * b;
        candEnergy += b * b;
      }
      const corr = dot / Math.sqrt(natEnergy * candEnergy);
      if (corr > bestScore) { bestScore = corr; bestPos = cand; }
    }
    return bestPos;
  }

  renderBlock(out, startTarget, endTarget) {
    const n = out.length;
    if (!this.active) {
      const maxStart = Math.max(0, this.src.length - this.winLen - 2);
      const s = Math.max(0, Math.min(maxStart, startTarget));
      this.gA = {start: s, phase: 0, ratio: this.pitchRatio};
      this.gB = {start: s, phase: this.half, ratio: this.pitchRatio};
      this.active = true;
    }
    const {win, winLen, pitchRatio, gA, gB} = this;
    const delta = (endTarget - startTarget) / Math.max(1, n);

    for (let i = 0; i < n; i++) {
      const curTarget = startTarget + delta * i;

      if (gA.phase === 0) {
        const nat = gB.start + gB.phase * gB.ratio;
        gA.ratio = pitchRatio;
        gA.start = this._bestStart(curTarget, nat);
      }
      if (gB.phase === 0) {
        const nat = gA.start + gA.phase * gA.ratio;
        gB.ratio = pitchRatio;
        gB.start = this._bestStart(curTarget, nat);
      }

      const aVal = this._readSample(gA.start + gA.phase * gA.ratio) * win[gA.phase];
      const bVal = this._readSample(gB.start + gB.phase * gB.ratio) * win[gB.phase];
      out[i] = aVal + bVal;

      if (++gA.phase >= winLen) gA.phase = 0;
      if (++gB.phase >= winLen) gB.phase = 0;
    }
  }
}

// ---- Sample-level 8 ms High-Pass Sliding-RMS Hysteresis Stop Gate ----
// Rejects 60 Hz hum/rumble, stops within ~24 ms of speech cessation, never chops vowels or consonants.
export class SmoothStopGate {
  constructor(rate) {
    this.winLen = Math.max(16, Math.round(rate * 0.008)); // 8 ms sliding RMS
    this.buf = new Float32Array(this.winLen);
    this.ptr = 0;
    this.sumSq = 0;
    this.hpAlpha = Math.exp((-2 * Math.PI * 320) / rate);
    this.hpPrevX = 0;
    this.hpPrevY = 0;
    this.closeHold = Math.round(rate * 0.012); // 12 ms sustained quiet -> fade out
    this.attackStep = 1 / Math.max(1, Math.round(rate * 0.006)); // 6 ms fade in
    this.releaseStep = 1 / Math.max(1, Math.round(rate * 0.010)); // 10 ms fade out
    this.quietCount = 0;
    this.gain = 0;
    this.open = false;
    this.closeThresh = 0.0008;
  }

  setThresholds(closeThresh) {
    this.closeThresh = closeThresh;
  }

  allowOpen(flag) {
    if (flag) {
      this.open = true;
      this.quietCount = 0;
    } else {
      this.open = false;
    }
  }

  processSample(micSample, partnerSample) {
    const hp = this.hpAlpha * (this.hpPrevY + micSample - this.hpPrevX);
    this.hpPrevX = micSample;
    this.hpPrevY = hp;

    const old = this.buf[this.ptr];
    const sq = hp * hp;
    this.buf[this.ptr] = sq;
    if (++this.ptr >= this.winLen) this.ptr = 0;
    this.sumSq = Math.max(0, this.sumSq + sq - old);
    const rms = Math.sqrt(this.sumSq / this.winLen);

    if (this.open) {
      if (rms < this.closeThresh) {
        if (++this.quietCount >= this.closeHold) this.open = false;
      } else {
        this.quietCount = 0;
      }
    }

    if (this.open) {
      this.gain = Math.min(1, this.gain + this.attackStep);
    } else {
      this.gain = Math.max(0, this.gain - this.releaseStep);
    }
    const g = 0.5 - 0.5 * Math.cos(Math.PI * this.gain);
    return partnerSample * g;
  }
}

// ---- Complete Real-Time Unison Follower (5 ms HMM + Tempo Predictor + WSOLA + StopGate) ----
export class UnisonFollower {
  constructor(template, options = {}) {
    this.tpl = template;
    this.rate = template.rate;
    this.hop = template.hop;
    this.M = template.length;
    // User-requested anticipation lead (e.g. 20 ms to cancel browser/headphone I/O roundtrip).
    // Intrinsic DSP latency (input hop + output hop + half-FFT group delay ≈ 15 ms) is compensated automatically.
    this.leadMs = options.leadMs ?? 20;
    this.continuous = !!options.continuous;
    this.abortRearmHops = Math.max(40, Math.round((options.abortRearmMs ?? 650) / HOP_MS));
    this.cooldownTargetHops = Math.max(12, Math.round((options.cooldownMs ?? 160) / HOP_MS));
    this.suppressSilenceHops = Math.max(20, Math.round((options.suppressSilenceMs ?? 220) / HOP_MS));
    // Divergence stop: after joining, compare the in-order match with the best match anywhere in
    // the take. Different words keep the in-order match far behind; the same sentence keeps it close.
    // A mean gap above divergeLimit over divergeMs of active speech stops the partner (0 turns it off).
    // Longest confirmation before giving up on an onset; only the relative tier 3 uses the extra time.
    this.confirmLimitHops = Math.max(56, Math.round((options.confirmMs ?? 450) / HOP_MS));
    this.divergeHops = Math.max(10, Math.round((options.divergeMs ?? 400) / HOP_MS));
    this.divergeLimit = options.divergeLimit ?? 0.50;
    this.divergeRing = new Float32Array(this.divergeHops);
    // The paired reactive control removes both the user lead and the
    // internal front-end projection. Merely setting the slider to 0 leaves
    // the latter enabled in the original lab engine.
    this.reactive = !!options.reactive;
    if (this.reactive) this.leadMs = 0;
    this.intrinsicDelayMs = this.reactive ? 0 : ((FFT_N * 0.5) / this.rate) * 1000 + HOP_MS; // ~15.7 ms at 48 kHz
    this.frontend = new MelFrontend(this.rate);
    this.synth = new WSOLASynth(template.partnerTake ?? template.take, this.rate, options.pitchSemitones ?? 0);
    this.stopGate = new SmoothStopGate(this.rate);

    this.logP = new Float32Array(this.M);
    this.nextLogP = new Float32Array(this.M);

    // Pre-allocated Stage 1 competitive opening-HMM buffers (zero allocations in step())
    this.firstVoiced = template.firstVoiced ?? template.firstActive;
    this.openHi = Math.min(this.M, this.firstVoiced + 220);
    this.restLo = Math.min(this.M - 1, Math.max(this.firstVoiced + 140, Math.round(this.M * 0.38)));
    this.openingColor = new Float32Array(N_MEL);
    this.openCost = new Float32Array(this.openHi);
    this.nextOpenCost = new Float32Array(this.openHi);
    this.restCost = new Float32Array(this.M);
    this.nextRestCost = new Float32Array(this.M);

    this.reset();
  }

  setPitch(semitones) {
    this.synth.setPitch(semitones);
  }

  setLead(leadMs) {
    if (!this.reactive) this.leadMs = Math.max(0, Math.min(120, leadMs));
  }

  setContinuous(flag) {
    this.continuous = !!flag;
    if (this.continuous && !this.started) {
      this.stage = 'listening';
    }
  }

  _resetUtteranceState(preserveNoise = false) {
    const M = this.M;
    if (this.tpl.referenceHz) {
      this.synth.setPitch(0);
      this.levelOffset = null;
      this.expressionGain = 1;
      this.releaseIndex = 0;
      this.synth.readLimit = this.tpl.releases.length ? this.tpl.releases[0].end * this.hop : this.tpl.take.length;
    }
    this.synth.reset(this.tpl.firstActive * this.hop);
    this.logP.fill(-1e6);
    for (let j = this.tpl.firstActive; j <= Math.min(M - 1, this.tpl.firstActive + 6); j++) {
      this.logP[j] = -0.25 * (j - this.tpl.firstActive);
    }
    this.pos = this.tpl.firstActive;
    this.smoothPos = this.tpl.firstActive;
    this.playPos = this.tpl.firstActive;
    this.velocity = 1.0;
    this.started = false;
    this.speaking = false;
    this.holding = false;
    this.leaveHold = 0;
    this.wasPaused = false;
    this.utteranceDone = false;
    this.doneRun = 0;
    this.activeRun = 0;
    this.quietRun = 0;
    this.voicedRun = 0;
    this.unvoicedPreRun = 0;
    this.confirmHops = 0;
    this.confirmVoiced = 0;
    this.confirmPitchSum = 0;
    this.confirmPitchCount = 0;
    this.confirmRmsSum = 0;
    this.confirmQuiet = 0;
    this.tier2PassRun = 0;
    this.tier3PassRun = 0;
    this.cooldownHops = 0;
    this.divergeCount = 0;
    this.divergeSum = 0;
    this.divergeGap = 0;
    this.lastActivePos = this.tpl.firstActive;
    this.prevPartnerSample = this.mapFrameToPartnerSample(this.tpl.firstActive);
    this.stopGate.allowOpen(false);
    if (!preserveNoise) {
      this.noiseFloor = this.tpl.quietFloor;
      this.baseNoiseFloor = this.tpl.quietFloor;
      this.noiseCalibrated = false;
      this.noiseSamples = 0;
    }
    this.speechPeak = Math.max(0.004, this.tpl.peakRms * 0.5);
    this.stopGate.setThresholds(Math.max(0.00045, this.noiseFloor * 1.65));
  }

  reset() {
    this.frontend.reset();
    this.totalHops = 0;
    this.onsetHop = 0;
    this.stage = this.continuous ? 'listening' : 'idle';
    this.lastJoinMs = null;
    this.estimatedPitchHz = 0;
    this.estimatedPitchSemitones = 0;
    this.estimatedVolumeRatio = 1.0;
    this.estimatedTempo = 1.0;
    this.stats = {activations: 0, completions: 0, aborts: 0, rejects: 0, diverges: 0};
    this._resetUtteranceState(false);
  }

  _beginConfirm() {
    this.stage = 'confirming';
    this.onsetHop = Math.max(0, this.totalHops - 1);
    this.confirmHops = 0;
    this.confirmVoiced = 0;
    this.confirmPitchSum = 0;
    this.confirmPitchCount = 0;
    this.confirmRmsSum = 0;
    this.confirmQuiet = 0;
    this.tier2PassRun = 0;
    this.tier3PassRun = 0;
    this.openCost.fill(1e9);
    for (let j = this.firstVoiced; j <= Math.min(this.openHi - 1, this.firstVoiced + 8); j++) {
      this.openCost[j] = 0.04 * (j - this.firstVoiced);
    }
    this.restCost.fill(1e9);
    for (let j = this.restLo; j < this.M; j++) {
      if (this.tpl.active[j]) this.restCost[j] = 0;
    }
  }

  _spotterEmission(feat, j) {
    const tpl = this.tpl;
    if (!tpl.active[j]) return 1.5;
    const off = j * N_MEL;
    const s = feat.s, d = feat.delta;
    const rs = tpl.sFlat, rd = tpl.dFlat;
    let dotS = 0, dotD = 0;
    for (let m = 0; m < N_MEL; m++) {
      dotS += s[m] * rs[off + m];
      dotD += d[m] * rd[off + m];
    }
    const dS = Math.max(0, 1 - dotS);
    const dD = (feat.dMag > 0.04 && tpl.dMag[j] > 0.04) ? Math.max(0, 1 - dotD) : 0.20;
    return 1.0 * dS + 0.25 * dD;
  }

  // Guard the samples themselves, including both overlapping grains and
  // the fade after a stop. Never release a barrier on elapsed time alone.
  // If a gap is absent from this rendition, the *observed* post-gap match
  // can also clear it. No permanent latch on a missed quiet interval.
  _checkRelease(resumed, previous, level, threshold) {
    const gap = this.tpl.releases[this.releaseIndex];
    if (!gap || level < threshold) return;
    const returned = resumed && previous >= gap.start - 8 && previous <= gap.end + 4;
    if (!returned && this.smoothPos < gap.end + 2) return;
    const next = this.tpl.releases[++this.releaseIndex];
    this.synth.readLimit = next ? next.end * this.hop : this.tpl.take.length;
    if (!returned && previous > gap.end + 14) return;
    // Recover the actual release instead of jumping from silence straight
    // to the following vowel. Start the two windows at the same sample.
    this.playPos = gap.end;
    this.prevPartnerSample = gap.end * this.hop;
    this.synth.resumeAt(this.prevPartnerSample);
  }

  // Studio only. Compare the mic with the matching dry vowel, not the
  // projected playback cursor. Preserve the take when voicing is uncertain.
  // Pitch changes latch at the next Hann grain, never halfway through one.
  _followDelivery(feat, out) {
    const j = Math.max(0, Math.min(this.M - 1, Math.round(this.smoothPos)));
    const base = this.tpl.referenceHz[j];
    const voiced = base > 0 && feat.voicing >= 0.55 && feat.pitchHz > 0 && this.tpl.active[j];
    const shift = voiced ? 12 * Math.log2(feat.pitchHz / base) : 0;
    const reliable = voiced && Math.abs(shift) < 8;
    const desired = reliable ? Math.max(-5, Math.min(5, shift)) : 0;
    const current = this.synth.pitchSemitones;
    this.synth.setPitch(current + 0.2 * (desired - current));

    // The recorder normalizes quiet takes. Learn the input gain difference
    // slowly, so changes in stress within a word still come through.
    let target = 1;
    if (voiced && feat.rms > 0 && this.tpl.rms[j] > 0) {
      const ratio = Math.log(feat.rms / this.tpl.rms[j]);
      if (this.levelOffset === null) this.levelOffset = ratio;
      this.levelOffset += 0.015 * (ratio - this.levelOffset);
      target = Math.max(0.6, Math.min(1.5, Math.exp(0.65 * (ratio - this.levelOffset))));
    }
    const from = this.expressionGain;
    this.expressionGain += 0.18 * (target - from);
    const step = (this.expressionGain - from) / out.length;
    for (let i = 0; i < out.length; i++) out[i] *= from + (i + 1) * step;
  }

  _telemetry(feat, out, partner, end, conf, event = null) {
    if (this.tpl.referenceHz) {
      if (partner !== null) this._followDelivery(feat, out);
      else if (this.expressionGain !== 1) {
        for (let i = 0; i < out.length; i++) out[i] *= this.expressionGain;
      }
    }
    let outPow = 0;
    for (let i = 0; i < out.length; i++) outPow += out[i] * out[i];
    return {
      input: feat.rms,
      output: Math.sqrt(outPow / Math.max(1, out.length)) * (partner === null ? this.stopGate.gain : 1),
      at: Math.round(this.smoothPos * 0.5),
      partner,
      velocity: +this.velocity.toFixed(2),
      confidence: +conf.toFixed(2),
      end,
      stage: this.stage,
      event,
      joinMs: this.lastJoinMs,
      pitchHz: Math.round(feat.pitchHz || this.estimatedPitchHz || 0),
      volumeRatio: +this.estimatedVolumeRatio.toFixed(2),
      activations: this.stats.activations,
      completions: this.stats.completions,
      aborts: this.stats.aborts,
      rejects: this.stats.rejects,
      diverges: this.stats.diverges,
      divergeGap: +this.divergeGap.toFixed(3),
    };
  }

  mapFrameToPartnerSample(frameIdx) {
    const clamped = Math.max(0, Math.min(this.M - 1, frameIdx));
    const warp = this.tpl.warpMap;
    if (!warp || !warp.length) return clamped * this.hop;
    const i0 = Math.floor(clamped);
    const i1 = Math.min(this.M - 1, i0 + 1);
    const frac = clamped - i0;
    const pFrame = warp[i0] + frac * (warp[i1] - warp[i0]);
    return pFrame * this.hop;
  }

  _emissionCost(feat, j) {
    const tpl = this.tpl;
    if (!tpl.active[j]) return 2.2;
    const off = j * N_MEL;
    const s = feat.s, d = feat.delta;
    const rs = tpl.sFlat, rd = tpl.dFlat;
    let dotS = 0, dotD = 0;
    for (let m = 0; m < N_MEL; m++) {
      dotS += s[m] * rs[off + m];
      dotD += d[m] * rd[off + m];
    }
    const dS = Math.max(0, 1 - dotS);
    const dD = (feat.dMag > 0.04 && tpl.dMag[j] > 0.04) ? Math.max(0, 1 - dotD) : 0.25;
    const dHf = Math.abs(feat.hfRatio - tpl.hfRatio[j]);
    return 1.15 * dS + 0.55 * dD + 0.55 * dHf;
  }

  step(frame, out) {
    this.totalHops++;
    const feat = this.frontend.push(frame, false);
    const tpl = this.tpl;
    const M = this.M;

    // Asymmetric minimum-statistics noise floor: tracks downward quickly, NEVER chases a
    // rising speech ramp, and ignores pure digital-zero silence so inserted pauses never
    // collapse closeThresh below the recording's real room floor.
    const level = feat.hpRms;
    const quietTracking = !this.started && (!this.continuous || this.stage === 'listening');
    if (quietTracking) {
      if (level >= 0.00005) {
        if (this.noiseSamples === 0) {
          // After a digitally silent lead-in the first nonzero block
          // may already be speech. Do not calibrate the room to that vowel.
          const ceiling = tpl.referenceHz && this.totalHops > 20 ? this.noiseFloor : 0.015;
          this.noiseFloor = Math.max(0.00015, Math.min(ceiling, level));
          this.noiseSamples = 1;
        } else if (level < this.noiseFloor) {
          this.noiseFloor = 0.80 * this.noiseFloor + 0.20 * Math.max(0.00015, level);
          this.noiseSamples++;
        } else if (this.noiseSamples < 20 && level < this.noiseFloor * 1.45) {
          this.noiseFloor = 0.92 * this.noiseFloor + 0.08 * level;
          this.noiseSamples++;
        } else if (level < this.noiseFloor * 1.35) {
          this.noiseFloor = 0.995 * this.noiseFloor + 0.005 * level;
          this.noiseSamples++;
        }
      }
    } else if (!this.speaking && this.quietRun > 25 && level >= 0.00008 && level < this.noiseFloor * 1.4) {
      const floorGuard = this.noiseCalibrated ? Math.max(0.00015, this.baseNoiseFloor * 0.85) : 0.00015;
      this.noiseFloor = Math.max(floorGuard, 0.98 * this.noiseFloor + 0.02 * Math.max(0.00015, level));
    }

    if (this.speaking && level > this.noiseFloor * 3.0) {
      this.speechPeak = Math.max(level, 0.992 * this.speechPeak);
    }

    const openThresh = Math.max(0.00075, this.noiseFloor * 2.8);
    const closeThresh = Math.max(0.00045, this.noiseFloor * 1.95, this.speechPeak * 0.055);
    this.stopGate.setThresholds(closeThresh);

    // ---- Stage 1 Continuous Listening State Machine (The Eager Parrot) ----
    if (this.continuous) {
      if (this.stage === 'cooldown') {
        this.stopGate.allowOpen(false);
        this.cooldownHops++;
        if (level < closeThresh) this.quietRun++;
        else this.quietRun = 0;
        if (this.stopGate.gain > 0.001) {
          const endS = Math.min((tpl.partnerTake.length - 1), this.prevPartnerSample + this.hop);
          this.synth.renderBlock(out, this.prevPartnerSample, endS);
          this.prevPartnerSample = endS;
        } else {
          out.fill(0);
        }
        if (this.cooldownHops >= this.cooldownTargetHops && this.quietRun >= 20) {
          this._resetUtteranceState(true);
          this.stage = 'listening';
          return this._telemetry(feat, out, null, false, 0, 'rearm');
        }
        return this._telemetry(feat, out, null, false, 0);
      }

      if (this.stage === 'suppressed') {
        this.stopGate.allowOpen(false);
        if (this.stopGate.gain > 0.001) {
          const endS = Math.min((tpl.partnerTake.length - 1), this.prevPartnerSample + this.hop);
          this.synth.renderBlock(out, this.prevPartnerSample, endS);
          this.prevPartnerSample = endS;
        } else {
          out.fill(0);
        }
        if (level < closeThresh) {
          if (++this.quietRun >= this.suppressSilenceHops) {
            this._resetUtteranceState(true);
            this.stage = 'listening';
            return this._telemetry(feat, out, null, false, 0, 'rearm');
          }
        } else {
          this.quietRun = 0;
        }
        return this._telemetry(feat, out, null, false, 0);
      }

      if (this.stage === 'listening') {
        out.fill(0);
        this.stopGate.allowOpen(false);
        const requireVoiced = (tpl.openingPitchHz ?? 0) > 0;
        if (level >= openThresh) {
          this.quietRun = 0;
          if (!requireVoiced || feat.voicing >= 0.35) {
            this.voicedRun++;
            if (this.voicedRun >= 2) {
              if (!this.noiseCalibrated && this.noiseSamples >= 4) {
                this.baseNoiseFloor = this.noiseFloor;
                this.noiseCalibrated = true;
              }
              this._beginConfirm();
              // Fall through into 'confirming' so this onset hop is scored immediately
            } else {
              return this._telemetry(feat, out, null, false, 0);
            }
          } else {
            if (level > Math.max(0.004, this.noiseFloor * 10) && feat.hfRatio > 0.65) {
              this.unvoicedPreRun++;
            }
            this.voicedRun = 0;
            return this._telemetry(feat, out, null, false, 0);
          }
        } else {
          this.voicedRun = 0;
          this.unvoicedPreRun = 0;
          this.quietRun++;
          return this._telemetry(feat, out, null, false, 0);
        }
      }

      if (this.stage === 'confirming') {
        out.fill(0);
        this.stopGate.allowOpen(false);
        if (level < closeThresh) {
          if (++this.confirmQuiet >= 4) {
            this.stats.rejects++;
            // A lip smack or click of a few hops is not speech: keep listening for the real onset.
            const wasSpeech = this.confirmHops >= 12;
            this._resetUtteranceState(true);
            this.stage = wasSpeech ? 'suppressed' : 'listening';
            return this._telemetry(feat, out, null, false, 0, 'reject');
          }
          return this._telemetry(feat, out, null, false, 0);
        }
        this.confirmQuiet = 0;
        this.confirmHops++;
        this.confirmRmsSum += level;
        if (feat.voicing >= 0.35) this.confirmVoiced++;
        // A breath or a voiced blip before the opening: start confirming again at the real onset
        // instead of averaging the noise into the opening match.
        if (this.confirmHops >= 8 && this.confirmVoiced <= 2) {
          this._resetUtteranceState(true);
          this.stage = 'listening';
          return this._telemetry(feat, out, null, false, 0);
        }
        if (feat.pitchHz > 0) {
          this.confirmPitchSum += feat.pitchHz;
          this.confirmPitchCount++;
        }

        // Advance competitive opening-HMM vs rest-of-template HMM (mic-noise-invariant ratio)
        const openHi = this.openHi;
        const firstV = this.firstVoiced;
        const firstGapEnd = tpl.firstGapEnd ?? -1;
        const openCost = this.openCost, nextOpen = this.nextOpenCost;
        nextOpen.fill(1e9);
        let bestOpen = 1e9, bestOpenPos = firstV, bestPreGap = 1e9;
        if (firstGapEnd > 0) {
          for (let k = firstV + 6; k < firstGapEnd && k < openHi; k++) {
            if (openCost[k] < bestPreGap) bestPreGap = openCost[k];
          }
        }
        for (let j = firstV; j < openHi; j++) {
          let prev = openCost[j] + 0.025;
          if (j >= 1 && openCost[j - 1] < prev) prev = openCost[j - 1];
          if (j >= 2 && openCost[j - 2] + 0.02 < prev) prev = openCost[j - 2] + 0.02;
          if (j >= 3 && openCost[j - 3] + 0.05 < prev) prev = openCost[j - 3] + 0.05;
          if (j >= 4 && openCost[j - 4] + 0.09 < prev) prev = openCost[j - 4] + 0.09;
          if (firstGapEnd > 0 && j >= firstGapEnd && j <= firstGapEnd + 4) {
            const skipC = bestPreGap + 0.08;
            if (skipC < prev) prev = skipC;
          }
          const c = prev + this._spotterEmission(feat, j);
          nextOpen[j] = c;
          if (c < bestOpen) { bestOpen = c; bestOpenPos = j; }
        }
        openCost.set(nextOpen);

        const restLo = this.restLo;
        const restCost = this.restCost, nextRest = this.nextRestCost;
        nextRest.fill(1e9);
        let bestRest = 1e9;
        for (let j = restLo; j < M; j++) {
          let prev = restCost[j] + 0.025;
          if (j >= restLo + 1 && restCost[j - 1] < prev) prev = restCost[j - 1];
          if (j >= restLo + 2 && restCost[j - 2] + 0.02 < prev) prev = restCost[j - 2] + 0.02;
          if (j >= restLo + 3 && restCost[j - 3] + 0.05 < prev) prev = restCost[j - 3] + 0.05;
          const c = prev + this._spotterEmission(feat, j);
          nextRest[j] = c;
          if (c < bestRest) bestRest = c;
        }
        restCost.set(nextRest);

        const openAvg = bestOpen / this.confirmHops;
        const restAvg = bestRest / this.confirmHops;
        const hasCompetitor = restLo < M - 12;
        const margin = hasCompetitor ? (openAvg - restAvg) : -0.10;
        const strongUnvReject = this.unvoicedPreRun >= 4;

        // Two-tier progressive confirmation:
        //  Tier 1 (40-90 ms): fast crisp "I" join
        //  Tier 2 (95-280 ms): progressive "I know" or prolonged "I" join
        const tier1 = !strongUnvReject && this.confirmHops >= 8 && this.confirmHops <= 18 &&
          openAvg <= 0.44 && margin <= -0.03;
        const progressed = bestOpenPos >= firstV + 12 || (bestOpenPos >= firstV + 4 && this.confirmVoiced >= 16);
        const tier2Frame = !strongUnvReject && this.confirmHops >= 19 && this.confirmHops <= 56 &&
          openAvg <= 0.52 && margin <= -0.045 && progressed;
        if (tier2Frame) this.tier2PassRun++;
        else this.tier2PassRun = 0;
        const tier2 = this.tier2PassRun >= 2;
        // Tier 3: on another day or microphone the opening matches less closely in absolute terms
        // but still far better than any later part of the take. The divergence stop backs this up.
        const tier3Frame = !strongUnvReject && this.confirmHops >= 24 && this.confirmHops <= this.confirmLimitHops &&
          openAvg <= 0.70 && margin <= -0.12 && progressed;
        if (tier3Frame) this.tier3PassRun++;
        else this.tier3PassRun = 0;
        const tier3 = this.tier3PassRun >= 2;

        // A held opening may never reach the "know" transition used by
        // tier 2. Accept a sustained, close match to the start of this
        // particular take, still competing against its later sounds.
        const primed = tpl.referenceHz && !strongUnvReject && this.confirmHops >= 24 &&
          this.confirmVoiced >= 0.9 * this.confirmHops && openAvg < 0.10 && margin < 0;
        if (tier1 || tier2 || tier3 || primed) {
          this.holding = !!tpl.referenceHz && bestOpenPos <= firstV + 32 &&
            feat.voicing >= 0.55 && !!tpl.referenceHz[bestOpenPos];
          if (this.holding) {
            this.openingColor.set(feat.s);
            this.holdFrame = Math.max(firstV, bestOpenPos - 4);
            this.leaveHold = 0;
          }
          // Capture Stage 1 initial delivery estimates from opening "I"
          this.estimatedPitchHz = this.confirmPitchCount > 0 ? this.confirmPitchSum / this.confirmPitchCount : 0;
          this.estimatedPitchSemitones = (this.estimatedPitchHz > 0 && tpl.openingPitchHz > 0)
            ? 12 * Math.log2(this.estimatedPitchHz / tpl.openingPitchHz)
            : 0;
          const meanOpenRms = this.confirmRmsSum / Math.max(1, this.confirmHops);
          this.estimatedVolumeRatio = tpl.openingRms > 0 ? meanOpenRms / tpl.openingRms : 1.0;

          // Estimate initial tempo from how far we progressed during confirmation (ignores gap jumps)
          let rawSpan = Math.max(1, bestOpenPos - firstV);
          if (firstGapEnd > 0 && bestOpenPos >= firstGapEnd) {
            const gapLen = firstGapEnd - (tpl.gapSkipFrom[firstGapEnd] + 1);
            rawSpan = Math.max(1, rawSpan - Math.max(0, gapLen));
          }
          this.estimatedTempo = Math.max(0.55, Math.min(1.85, rawSpan / Math.max(1, this.confirmHops)));
          this.velocity = this.estimatedTempo;

          // Seed main HMM tightly at the confirmed position so join is immediately in-sync
          this.stage = 'following';
          this.started = true;
          this.speaking = true;
          this.wasPaused = false;
          this.utteranceDone = false;
          this.activeRun = this.confirmHops;
          this.quietRun = 0;
          this.logP.fill(-1e6);
          for (let j = Math.max(0, bestOpenPos - 6); j <= Math.min(M - 1, bestOpenPos + 6); j++) {
            this.logP[j] = -0.25 * Math.abs(j - bestOpenPos);
          }
          this.pos = bestOpenPos;
          this.smoothPos = bestOpenPos;
          const initLeadFrames = this.velocity * ((this.intrinsicDelayMs + this.leadMs * 0.5) / HOP_MS);
          this.playPos = this.holding ? this.holdFrame :
            Math.max(tpl.firstActive, Math.min(tpl.lastActive, bestOpenPos + initLeadFrames));
          const startSample = this.mapFrameToPartnerSample(this.playPos);
          this.synth.reset(startSample);
          this.prevPartnerSample = startSample;
          this.lastActivePos = bestOpenPos;
          this.lastJoinMs = (this.totalHops - this.onsetHop) * HOP_MS;
          this.stats.activations++;
          this.stopGate.allowOpen(true);

          const endSample = this.mapFrameToPartnerSample(Math.min(tpl.lastActive, this.playPos + this.velocity));
          this.synth.renderBlock(out, this.prevPartnerSample, endSample);
          this.prevPartnerSample = endSample;
          return this._telemetry(feat, out, Math.round(this.playPos * 0.5), false, Math.max(0, Math.min(1, 1 - openAvg)), 'join');
        }

        if (this.confirmHops >= this.confirmLimitHops) {
          this.stats.rejects++;
          this.stage = 'suppressed';
          this.quietRun = 0;
          return this._telemetry(feat, out, null, false, 0, 'reject');
        }
        return this._telemetry(feat, out, null, false, 0);
      }
    }

    const resuming = !this.speaking && this.started && this.quietRun >= 3;
    // Speech onset / hysteresis (blocks 1-2 ms stray bumps!)
    if (!this.speaking) {
      if (level >= openThresh) {
        this.activeRun++;
        // Require 3 consecutive 5 ms hops (15 ms) OR 2 hops of clear speech (> 2.2x openThresh)
        if (this.activeRun >= 3 || (this.activeRun >= 2 && level >= openThresh * 2.2)) {
          this.speaking = true;
          this.quietRun = 0;
          if (!this.started) {
            this.started = true;
            this.stage = 'following';
            if (!this.noiseCalibrated && this.noiseSamples >= 4) {
              this.baseNoiseFloor = this.noiseFloor;
              this.noiseCalibrated = true;
            }
            this.prevPartnerSample = this.mapFrameToPartnerSample(this.playPos);
          }
        }
      } else {
        this.activeRun = 0;
        this.quietRun++;
      }
    } else {
      if (level < closeThresh) {
        this.quietRun++;
        // Allow brief 10-15 ms plosive closures (/k/, /t/) without killing tracking
        if (this.quietRun >= 3) {
          this.speaking = false;
          this.activeRun = 0;
        }
      } else {
        this.quietRun = 0;
        this.activeRun++;
      }
    }

    if (!this.started) {
      out.fill(0);
      this.stopGate.allowOpen(false);
      return this._telemetry(feat, out, null, false, 0);
    }

    // Once the final word ("say") finishes its natural decay, latch closed so trailing room
    // noise or minor tracker jitter never loops or re-opens the ending.
    if (this.utteranceDone) {
      this.stopGate.allowOpen(false);
      this.doneRun++;
      if (this.stopGate.gain > 0.001) {
        const endS = Math.min((this.tpl.partnerTake.length - 1), this.prevPartnerSample + this.hop);
        this.synth.renderBlock(out, this.prevPartnerSample, endS);
        this.prevPartnerSample = endS;
      } else {
        out.fill(0);
      }
      return this._telemetry(feat, out, null, !this.continuous && !this.speaking && this.quietRun >= 60, 0);
    }

    if (!this.speaking) {
      this.stopGate.allowOpen(false);
      if (this.continuous && this.quietRun >= this.abortRearmHops) {
        // Mid-sentence abandonment: cleanly auto-rearm back to listening!
        this.stats.aborts++;
        this._resetUtteranceState(true);
        this.stage = 'listening';
        out.fill(0);
        return this._telemetry(feat, out, null, false, 0, 'abort');
      }
      if (this.quietRun === 5) {
        // Real pause (>= 25 ms silent): prepare clean forward resume & false-start re-entry
        this.wasPaused = true;
        const base = this.logP;
        const tmp = this.nextLogP;
        tmp.fill(-1e6);
        const cur = Math.round(this.pos);
        // Very tight backward slack (20 ms), generous smooth forward resume window (+450 ms)
        for (let j = Math.max(0, cur - 4); j <= Math.min(M - 1, cur + 90); j++) {
          const dist = j - cur;
          const prior = dist >= 0 ? -0.018 * dist : -0.35 * (-dist);
          tmp[j] = Math.max(base[j] - 0.5, prior);
        }
        // Allow false-start restart at word 1 if paused during first 45% of utterance
        if (cur < M * 0.45) {
          for (let j = tpl.firstActive; j <= Math.min(M - 1, tpl.firstActive + 6); j++) {
            tmp[j] = Math.max(tmp[j], -0.40 - 0.12 * (j - tpl.firstActive));
          }
        }
        let mx = -1e9;
        for (let j = 0; j < M; j++) if (tmp[j] > mx) mx = tmp[j];
        for (let j = 0; j < M; j++) base[j] = tmp[j] - mx;
        this.velocity = 0.55 * this.velocity + 0.45 * 1.0;
      }

      // Advance naturally at 1.0x while StopGate fades to zero (~9 ms) -> zero frozen-grain echo!
      if (this.stopGate.gain > 0.001) {
        const endS = Math.min((this.tpl.partnerTake.length - 1), this.prevPartnerSample + this.hop);
        this.synth.renderBlock(out, this.prevPartnerSample, endS);
        this.prevPartnerSample = endS;
      } else {
        out.fill(0);
      }

      // In single-take practice an early stop may never reach the final
      // template position. Return to review after 1.5 seconds of silence.
      const endedEarly = !!tpl.referenceHz && this.quietRun >= 300;
      const end = !this.continuous && (endedEarly || (this.quietRun >= 60 && this.lastActivePos >= tpl.lastActive - 14));
      if (this.continuous && this.quietRun >= 40 && this.lastActivePos >= tpl.lastActive - 14) {
        this.stats.completions++;
        this._resetUtteranceState(true);
        this.stage = 'listening';
        return this._telemetry(feat, out, null, false, 0, 'complete');
      }
      return this._telemetry(feat, out, null, end, 0);
    }

    // Reuse a short section of the recorded vowel until the live vowel
    // changes. The speaker controls the transition. A stop still goes
    // through the ordinary close/rearm path above, even in mid-vowel.
    if (this.holding) {
      let similarity = 0;
      for (let i = 0; i < N_MEL; i++) similarity += this.openingColor[i] * feat.s[i];
      this.leaveHold = similarity < 0.95 || feat.voicing < 0.35 ? this.leaveHold + 1 : 0;
      if (!resuming && this.leaveHold < 2) {
        const sample = this.holdFrame * this.hop;
        this.stopGate.allowOpen(true);
        this.synth.renderBlock(out, this.prevPartnerSample, sample);
        this.prevPartnerSample = sample;
        return this._telemetry(feat, out, Math.round(this.holdFrame * 0.5), false, similarity);
      }
      this.holding = false;
      this.playPos = this.smoothPos;
    }

    // Active speech hop: full-template causal HMM forward step (5 ms grid)
    const logP = this.logP;
    const next = this.nextLogP;
    const gapSkipFrom = tpl.gapSkipFrom;
    const v = this.velocity;
    const t0 = -0.26 * (0 - v) * (0 - v);
    const t1 = -0.26 * (1 - v) * (1 - v);
    const t2 = -0.26 * (2 - v) * (2 - v);
    const t3 = -0.30 * (3 - v) * (3 - v);
    const t4 = -0.34 * (4 - v) * (4 - v);

    const curInt = Math.round(this.pos);
    // Forward-only emergency catch-up (heavily penalized so single noisy frames never ping-pong);
    // genuine template pauses are bridged explicitly via gapSkipFrom below.
    const jumpLo = curInt + 5;
    const jumpHi = Math.min(M - 1, curInt + 45);
    const jumpPenalty = -9.5;

    let bestScore = -1e9;
    let mode = curInt;
    let minEmit = 1e9;
    for (let j = 0; j < M; j++) {
      let pred = logP[j] + t0;
      if (j >= 1) { const c = logP[j - 1] + t1; if (c > pred) pred = c; }
      if (j >= 2) { const c = logP[j - 2] + t2; if (c > pred) pred = c; }
      if (j >= 3) { const c = logP[j - 3] + t3; if (c > pred) pred = c; }
      if (j >= 4) { const c = logP[j - 4] + t4; if (c > pred) pred = c; }
      if (gapSkipFrom && gapSkipFrom[j] >= 0) {
        const launch = gapSkipFrom[j];
        let bestPre = -1e9;
        for (let k = Math.max(0, launch - 3); k <= launch; k++) {
          if (logP[k] > bestPre) bestPre = logP[k];
        }
        const skipScore = bestPre - 0.35;
        if (skipScore > pred) pred = skipScore;
      }
      if (j >= jumpLo && j <= jumpHi && jumpPenalty > pred) pred = jumpPenalty;

      const emit = this._emissionCost(feat, j);
      if (emit < minEmit) minEmit = emit;
      const sc = pred - 2.3 * emit;
      next[j] = sc;
      if (sc > bestScore) { bestScore = sc; mode = j; }
    }

    let wSum = 0, posSum = 0, localMass = 0, totalMass = 0;
    const loW = Math.max(0, mode - 12);
    const hiW = Math.min(M - 1, mode + 12);
    for (let j = 0; j < M; j++) {
      const lp = next[j] - bestScore;
      logP[j] = lp;
      if (lp > -14) {
        const w = Math.exp(lp);
        totalMass += w;
        if (j >= loW && j <= hiW) {
          localMass += w;
          wSum += w;
          posSum += j * w;
        }
      }
    }

    const obsPos = wSum > 0 ? posSum / wSum : mode;
    const emitAtMode = this._emissionCost(feat, mode);
    if (this.continuous && this.divergeLimit > 0) {
      const gap = emitAtMode - minEmit;
      const slot = this.divergeCount % this.divergeHops;
      if (this.divergeCount >= this.divergeHops) this.divergeSum -= this.divergeRing[slot];
      this.divergeRing[slot] = gap;
      this.divergeSum += gap;
      this.divergeCount++;
      if (this.divergeCount >= this.divergeHops) {
        this.divergeGap = this.divergeSum / this.divergeHops;
        if (this.divergeGap > this.divergeLimit) {
          // Different words: fade out and wait for silence before listening again.
          this.stats.diverges++;
          const fadeFrom = this.prevPartnerSample;
          this._resetUtteranceState(true);
          this.prevPartnerSample = fadeFrom;
          this.stage = 'suppressed';
          this.quietRun = 0;
          this.stopGate.allowOpen(false);
          const endS = Math.min(tpl.partnerTake.length - 1, fadeFrom + this.hop);
          this.synth.renderBlock(out, fadeFrom, endS);
          this.prevPartnerSample = endS;
          return this._telemetry(feat, out, null, false, 0, 'diverge');
        }
      }
    }
    const conf = Math.max(0, Math.min(1, (localMass / Math.max(1e-9, totalMass)) * Math.exp(-0.55 * emitAtMode)));

    const prevPos = this.pos;
    const stepDelta = obsPos - prevPos;
    let bridgedGap = false;
    if (!this.wasPaused && stepDelta > 5) {
      const a = Math.max(0, Math.floor(prevPos));
      const b = Math.min(M - 1, Math.ceil(obsPos));
      let inactiveCnt = 0;
      for (let k = a; k <= b; k++) if (!tpl.active[k]) inactiveCnt++;
      if (inactiveCnt >= 3 && inactiveCnt >= (b - a + 1) * 0.45) bridgedGap = true;
    }

    if (this.wasPaused) {
      // Clean snap after an actual pause or false-start restart (StopGate is fading in from 0)
      this.pos = obsPos;
      this.smoothPos = obsPos;
      this.playPos = obsPos;
      this.wasPaused = false;
      const snapSample = this.mapFrameToPartnerSample(obsPos);
      if (this.stopGate.gain < 0.05) this.synth.reset(snapSample);
      this.prevPartnerSample = snapSample;
    } else if (bridgedGap) {
      // Smoothly stepped across an internal silent pause in the template: keep velocity intact
      // and advance directly onto the post-gap speech onset without time-compressing dead air.
      this.pos = obsPos;
      this.smoothPos = obsPos;
      this.playPos = Math.max(this.playPos, obsPos);
      this.prevPartnerSample = this.mapFrameToPartnerSample(Math.max(0, this.playPos - 1));
    } else {
      // Never allow backward drift during continuous active speech
      const monotonicObs = Math.max(prevPos - 0.5, obsPos);
      this.pos = monotonicObs;
      this.smoothPos = Math.max(this.smoothPos, this.smoothPos + 0.58 * (monotonicObs - this.smoothPos));
      const d = monotonicObs - prevPos;
      if (d >= 0 && d <= 4.0) {
        const instV = Math.max(0.45, Math.min(2.2, d));
        this.velocity = Math.max(0.45, Math.min(2.2, 0.88 * this.velocity + 0.12 * instV));
      }
    }

    if (tpl.releases?.length) this._checkRelease(resuming, prevPos, level, closeThresh);
    this.lastActivePos = Math.max(this.lastActivePos, this.smoothPos);

    // Compensate intrinsic DSP delay + user I/O roundtrip lead proportional to live tempo
    const endFrame = Math.min(M - 1, tpl.lastActive + 2);
    const leadRamp = Math.min(1, this.activeRun / 8);
    const totalLeadMs = this.intrinsicDelayMs + this.leadMs * leadRamp * (0.5 + 0.5 * conf);
    const leadFrames = this.velocity * (totalLeadMs / HOP_MS);
    const targetPos = Math.max(0, Math.min(endFrame, this.smoothPos + leadFrames));

    // Terminal tail glide: once playPos enters the end of the final word ("say"), play cleanly
    // through the tail at natural pace and latch closed rather than clamping/looping a grain.
    let event = null;
    if (this.playPos >= tpl.lastActive - 1.5) {
      const tailStep = Math.max(0.85, Math.min(1.35, this.velocity));
      this.playPos = Math.min(endFrame, this.playPos + tailStep);
      if (this.playPos >= endFrame - 0.05) {
        this.utteranceDone = true;
        this.doneRun = 0;
        if (this.continuous) {
          this.stats.completions++;
          this.stage = 'cooldown';
          this.cooldownHops = 0;
          this.quietRun = 0;
          event = 'complete';
        }
      }
    } else if (!bridgedGap) {
      // If playPos is sitting inside an internal template silent gap and targetPos is past it,
      // skip the dead silence cleanly rather than compressing or stalling.
      const nextAct = tpl.nextActiveAfter ? tpl.nextActiveAfter[Math.min(M - 1, Math.floor(this.playPos))] : Math.floor(this.playPos);
      if (!tpl.active[Math.min(M - 1, Math.floor(this.playPos))] && nextAct > this.playPos + 2 && targetPos >= nextAct) {
        this.playPos = Math.min(endFrame, Math.max(nextAct, Math.min(targetPos, nextAct + 2)));
        this.prevPartnerSample = this.mapFrameToPartnerSample(Math.max(0, this.playPos - 1));
      } else {
        // Asymptotic slew-capped WSOLA advancement: never creeps past targetPos into upcoming
        // consonants during stretched vowels/aborts, and caps catch-up at 1.95x without overshoot.
        const rawDelta = targetPos - this.playPos;
        const step = rawDelta <= 0 ? 0 : Math.min(1.95, rawDelta > 1.0 ? 0.72 * rawDelta : rawDelta);
        this.playPos = Math.min(endFrame, this.playPos + step);
      }
    }

    const pastEnd = this.utteranceDone;
    this.stopGate.allowOpen(!pastEnd);

    const endPartnerSample = this.mapFrameToPartnerSample(this.playPos);
    this.synth.renderBlock(out, this.prevPartnerSample, endPartnerSample);
    this.prevPartnerSample = endPartnerSample;

    return this._telemetry(feat, out, pastEnd ? null : Math.round(this.playPos * 0.5), false, conf, event);
  }
}
