import { BLOCK, PAST, RATE } from './samples.mjs';

// Native 48 kHz input, continuous 3:1 decimation. State persists across render quanta.
// scipy.signal.minimum_phase(firwin(121, 7000, fs=48000, window=('kaiser', 8)))
const taps = Float32Array.of(0.0172080487, 0.058211619, 0.125336882, 0.202419674, 0.258027284, 0.259589448, 0.19351609, 0.0783437141, -0.0399947554, -0.111118846, -0.108630078, -0.0459130588, 0.0321049441, 0.0768423106, 0.0656774882, 0.0137715002, -0.0392943183, -0.05800662, -0.0343024526, 0.00985263035, 0.0409544317, 0.0387447133, 0.00911714607, -0.0230740492, -0.0341716883, -0.0188143809, 0.00827216923, 0.0255661731, 0.0215412835, 0.00205417576, -0.0162264981, -0.0197574488, -0.00794498807, 0.00811144316, 0.015648139, 0.0102017534, -0.00213285483, -0.0108901169, -0.00993906754, -0.00156759287, 0.00658210615, 0.00827914672, 0.00332128565, -0.00328886564, -0.00612633246, -0.00368495326, 0.00113248394, 0.00409586529, 0.00324692281, 3.41705822e-05, -0.00250294421, -0.00248652525, -0.000492437878, 0.00142507648, 0.00172287523, 0.000538155697, -0.000793152833, -0.00111842829, -0.000403097829, 0.000477518192, 0.000706884069);
export class Decimator {
  buf = new Float32Array(taps.length);
  pos = 0;
  phase = 0;
  push(x) {
    this.buf[this.pos++] = x;
    if (this.pos === taps.length) this.pos = 0;
    if (++this.phase !== 3) return null;
    this.phase = 0;
    let sum = 0, j = this.pos;
    for (let i = 0; i < taps.length; i++) {
      if (j === 0) j = taps.length;
      sum += taps[i] * this.buf[--j];
    }
    return Math.min(1, Math.max(-1, sum));
  }
}

// Digital stop simulation. The lab always preserves the unmuted forecast for scoring.
const N = 80, FADE = 160, BANDS = 8;
const coefficients = Float32Array.from([1, 2, 3, 5, 8, 12, 20, 31], k => 2 * Math.cos(2 * Math.PI * k / N));
function bands(x, offset, out) {
  let total = 1e-12, energy = 0;
  for (let i = 0; i < N; i++) energy += x[offset+i] ** 2;
  for (let k = 0; k < BANDS; k++) {
    let a = 0, b = 0;
    for (let i = 0; i < N; i++) {
      const next = x[offset+i] + coefficients[k]*a - b;
      b = a;
      a = next;
    }
    out[k] = Math.sqrt(Math.max(0, a*a + b*b - coefficients[k]*a*b));
    total += out[k];
  }
  for (let k = 0; k < BANDS; k++) out[k] /= total;
  return energy / N;
}

// Power of each block above 120 Hz, so that DC and 60 Hz hum do not count as speech while voice
// fundamentals are preserved. Capped by full-band block power so cuts to digital silence do not ring.
const HIGH = Math.exp(-2 * Math.PI * 120 / RATE);
const SETTLE = 16; // skip 1 ms, in which a sound that just ended still rings in the filter
class HighPower {
  a = 0; b = 0; x = 0; y = 0;
  push(v) {
    this.a = HIGH * (this.a + v - this.x);
    this.x = v;
    this.b = HIGH * (this.b + this.a - this.y);
    this.y = this.a;
    return this.b ** 2;
  }
  block(x, offset) {
    let sum = 0, raw = 0;
    for (let i = 0; i < N; i++) {
      const v = x[offset + i], power = this.push(v);
      raw += v * v;
      if (i >= SETTLE) sum += power;
    }
    return Math.min(raw / N, sum / (N - SETTLE));
  }
}
const SLACK = 4;      // blocks (20 ms) by which a pause may be forecast early
const LATE = 5;       // blocks (25 ms) by which a pause may be forecast late
const DROP = 0.1;     // the input must be 10 dB below the forecast
const KEEP = 0.98;    // per block, so the level error covers about 250 ms
const RESUME = 4;     // and rise 6 dB above its level at the stop before sound may return
const MIN_SCALE = 0.14;
const WEAK = 0.07;    // below this forecast-to-speech average power ratio, fall back to near-silence

export class StopGate {
  live = new Float32Array(BANDS);
  prior = new Float32Array(BANDS);
  gainIndex = 0;
  held = false;
  stops = 0;
  waits = 0;
  reason = null; // why the last stop or wait happened
  input = new HighPower();
  heardSum = 0;  // recent input and forecast power, for the forecast's level error
  forecastSum = 0;
  waiting = false; // a forecast sound has started, but nothing is heard yet
  quiet = 0;     // the input level that ends a silence, or 0 when there is none
  prev = Infinity; // previous block's input level, for symmetric 10 ms silence checks
  // Only pred[0..written) exists. A positive lag must also have been forecast already.
  inspect(block, pred, at, first, written, abandon = 0, allowMismatch = true) {
    const energy = bands(block, 0, this.live);
    let best = Infinity, expected = 0;
    if (allowMismatch) {
      for (let i = Math.max(at - 6*N, first); i <= at + 6*N && i + N <= written; i += N) {
        const power = bands(pred, i, this.prior);
        if (i === at) expected = power;
        if (power < 1e-6) continue;
        let distance = 0;
        for (let k = 0; k < BANDS; k++) distance += Math.abs(this.live[k] - this.prior[k]);
        best = Math.min(best, distance);
      }
    }
    const silent = this.silent(block, energy, pred, at, first, written);
    return this.hold(abandon >= 0.8 ? 'off' : silent ?? (allowMismatch && expected > 1e-5 && best > 1.35 ? 'mismatch' : null));
  }
  scale() {
    return this.forecastSum > 0 ? Math.min(10, Math.max(MIN_SCALE, this.heardSum / this.forecastSum)) : 1;
  }
  // The talker is silent when the input is far below the forecast at every nearby time. Comparing with
  // the forecast finds a stop in a noisy room and ignores the short closures inside words. When the
  // forecast's recent average is weak compared to heard speech, fall back to the near-silence rule.
  silent(block, energy, pred, at, first, written) {
    const level = this.input.block(block, 0);
    const avg2 = 0.5 * (level + this.prev);
    const hadPrev = this.prev < Infinity;
    this.prev = level;
    const start = Math.max(first, at - (SLACK + 2) * N), filter = new HighPower();
    let lowest = Infinity, low2 = Infinity, next = Infinity, before = 0, now = 0, prevPower = Infinity;
    if (start < written) {
      filter.x = pred[start];
      for (let i = start; i <= at + LATE * N && i + N <= written; i += N) {
        const power = filter.block(pred, i);
        if (i >= at - SLACK * N) {
          lowest = Math.min(lowest, power);
          if (prevPower < Infinity) low2 = Math.min(low2, 0.5 * (power + prevPower));
        }
        if (i >= at - SLACK * N && i < at) before = Math.max(before, power);
        if (i === at) now = power;
        if (i === at || i === at + N) next = Math.min(next, power);
        prevPower = power;
      }
    }
    const active = at >= first && now > 0 && lowest > 0 && lowest < Infinity;
    const steady = now >= 1e-6 && lowest >= 1e-6 && lowest < Infinity;
    const heardAvg = this.heardSum * (1 - KEEP);
    // If the forecast's recent average while speech is heard is weak (and the current forecast block
    // is not a loud onset), use the committed near-silence rule unchanged.
    if (this.heardSum > 0 && this.forecastSum < this.heardSum * WEAK && now < heardAvg * 0.5) {
      this.quiet = 0;
      this.waiting = false;
      this.prev = Infinity;
      if (energy < 1e-6) return 'silence';
      if (active) {
        this.heardSum = this.heardSum * KEEP + level;
        this.forecastSum = this.forecastSum * KEEP + now;
      }
      return null;
    }
    if (this.quiet && level < this.quiet) {
      // While stopped, still learn slowly on loud steady speech so a forecast that is steadily too loud
      // can recover, without learning on room noise or false starts.
      if (steady && level >= 1e-4 && level >= now * MIN_SCALE * DROP) {
        this.heardSum = this.heardSum * 0.995 + level * 0.25;
        this.forecastSum = this.forecastSum * 0.995 + now * 0.25;
      }
      const scale = this.scale();
      if (!(scale < 0.5 && steady && level >= lowest * scale * DROP)) {
        this.prev = Infinity;
        return this.waiting ? 'waiting' : 'silence';
      }
    }
    const wasQuiet = this.quiet > 0;
    this.quiet = 0;
    this.waiting = false;
    const scale = this.scale();
    const far = power => power >= 1e-10 && power < Infinity && level < power * scale * DROP;
    const far2 = hadPrev && low2 >= 1e-10 && low2 < Infinity && avg2 < low2 * scale * DROP;
    // A sound that only the forecast has started (or that has not reached `at` yet) waits for input.
    if ((far(now) && far(next) && before < now * DROP) || (at < first && far(lowest))) {
      this.quiet = Math.max(1e-6, level * RESUME);
      this.waiting = true;
      this.prev = Infinity;
      return 'waiting';
    }
    if (at >= first && now === 0 && level < 1e-5) {
      this.waiting = true;
      this.prev = Infinity;
      return 'waiting';
    }
    if (lowest === Infinity ? energy < 1e-6 : (wasQuiet ? far(lowest) : (far(lowest) || far2))) {
      this.quiet = Math.max(1e-6, level * RESUME);
      this.prev = Infinity;
      return 'silence';
    }
    if (active) {
      this.heardSum = this.heardSum * KEEP + level;
      this.forecastSum = this.forecastSum * KEEP + now;
    }
    return null;
  }
  // Fade out for a reason, or fade back in when there is none.
  hold(reason) {
    const stop = reason !== null;
    if (stop && !this.held && this.gainIndex > 0) {
      if (reason === 'waiting') this.waits++;
      else this.stops++;
      this.reason = reason;
    }
    this.held = stop;
    return stop;
  }
  sample(value) {
    this.gainIndex = Math.min(FADE, Math.max(0, this.gainIndex + (this.held ? -1 : 1)));
    return value * (0.5 - 0.5*Math.cos(Math.PI * this.gainIndex / FADE));
  }
}

const WARM = Math.ceil(PAST / BLOCK) * BLOCK; // 65 ms predictor context warmup at 16 kHz

// Queue each 5 ms forecast for its target time on one 16 kHz sample clock. By default `playAhead` is
// 0 ms so each sample plays at the moment it describes (audible lead 0). With
// `playAhead > 0` (up to `delay`), `played[t]` emits the forecast for target sample `t + lead` at
// wall-clock input sample `t` (writing the next 5 ms block before sample `t` is pushed). On stop,
// whatever is playing fades out over 10 ms and all remaining queued predictions are dropped until a
// fresh post-stop predictor context re-arms `eligibleFrom`. Raw `predicted` stays unmuted for scoring.
export class ForecastQueue {
  constructor(predictor, delay, { seconds = 8, detect = true, onStop = null, playAhead = 0 } = {}) {
    if (!Number.isFinite(playAhead) || playAhead < 0 || playAhead > delay) {
      throw RangeError('playAhead must be between 0 and delay');
    }
    this.gate = new StopGate();
    this.predictor = predictor;
    this.offset = delay * RATE / 1000;
    this.lead = Math.round(playAhead * RATE / 1000);
    this.detect = detect;
    this.onStop = onStop;
    this.isOff = false;
    this.block = new Float32Array(BLOCK);
    this.actual = new Float32Array(seconds * RATE);
    this.predicted = new Float32Array(this.actual.length);
    this.gated = new Float32Array(this.actual.length);
    this.played = new Float32Array(this.actual.length);
    this.rawPresent = new Uint8Array(this.actual.length);
    this.cursor = 0;
    this.first = null;
    this.written = 0;
    this.eligibleFrom = 0;
  }

  // An explicit stop. It takes effect at the next 5 ms block and is final.
  off() { this.isOff = true; }

  // Take one 16 kHz sample. Returns false once the queue is full.
  push(x) {
    this.block[this.cursor % BLOCK] = x;
    this.actual[this.cursor++] = x;
    if (this.cursor === this.actual.length) return false;
    if (this.cursor % BLOCK !== 0) return true;
    const frame = this.predictor.push(this.block);
    const target = this.cursor + this.offset;
    if (frame && target + BLOCK <= this.predicted.length) {
      this.first ??= target;
      this.predicted.set(frame, target);
      this.rawPresent.fill(1, target, target + BLOCK);
      this.written = target + BLOCK;
    }
    const playFrom = this.cursor + this.lead;
    // With play-ahead enabled, let the gate judge stops against `predicted` from `first` onward
    // (used only to judge, never played before `eligibleFrom`) so neither the mute hold nor the
    // `lead` ms reopen window falls back to the -60 dBFS rule in a -50 dBFS room.
    const lookupFirst = this.lead > 0 ? (this.first ?? Infinity) : Math.max(this.first ?? Infinity, this.eligibleFrom);
    const allowMismatch = this.lead === 0 || this.cursor - BLOCK >= this.eligibleFrom;
    const stops = this.gate.stops;
    const stopped = this.detect
      ? this.gate.inspect(this.block, this.predicted, this.cursor - BLOCK, lookupFirst, this.written, this.isOff ? 1 : 0, allowMismatch)
      : this.gate.hold(this.isOff ? 'off' : null);
    if (this.gate.stops > stops) this.onStop?.(this.gate.reason, this.cursor, this.cursor + this.gate.gainIndex);
    if (stopped && !this.gate.waiting) {
      // Invalidate pre-stop and during-stop queued predictions (including during startup
      // before `this.first`) plus any forecast whose 64 ms context overlaps abandoned audio.
      this.eligibleFrom = Math.max(this.eligibleFrom, this.cursor + WARM + this.offset);
    }
    if (this.first !== null && playFrom >= this.first) {
      const end = Math.min(this.played.length, this.cursor + BLOCK, this.written - this.lead);
      if (stopped || (playFrom < this.eligibleFrom && this.gate.gainIndex > 0)) {
        this.gate.held = true;
        for (let i = this.cursor; i < end; i++) {
          const out = this.gate.gainIndex > 0 ? this.gate.sample(this.predicted[i + this.lead]) : 0;
          this.played[i] = out;
          this.gated[i + this.lead] = out;
        }
      } else if (playFrom >= this.eligibleFrom) {
        for (let i = this.cursor; i < end; i++) {
          const out = this.gate.sample(this.predicted[i + this.lead]);
          this.played[i] = out;
          this.gated[i + this.lead] = out;
        }
      }
    }
    return true;
  }

  review() {
    const first = this.first ?? this.cursor;
    return {
      actual: this.actual.slice(first, this.cursor),
      predicted: this.predicted.slice(first, this.cursor),
      gated: this.gated.slice(first, this.cursor),
      played: this.played.slice(first, this.cursor),
      stops: this.gate.stops,
      waits: this.gate.waits,
      first,
      offset: this.offset,
      cursor: this.cursor,
      fullActual: this.actual.slice(0, this.cursor),
      fullPredicted: this.predicted.slice(0, this.cursor),
      fullGated: this.gated.slice(0, this.cursor),
      rawPresent: this.rawPresent.slice(0, this.cursor),
    };
  }
}

export function timingReport({ sampleRate, baseLatency, outputLatency }, loopbackMs) {
  if (sampleRate !== 48000) throw Error('Waveform Lab needs a 48 kHz audio context.');
  const reported = Number.isFinite(baseLatency + outputLatency)
    ? ((baseLatency + outputLatency) * 1000).toFixed(1) + ' ms reported output latency' : 'Output latency unknown';
  if (!Number.isFinite(loopbackMs) || loopbackMs <= 0) return reported + ' · No measured loopback. Net lead unverified.';
  if (loopbackMs > 45) return reported + ' · Path exceeds 45 ms. Use wired audio and recalibrate.';
  return reported + ' · Required horizon ' + (250 + loopbackMs).toFixed(1) + ' ms for 250 ms net lead.';
}

// Compare a reference chirp and its recorded return in one synchronized stereo
// file. Require a unique peak. This never retimes speech or changes its score.
export function loopback(reference, returned) {
  if (reference.length !== returned.length || reference.length < 2400) throw Error('Need two synchronized channels.');
  let peak = 0;
  for (let i = 1; i < reference.length; i++) if (Math.abs(reference[i]) > Math.abs(reference[peak])) peak = i;
  const start = Math.max(0, peak - 640), n = 1440;
  const last = Math.min(24000, reference.length - start - n);
  if (last < 2400 || Math.abs(reference[peak]) < 0.001) throw Error('Record a reference pulse with a longer tail.');
  let power = 0;
  for (let i = 0; i < n; i++) power += reference[start+i] ** 2;
  const values = new Float64Array(last+1);
  let best = 0;
  for (let lag = 0; lag <= last; lag++) {
    let dot = 0, energy = 0;
    for (let i = 0; i < n; i++) {
      const sample = returned[start+i+lag];
      energy += sample * sample;
      dot += reference[start+i] * sample;
    }
    values[lag] = Math.abs(dot) / Math.sqrt(power * energy + 1e-14);
    if (values[lag] > values[best]) best = lag;
  }
  if (!best || best === last || values[best] < 0.6 ||
      values.some((score, lag) => Math.abs(lag-best) > 48 && score > values[best]*0.9)) {
    throw Error('No unique delayed chirp. Check the reference and return channels.');
  }
  return best / 48;
}
