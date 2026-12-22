// A second speaker made from the live voice: the person's own words a few milliseconds later, in
// another register, with a different vocal-tract size and its own intonation. It only reshapes
// sound that has already been spoken, so it can follow anything and never guesses a word.
import { MelFrontend, SmoothStopGate } from 'jinxycat-unison';
const COMPANION_POLICY = Object.freeze({
  // Speakers below the split get a higher companion, the others a lower one.
  splitHz: 165, higher: { pitch: 1.6, tract: 1.16 }, lower: { pitch: 0.62, tract: 0.86 },
  startHz: 150, registerS: 1.5, lowestHz: 65, highestHz: 420,
  // Its melody moves less than the person's and has a slow drift of its own.
  melody: 0.6, driftHz: 0.7, drift: 0.025, glideS: 0.03,
  voiced: 0.5, noiseGrainS: 0.004, openRatio: 3, closeRatio: 1.8, floorLevel: 0.0012, floorRiseS: 4,
});
const RING = 8192, MASK = RING - 1, GRAINS = 12;
const { cos, floor, PI } = Math;

export class LiveCompanion {
  constructor(rate) {
    this.rate = rate;
    this.frontend = new MelFrontend(rate);
    this.hop = this.frontend.hop;
    this.frame = new Float32Array(this.hop);
    this.ring = new Float32Array(RING);
    // Each grain: centre in the output, centre in the input, half length in the input, tract, gain.
    this.grains = Array.from({ length: GRAINS }, () => ({ out: 0, in: 0, half: 0, tract: 1, gain: 0, live: false }));
    this.reset();
  }
  reset() {
    this.frontend.reset();
    this.ring.fill(0);
    this.gate = new SmoothStopGate(this.rate);
    this.now = 0;
    this.fill = 0;
    this.nextMark = 0;
    this.lastIn = -1;
    this.lastVoiced = false;
    this.period = this.rate / COMPANION_POLICY.startHz;
    this.register = 0;
    this.heard = 0;
    this.voice = null;
    this.targetHz = 0;
    this.pitchHz = 0;
    this.voicing = 0;
    this.floor = COMPANION_POLICY.floorLevel;
    this.speaking = false;
    for (const grain of this.grains) grain.live = false;
  }
  // Every 5 ms: is someone speaking, at what pitch, and where should the companion's pitch be?
  listen() {
    const P = COMPANION_POLICY, { hpRms, voicing, pitchHz } = this.frontend.push(this.frame);
    this.floor = hpRms < this.floor ? Math.max(P.floorLevel / 4, hpRms)
      : this.floor * (1 + this.hop / this.rate / P.floorRiseS);
    const base = Math.max(P.floorLevel, Math.min(this.floor, 0.02));
    this.gate.setThresholds(base * P.closeRatio);
    if (hpRms > base * P.openRatio) this.gate.allowOpen(true);
    this.speaking = this.gate.open;
    this.voicing = voicing;
    if (!this.speaking || voicing < P.voiced || !pitchHz) return;
    this.period = this.rate / pitchHz;
    this.heard += this.hop / this.rate;
    // The speaker's register, in octaves, settles quickly and then moves slowly.
    const octave = Math.log2(pitchHz), settle = Math.max(this.hop / this.rate / P.registerS, 1 / (1 + this.heard * 200));
    this.register = this.register ? this.register + (octave - this.register) * settle : octave;
    const middle = 2 ** this.register;
    // Choose once per speaker, with room so a voice near the split does not flip.
    if (!this.voice || (this.heard < 0.6 && Math.abs(Math.log2(middle / P.splitHz)) > 0.15))
      this.voice = middle < P.splitHz ? P.higher : P.lower;
    const drift = 1 + P.drift * Math.sin(2 * Math.PI * P.driftHz * this.now / this.rate);
    this.targetHz = Math.max(P.lowestHz, Math.min(P.highestHz,
      middle * this.voice.pitch * 2 ** ((octave - this.register) * P.melody) * drift));
    if (!this.pitchHz) this.pitchHz = this.targetHz;
    this.pitchHz += (this.targetHz - this.pitchHz) * (1 - Math.exp(-this.hop / this.rate / P.glideS));
  }
  // Line a new grain up with the one before, so whole pitch pulses are kept intact.
  align(guess, period) {
    const { ring } = this, reach = Math.round(period * 0.14), half = Math.round(period * 0.5), from = Math.round(this.lastIn);
    let best = guess, score = -Infinity;
    for (let shift = -reach; shift <= reach; shift += 3) {
      const at = guess + shift;
      let dot = 0, energy = 1e-9;
      for (let i = -half; i <= half; i += 3) {
        const a = ring[(from + i) & MASK], b = ring[(at + i) & MASK];
        dot += a * b;
        energy += b * b;
      }
      const match = dot / Math.sqrt(energy);
      if (match > score) { score = match; best = at; }
    }
    return best;
  }
  schedule() {
    const P = COMPANION_POLICY, voiced = this.voicing >= P.voiced && this.pitchHz > 0 && this.speaking;
    const tract = this.voice?.tract ?? 1;
    const half = voiced ? Math.min(this.period, this.rate / 70) : P.noiseGrainS * this.rate;
    const lead = half / tract, spacing = voiced ? this.rate / this.pitchHz : lead;
    // The newest place whose sound will have arrived by the time each part of the grain plays.
    const reach = voiced ? half * 0.64 + 4 : 2;
    let at = Math.floor(this.now - Math.max(reach, half - lead));
    if (voiced && this.lastVoiced) {
      const steps = Math.floor((at - this.lastIn) / this.period);
      at = steps <= 0 ? this.lastIn : steps > 6 ? at : this.align(Math.round(this.lastIn + steps * this.period), this.period);
    }
    this.lastIn = at;
    this.lastVoiced = voiced;
    const grain = this.grains.find(each => !each.live);
    if (grain) Object.assign(grain, { out: this.now + lead, in: at, half, tract, gain: Math.min(1.3, Math.sqrt(spacing / lead)), live: true });
    this.nextMark = this.now + spacing;
  }
  // One microphone sample in, one companion sample out.
  sample(mic) {
    this.ring[this.now & MASK] = mic;
    this.frame[this.fill++] = mic;
    if (this.fill === this.hop) { this.fill = 0; this.listen(); }
    if (this.now >= this.nextMark) this.schedule();
    let sum = 0;
    for (let index = 0; index < this.grains.length; index++) {
      const grain = this.grains[index];
      if (!grain.live) continue;
      const offset = (this.now - grain.out) * grain.tract;
      if (offset >= grain.half) { grain.live = false; continue; }
      const place = grain.in + offset, whole = floor(place), part = place - whole;
      const value = this.ring[whole & MASK] * (1 - part) + this.ring[(whole + 1) & MASK] * part;
      sum += value * grain.gain * (0.5 + 0.5 * cos(PI * offset / grain.half));
    }
    this.now++;
    return this.gate.processSample(mic, sum);
  }
}
export { COMPANION_POLICY };
