// A second speaker made from the live voice: the person's own words a few milliseconds later, in
// another register, with a different vocal-tract size and its own intonation. Output 0 (recording
// and calls) reshapes only sound already spoken. When the live speaker monitor supplies a device
// latency horizon, output 1 extrapolates pitch and level trends only during steady vowels and falls
// back immediately to reactive follow or silence on transitions, consonants, and stops.
import { MelFrontend, SmoothStopGate } from './unison.mjs';
const COMPANION_POLICY = Object.freeze({
  // Speakers below the split get a higher companion, the others a lower one.
  splitHz: 165, higher: { pitch: 1.6, tract: 1.16 }, lower: { pitch: 0.62, tract: 0.86 },
  startHz: 150, registerS: 1.5, lowestHz: 65, highestHz: 420,
  // Its melody moves less than the person's and has a slow drift of its own.
  melody: 0.6, driftHz: 0.7, drift: 0.025, glideS: 0.03,
  voiced: 0.5, noiseGrainS: 0.004, openRatio: 3, voicedOpenRatio: 1.55, unvoicedOpenRatio: 4.2,
  closeRatio: 1.4, floorLevel: 0.0012, floorRiseS: 4, floorRiseClosedS: 0.08,
  gateWinS: 0.005, closeHoldS: 0.004, releaseS: 0.006, reopenGuardHops: 5,
  speechDropRatio: 0.14, speechCloseCap: 0.015, speechAttackS: 0.015, speechDecayS: 0.3,
  unvoicedNoiseCap: 0.0085, unvoicedRawCap: 0.01, rawDropRatio: 0.38,
  lowPitchVoicing: 0.6, lowPitchRawRatio: 2.2, lowPitchHpRatio: 1.18,
  // Steady-vowel short-horizon prediction (applied to live speaker monitor only, never output 0).
  maxLeadS: 0.08, steadyVoicing: 0.68, steadyHfMax: 0.35, steadyFluxMax: 0.36,
  steadyDropRatio: 0.78, steadyJumpOct: 0.16, steadyMinHops: 2, steadyRiseS: 0.02,
  velTauS: 0.016, maxOctVel: 3.0, envTauS: 0.02, maxEnvVel: 4.0, minEnvVel: -2.5,
  predictGainMin: 0.82, predictGainMax: 1.28, predictGlideS: 0.008,
});
const RING = 8192, MASK = RING - 1, GRAINS = 12;
const { cos, floor, PI } = Math;

function makeBank() {
  return {
    grains: Array.from({ length: GRAINS }, () => ({ out: 0, in: 0, half: 0, tract: 1, gain: 0, live: false })),
    nextMark: 0, lastIn: -1, lastVoiced: false,
  };
}

export class LiveCompanion {
  constructor(rate) {
    this.rate = rate;
    this.frontend = new MelFrontend(rate);
    this.hop = this.frontend.hop;
    this.frame = new Float32Array(this.hop);
    this.ring = new Float32Array(RING);
    this.leadS = 0;
    // Two grain banks: output 0 (reactive, 0-lead for recordings/calls) and output 1 (led monitor).
    this.reactive = makeBank();
    this.monitor = makeBank();
    this.grains = this.reactive.grains;
    this.reset();
  }
  setLead(seconds) {
    const clamped = Number.isFinite(seconds) ? Math.max(0, Math.min(COMPANION_POLICY.maxLeadS, seconds)) : 0;
    if (clamped === this.leadS) return;
    if (this.leadS === 0 && clamped > 0) {
      this.monitor.nextMark = this.reactive.nextMark;
      this.monitor.lastIn = this.reactive.lastIn;
      this.monitor.lastVoiced = this.reactive.lastVoiced;
      this.monitorPitchHz = this.pitchHz;
      this.monitorLevel = 1;
      for (const grain of this.monitor.grains) grain.live = false;
    }
    this.leadS = clamped;
  }
  reset() {
    this.frontend.reset();
    this.ring.fill(0);
    this.gate = new SmoothStopGate(this.rate);
    const gateWinLen = Math.max(16, Math.round(this.rate * COMPANION_POLICY.gateWinS));
    this.gate.winLen = gateWinLen;
    this.gate.buf = new Float32Array(gateWinLen);
    this.gate.closeHold = Math.round(this.rate * COMPANION_POLICY.closeHoldS);
    this.gate.releaseStep = 1 / Math.max(1, Math.round(this.rate * COMPANION_POLICY.releaseS));
    this.now = 0;
    this.fill = 0;
    for (const bank of [this.reactive, this.monitor]) {
      bank.nextMark = 0;
      bank.lastIn = -1;
      bank.lastVoiced = false;
      for (const grain of bank.grains) grain.live = false;
    }
    this.monitorOut = 0;
    this.period = this.rate / COMPANION_POLICY.startHz;
    this.register = 0;
    this.heard = 0;
    this.voice = null;
    this.targetHz = 0;
    this.pitchHz = 0;
    this.monitorTargetHz = 0;
    this.monitorPitchHz = 0;
    this.monitorLevel = 1;
    this.voicing = 0;
    this.steady = 0;
    this.steadyHops = 0;
    this.prevOctave = 0;
    this.prevHpRms = 0;
    this.smoothRms = 0;
    this.octaveVel = 0;
    this.envVel = 0;
    this.floor = COMPANION_POLICY.floorLevel;
    this.rawFloor = COMPANION_POLICY.floorLevel;
    this.speechRms = 0;
    this.speechRawRms = 0;
    this.closedHops = 0;
    this.speaking = false;
  }
  // Every 5 ms: is someone speaking, at what pitch, and is it a steady vowel safe to extrapolate?
  listen() {
    const P = COMPANION_POLICY, dt = this.hop / this.rate;
    const { rms, hpRms, voicing, pitchHz, hfRatio, dMag } = this.frontend.push(this.frame);
    const gateRms = Math.sqrt(this.gate.sumSq / this.gate.winLen);
    const rawDrop = hpRms < P.unvoicedNoiseCap && rms < P.unvoicedRawCap
      && this.speechRawRms > 0 && rms < this.speechRawRms * P.rawDropRatio;
    const closedNoise = !this.gate.open && (voicing < P.voiced || rawDrop) && hpRms < 0.02;
    this.floor = hpRms < this.floor ? Math.max(P.floorLevel / 4, hpRms)
      : rawDrop ? Math.min(0.02, Math.max(this.floor, hpRms))
      : closedNoise ? this.floor + (hpRms - this.floor) * (1 - Math.exp(-dt / P.floorRiseClosedS))
      : this.floor * (1 + dt / P.floorRiseS);
    this.rawFloor = rms < this.rawFloor ? Math.max(P.floorLevel / 4, rms)
      : rawDrop ? Math.min(0.02, Math.max(this.rawFloor, rms))
      : closedNoise && rms < 0.02 ? this.rawFloor + (rms - this.rawFloor) * (1 - Math.exp(-dt / P.floorRiseClosedS))
      : this.rawFloor * (1 + dt / P.floorRiseS);
    const base = Math.max(P.floorLevel, Math.min(this.floor, 0.02));
    const rawBase = Math.max(P.floorLevel, Math.min(this.rawFloor, 0.02));
    const lowPitchVoiced = !rawDrop && voicing >= P.lowPitchVoicing && pitchHz > 0
      && rms > rawBase * P.lowPitchRawRatio
      && hpRms > base * P.lowPitchHpRatio && gateRms > base * 1.15;
    if (this.gate.open) {
      this.closedHops = 0;
      if (!rawDrop && hpRms > this.gate.closeThresh * 1.15 && gateRms > this.gate.closeThresh) {
        const tau = hpRms > this.speechRms ? P.speechAttackS : P.speechDecayS;
        this.speechRms = this.speechRms
          ? this.speechRms + (hpRms - this.speechRms) * (1 - Math.exp(-dt / tau))
          : hpRms;
        const rTau = rms > this.speechRawRms ? P.speechAttackS : P.speechDecayS;
        this.speechRawRms = this.speechRawRms
          ? this.speechRawRms + (rms - this.speechRawRms) * (1 - Math.exp(-dt / rTau))
          : rms;
      }
    } else if (this.gate.gain === 0 && (!rawDrop || ++this.closedHops >= P.reopenGuardHops)) {
      this.speechRms = 0;
      this.speechRawRms = 0;
    }
    const baseClose = lowPitchVoiced ? base * P.lowPitchHpRatio : base * P.closeRatio;
    const closeThresh = Math.max(
      baseClose,
      Math.min(P.speechCloseCap, this.speechRms * P.speechDropRatio),
      rawDrop ? P.unvoicedNoiseCap * 1.1 : 0,
    );
    this.gate.setThresholds(closeThresh);
    // When a full 5 ms hop already confirmed rawDrop and the gate RMS is below closeThresh,
    // credit 75% of closeHold (leaving 1 ms grace) so abrupt speech->room-floor cuts do not
    // double-wait hop + closeHold while preserving natural brief consonant dips.
    if (this.gate.open && rawDrop && gateRms < closeThresh) {
      this.gate.quietCount = Math.max(this.gate.quietCount, Math.round(this.gate.closeHold * 0.75));
    }
    const openThresh = lowPitchVoiced
      ? Math.max(closeThresh, base * P.lowPitchHpRatio)
      : voicing >= P.voiced
        ? Math.max(closeThresh * 1.1, base * P.voicedOpenRatio)
        : Math.max(closeThresh * 1.35, base * P.unvoicedOpenRatio);
    if (!this.gate.open && hpRms > openThresh && gateRms > openThresh) {
      this.gate.allowOpen(true);
      this.speechRms = Math.max(this.speechRms, hpRms);
      this.speechRawRms = Math.max(this.speechRawRms, rms);
    }
    this.speaking = this.gate.open;
    this.voicing = voicing;
    const prevRms = this.prevHpRms;
    this.prevHpRms = hpRms;
    if (!this.speaking || voicing < P.voiced || !pitchHz) {
      this.steadyHops = 0;
      this.steady = 0;
      this.octaveVel = 0;
      this.envVel = 0;
      this.prevOctave = 0;
      this.smoothRms = 0;
      this.monitorLevel += (1 - this.monitorLevel) * (1 - Math.exp(-dt / 0.01));
      return;
    }
    this.period = this.rate / pitchHz;
    this.heard += dt;
    // The speaker's register, in octaves, settles quickly and then moves slowly.
    const octave = Math.log2(pitchHz), settle = Math.max(dt / P.registerS, 1 / (1 + this.heard * 200));
    this.register = this.register ? this.register + (octave - this.register) * settle : octave;
    const middle = 2 ** this.register;
    // Choose once per speaker, with room so a voice near the split does not flip.
    if (!this.voice || (this.heard < 0.6 && Math.abs(Math.log2(middle / P.splitHz)) > 0.15))
      this.voice = middle < P.splitHz ? P.higher : P.lower;
    const nowS = this.now / this.rate;
    const drift = 1 + P.drift * Math.sin(2 * Math.PI * P.driftHz * nowS);
    this.targetHz = Math.max(P.lowestHz, Math.min(P.highestHz,
      middle * this.voice.pitch * 2 ** ((octave - this.register) * P.melody) * drift));
    if (!this.pitchHz) this.pitchHz = this.targetHz;
    this.pitchHz += (this.targetHz - this.pitchHz) * (1 - Math.exp(-dt / P.glideS));

    // Steady-vowel gate: periodic, low high-frequency friction, low spectral flux, non-dropping pitch-period-smoothed energy, smooth pitch.
    // Smoothing hpRms over ~1.35 pitch periods prevents 5 ms hops from beating against low-pitch (100-150 Hz) glottal cycles.
    const rmsTau = Math.max(0.012, 1.35 / Math.max(pitchHz, P.lowestHz));
    const prevSmooth = this.smoothRms;
    this.smoothRms = prevSmooth ? prevSmooth + (hpRms - prevSmooth) * (1 - Math.exp(-dt / rmsTau)) : hpRms;
    const jump = this.prevOctave ? Math.abs(octave - this.prevOctave) : 0;
    const isSteadyVowel = voicing >= P.steadyVoicing && hfRatio <= P.steadyHfMax
      && dMag <= P.steadyFluxMax && prevSmooth > 0 && this.smoothRms >= prevSmooth * P.steadyDropRatio
      && jump <= P.steadyJumpOct;
    if (isSteadyVowel && this.prevOctave) {
      const instOctVel = Math.max(-P.maxOctVel, Math.min(P.maxOctVel, (octave - this.prevOctave) / dt));
      // Snap quickly on a surprise pitch reversal instead of overshooting the old slope.
      if (instOctVel * this.octaveVel < -0.15) this.octaveVel *= 0.2;
      this.octaveVel += (instOctVel - this.octaveVel) * (1 - Math.exp(-dt / P.velTauS));
      const instEnvVel = Math.max(P.minEnvVel, Math.min(P.maxEnvVel, Math.log(this.smoothRms / Math.max(prevSmooth, 1e-6)) / dt));
      if (instEnvVel * this.envVel < -0.25) this.envVel *= 0.2;
      this.envVel += (instEnvVel - this.envVel) * (1 - Math.exp(-dt / P.envTauS));
      if (++this.steadyHops >= P.steadyMinHops) this.steady = Math.min(1, this.steady + dt / P.steadyRiseS);
    } else {
      this.steadyHops = 0;
      this.steady = 0;
      this.octaveVel *= 0.25;
      this.envVel = 0;
    }
    this.prevOctave = octave;

    // Live monitor target: extrapolate pitch & level across device latency + internal glide only during steady vowels.
    const horizon = this.leadS * this.steady;
    const pitchLookahead = horizon > 0 ? horizon + P.predictGlideS : 0;
    const predOctave = octave + this.octaveVel * pitchLookahead;
    const futureDrift = 1 + P.drift * Math.sin(2 * Math.PI * P.driftHz * (nowS + horizon));
    this.monitorTargetHz = Math.max(P.lowestHz, Math.min(P.highestHz,
      middle * this.voice.pitch * 2 ** ((predOctave - this.register) * P.melody) * futureDrift));
    if (!this.monitorPitchHz) this.monitorPitchHz = this.monitorTargetHz;
    const mGlide = this.steady > 0 ? P.predictGlideS : P.glideS;
    this.monitorPitchHz += (this.monitorTargetHz - this.monitorPitchHz) * (1 - Math.exp(-dt / mGlide));
    const targetLevel = horizon > 0
      ? Math.max(P.predictGainMin, Math.min(P.predictGainMax, Math.exp(this.envVel * horizon)))
      : 1;
    this.monitorLevel += (targetLevel - this.monitorLevel) * (1 - Math.exp(-dt / (this.steady > 0 ? 0.012 : 0.01)));
  }
  // Line a new grain up with the one before, so whole pitch pulses are kept intact.
  align(guess, period, from) {
    const { ring, now } = this;
    const oldest = Math.max(0, now - RING + 1);
    const reach = Math.round(period * 0.14), half = Math.round(period * 0.5);
    const minShift = Math.max(-reach, oldest - guess);
    const maxShift = Math.min(reach, now - guess);
    let best = Math.max(oldest, Math.min(now, guess)), score = -Infinity;
    for (let shift = minShift; shift <= maxShift; shift += 3) {
      const at = guess + shift;
      const lo = Math.max(-half, oldest - from, oldest - at);
      const hi = Math.min(half, now - from, now - at);
      if (lo > hi) continue;
      let dot = 0, energy = 1e-9;
      for (let i = lo; i <= hi; i += 3) {
        const a = ring[(from + i) & MASK], b = ring[(at + i) & MASK];
        dot += a * b;
        energy += b * b;
      }
      const match = dot / Math.sqrt(energy);
      if (match > score) { score = match; best = at; }
    }
    return best;
  }
  scheduleBank(bank, pitchHz, levelScale, reduceReach) {
    const P = COMPANION_POLICY, voiced = this.voicing >= P.voiced && pitchHz > 0 && this.speaking;
    const oldest = Math.max(0, this.now - RING + 1);
    const tract = this.voice?.tract ?? 1;
    const half = voiced ? Math.min(this.period, this.rate / 70) : P.noiseGrainS * this.rate;
    const lead = half / tract, spacing = voiced ? this.rate / pitchHz : lead;
    // The newest place whose sound will have arrived by the time each part of the grain plays.
    const reach = voiced ? half * (reduceReach ? 0.36 : 0.64) + 4 : 2;
    let at = Math.floor(this.now - Math.max(reach, half - lead));
    if (voiced && bank.lastVoiced) {
      const steps = Math.floor((at - bank.lastIn) / this.period);
      at = steps <= 0 ? bank.lastIn : steps > 6 ? at : this.align(Math.round(bank.lastIn + steps * this.period), this.period, Math.round(bank.lastIn));
    }
    at = Math.max(oldest, Math.min(this.now, at));
    bank.lastIn = at;
    bank.lastVoiced = voiced;
    const grain = bank.grains.find(each => !each.live);
    if (grain) Object.assign(grain, {
      out: this.now + lead, in: at, half, tract,
      gain: Math.min(1.4, Math.sqrt(spacing / lead) * levelScale), live: true,
    });
    bank.nextMark = this.now + spacing;
  }
  sumBank(grains) {
    const oldest = Math.max(0, this.now - RING + 1);
    let sum = 0;
    for (let index = 0; index < grains.length; index++) {
      const grain = grains[index];
      if (!grain.live) continue;
      const offset = (this.now - grain.out) * grain.tract;
      if (offset >= grain.half) { grain.live = false; continue; }
      const place = grain.in + offset, whole = floor(place), part = place - whole;
      if (whole < oldest || whole > this.now) continue;
      const value = part === 0 || whole === this.now
        ? this.ring[whole & MASK]
        : this.ring[whole & MASK] * (1 - part) + this.ring[(whole + 1) & MASK] * part;
      sum += value * grain.gain * (0.5 + 0.5 * cos(PI * offset / grain.half));
    }
    return sum;
  }
  // One microphone sample in, one reactive companion sample out (monitorOut holds the led monitor sample when leadS > 0).
  sample(mic) {
    this.ring[this.now & MASK] = mic;
    this.frame[this.fill++] = mic;
    if (this.fill === this.hop) { this.fill = 0; this.listen(); }
    if (this.now >= this.reactive.nextMark)
      this.scheduleBank(this.reactive, this.pitchHz, 1, false);
    const reactiveSum = this.sumBank(this.reactive.grains);
    let monitorSum = reactiveSum;
    if (this.leadS > 0) {
      if (this.now >= this.monitor.nextMark)
        this.scheduleBank(this.monitor, this.monitorPitchHz, this.monitorLevel, this.steady > 0);
      monitorSum = this.sumBank(this.monitor.grains);
    }
    this.now++;
    const gateGain = this.gate.processSample(mic, 1);
    this.monitorOut = monitorSum * gateGain;
    return reactiveSum * gateGain;
  }
}
export { COMPANION_POLICY };
