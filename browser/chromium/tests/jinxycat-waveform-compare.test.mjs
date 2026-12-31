// Offline Node tests for record-and-compare invariants (requirements a, b, c, d, honesty, 30s cap):
// - Main "What it predicted" track is strictly the raw causal forecast (`fullPredicted`), NEVER post-hoc
//   altered by later microphone sound (unlike StopGate muting `fullGated`).
// - Every predicted block matches exact offline causal rebuild from prior microphone samples only;
//   mutating microphone samples strictly after `madeAt` changes zero samples of any earlier forecast block.
// - Where there was no prediction (start-up `[0, first)` and any unwritten tail), `rawPresent === 0` and
//   `fullPredicted` is exact digital silence (never filled with real voice). Quiet active forecasts at
//   100 ms and 250 ms remain `rawPresent === 1`.
// - Capture worklet stays strictly silent, defaults to 8 s, and supports `seconds: 30` with `reachedCap`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK, DELAYS, PAST, RATE, SampleForecast, history, render } from '../jinxycat/experiments/waveform/samples.mjs';
import { ForecastQueue } from '../jinxycat/experiments/waveform/timing.mjs';
import {
  DualTrackPlayer,
  computeCompareScore,
  encodeWavMono,
  formatSummarySentence,
  friendlyMicError,
  mountCompare,
} from '../jinxycat/experiments/waveform/compare.mjs';

const weights = JSON.parse(
  readFileSync(new URL('../jinxycat/experiments/waveform/samples.json', import.meta.url)),
);
const WARM = Math.ceil(PAST / BLOCK) * BLOCK; // 1040 samples (65 ms at 16 kHz)

let ForecastCapture;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  port = {
    postMessage: (data) => {
      if (data?.error) this.error = data.error;
      if (data?.actual) this.review = data;
    },
  };
};
globalThis.registerProcessor = (name, cls) => {
  if (name === 'forecast-capture') ForecastCapture = cls;
};
await import('../jinxycat/experiments/waveform/capture.mjs');

function makeVoice(length, { amp = 0.2, f0 = 190, start = 0, end = length } = {}) {
  const out = new Float32Array(length);
  for (let i = Math.max(0, start); i < Math.min(length, end); i++) {
    const ph = (2 * Math.PI * f0 * i) / RATE;
    out[i] = amp * (Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph));
  }
  return out;
}

function runCapture(audio, { delay = 10, rate = RATE, seconds } = {}) {
  const prevRate = globalThis.sampleRate;
  globalThis.sampleRate = rate;
  try {
    const opts = seconds === undefined ? { weights, delay } : { weights, delay, seconds };
    const proc = new ForecastCapture({ processorOptions: opts });
    let frame = 0;
    let outputNonZero = false;
    for (let i = 0; i < audio.length; i += 128) {
      globalThis.currentFrame = frame;
      const chunk = audio.subarray(i, Math.min(audio.length, i + 128));
      const outBuf = new Float32Array(chunk.length);
      const keep = proc.process([[chunk]], [[outBuf]]);
      for (let j = 0; j < outBuf.length; j++) {
        if (outBuf[j] !== 0) outputNonZero = true;
      }
      frame += chunk.length;
      if (!keep) break;
    }
    proc.port.onmessage();
    return { review: proc.review ?? null, error: proc.error ?? null, outputNonZero };
  } finally {
    delete globalThis.currentFrame;
    globalThis.sampleRate = prevRate;
  }
}

test('a: raw main track changes 0 earlier samples after any later mic edit (including sudden stop at leads >= 20 ms) and matches exact causal rebuild', () => {
  const base = makeVoice(RATE * 2);
  for (const delay of DELAYS) {
    const leadSamples = (delay * RATE) / 1000;
    const { review, error, outputNonZero } = runCapture(base, { delay });
    assert.equal(error, null);
    assert.equal(outputNonZero, false, `capture worklet must stay silent at delay=${delay}`);
    assert.equal(review.fullActual.length, base.length);
    assert.equal(review.fullPredicted.length, base.length);
    assert.equal(review.fullGated.length, base.length);
    assert.equal(review.rawPresent.length, base.length);
    assert.equal(review.first, WARM + leadSamples);
    assert.equal(review.offset, leadSamples);

    // Every block in fullPredicted matches exact causal rebuild from prior microphone audio ONLY!
    for (let madeAt = WARM; madeAt + leadSamples + BLOCK <= base.length; madeAt += BLOCK) {
      const targetStart = madeAt + leadSamples;
      const rebuilt = render(history(review.fullActual.subarray(madeAt - PAST, madeAt)), delay, weights[delay]);
      assert.deepEqual(
        review.fullPredicted.subarray(targetStart, targetStart + BLOCK),
        rebuilt,
        `delay=${delay} madeAt=${madeAt}: fullPredicted differed from causal rebuild`,
      );
    }

    // Mutate microphone samples strictly after madeAt (including dropping to sudden silence, which triggers StopGate!).
    const madeAt = WARM + BLOCK * 25;
    const suddenStop = base.slice();
    suddenStop.fill(0, madeAt);
    const other = runCapture(suddenStop, { delay }).review;

    // Main track (fullPredicted) MUST be bit-identical through madeAt + leadSamples + BLOCK!
    const invariantEnd = madeAt + leadSamples + BLOCK;
    assert.deepEqual(
      review.fullPredicted.subarray(0, invariantEnd),
      other.fullPredicted.subarray(0, invariantEnd),
      `delay=${delay}: later mic edit changed an earlier sample on the main raw predicted track`,
    );
    assert.notDeepEqual(
      review.fullActual.subarray(madeAt, madeAt + BLOCK),
      other.fullActual.subarray(madeAt, madeAt + BLOCK),
    );
  }
});

test('b: rawPresent marks startup and unwritten tail as 0 (exact silence, never real voice) and keeps active & quiet predictions as 1', () => {
  // Voice [0..1.0s], silence pause [1.0..1.5s], voice [1.5..2.0s]
  const total = RATE * 2;
  const sig = new Float32Array(total);
  const seg1 = makeVoice(total, { start: 0, end: RATE });
  const seg2 = makeVoice(total, { f0: 230, start: Math.round(RATE * 1.5), end: total });
  for (let i = 0; i < total; i++) sig[i] = seg1[i] + seg2[i];

  for (const delay of [10, 100, 250]) {
    const { review, error } = runCapture(sig, { delay });
    assert.equal(error, null);
    const { fullActual, fullPredicted, rawPresent, first } = review;

    // 1. Start-up [0, first): rawPresent === 0, exact silence in fullPredicted even though fullActual is loud!
    let startupVoiceEnergy = 0;
    for (let i = 0; i < first; i++) {
      assert.equal(rawPresent[i], 0, `delay=${delay}: startup sample ${i} must have rawPresent 0`);
      assert.equal(Math.abs(fullPredicted[i]), 0, `delay=${delay}: startup sample ${i} must play silence`);
      startupVoiceEnergy += fullActual[i] * fullActual[i];
    }
    assert.ok(startupVoiceEnergy > 1, 'sanity check: startup microphone audio was non-silent');

    // 2. From first onward where causal blocks were produced (including quiet 100/250 ms & pause forecasts!): rawPresent === 1!
    for (let i = first; i < fullPredicted.length - BLOCK; i++) {
      assert.equal(rawPresent[i], 1, `delay=${delay}: expected rawPresent === 1 at ${i}`);
    }

    // 3. Universal invariant: EVERY sample with rawPresent !== 1 MUST be exact digital silence!
    for (let i = 0; i < fullPredicted.length; i++) {
      if (rawPresent[i] !== 1) {
        assert.equal(Math.abs(fullPredicted[i]), 0, `delay=${delay}: non-zero audio at no-prediction sample ${i}`);
      }
    }
  }

  // 4. Unwritten tail when a predictor returns null is marked rawPresent === 0 and plays exact silence!
  let pushed = 0;
  const q = new ForecastQueue(
    {
      push(block) {
        pushed += block.length;
        if (pushed < PAST || pushed > RATE) return null;
        return new Float32Array(BLOCK).fill(0.05);
      },
    },
    10,
    { seconds: 2.1 },
  );
  for (let i = 0; i < sig.length; i++) q.push(sig[i]);
  const rev = q.review();
  for (let i = RATE + 320; i < rev.fullPredicted.length; i++) {
    assert.equal(rev.rawPresent[i], 0, `tail sample ${i} must have rawPresent 0`);
    assert.equal(Math.abs(rev.fullPredicted[i]), 0, `tail sample ${i} must play silence`);
  }
});

test('phone: capture supports 30-second cap via processorOptions.seconds while keeping default 8 s unchanged', () => {
  const quiet31 = new Float32Array(RATE * 31);
  const res30 = runCapture(quiet31, { delay: 10, seconds: 30 }).review;
  assert.equal(res30.fullActual.length, RATE * 30);
  assert.equal(res30.reachedCap, true);
  assert.equal(res30.maxSeconds, 30);

  const quiet9 = new Float32Array(RATE * 9);
  const resDef = runCapture(quiet9, { delay: 10 }).review;
  assert.equal(resDef.fullActual.length, RATE * 8);
  assert.equal(resDef.reachedCap, true);
  assert.equal(resDef.maxSeconds, 8);
});

test('c/shared: DualTrackPlayer switches channel gains on one source without drifting position or changing volume, and friendlyMicError speaks plainly', () => {
  const actual = makeVoice(RATE);
  const predicted = makeVoice(RATE, { amp: 0.1 });
  let now = 10.0;
  const gainParams = [];
  const fakeCtx = {
    get currentTime() { return now; },
    state: 'running',
    destination: {},
    createBuffer(ch, len, rate) {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return {
        duration: len / rate,
        copyToChannel(src, i) { data[i].set(src); },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        disconnect() {},
        start(when, offset) { this.startedOffset = offset; },
        stop() {},
      };
    },
    createChannelSplitter() { return { connect() {} }; },
    createGain() {
      const g = {
        gain: {
          value: 1,
          ramps: [],
          cancelScheduledValues() {},
          setValueAtTime(v) { this.value = v; },
          linearRampToValueAtTime(v, t) { this.value = v; this.ramps.push([v, t]); },
        },
        connect() {},
      };
      gainParams.push(g.gain);
      return g;
    },
    close() { return Promise.resolve(); },
  };
  const prevCtx = globalThis.AudioContext;
  const sessionTypes = [];
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      audioSession: {
        _t: 'auto',
        get type() { return this._t; },
        set type(v) { this._t = v; sessionTypes.push(v); },
      },
    },
  });
  globalThis.AudioContext = function () { return fakeCtx; };
  try {
    const p = new DualTrackPlayer(actual, predicted, RATE);
    p.play(0.2);
    assert.equal(sessionTypes.at(-1), 'playback');
    now = 10.35; // 0.35 s elapsed -> position = 0.55 s
    const before = p.currentTime();
    assert.ok(Math.abs(before - 0.55) < 1e-9);
    assert.equal(gainParams[0].value, 1);
    assert.equal(gainParams[1].value, 1);
    assert.equal(gainParams[2].value, 0);
    p.select('predicted', 0.01);
    assert.equal(p.currentTime(), before, 'gain-switched A/B must keep exact same moment');
    assert.equal(gainParams[1].value, 0);
    assert.equal(gainParams[2].value, 1);
    assert.equal(gainParams[0].value, 1, 'master volume unchanged across switch');
    p.setVolume(0.75);
    assert.equal(gainParams[0].value, 0.75, 'volume change acts on both tracks equally');
    p.pause();
    assert.equal(sessionTypes.at(-1), 'auto', 'pause must reset audioSession.type to auto');
    assert.ok(Math.abs(p.currentTime() - 0.55) < 1e-9);
    p.dispose();
    assert.equal(sessionTypes.at(-1), 'auto', 'dispose must reset audioSession.type to auto');
  } finally {
    globalThis.AudioContext = prevCtx;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }

  const wav = encodeWavMono(actual, RATE);
  assert.equal(wav.length, 44 + actual.length * 2);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.match(formatSummarySentence(100, true), /100 ms.*100 ms or more/);
  assert.match(friendlyMicError({ name: 'NotAllowedError', message: 'Permission denied' }), /microphone was not allowed/i);
  assert.match(friendlyMicError({ name: 'NotFoundError', message: 'Requested device not found' }), /No microphone was found/i);
});

// --- Missing/damaged/invalid forecast & clean empty end-state tests ---

function makeFakeCanvas() {
  const ops = [];
  let drawn = false;
  return {
    width: 0,
    height: 0,
    clientWidth: 600,
    clientHeight: 84,
    get ops() { return ops; },
    get hasPicture() { return drawn; },
    getBoundingClientRect() { return { left: 0, width: 600, height: 84 }; },
    getContext() {
      return {
        clearRect() { drawn = false; ops.push('clearRect'); },
        fillRect() { drawn = true; ops.push('fillRect'); },
        drawImage() { drawn = true; ops.push('drawImage'); },
        save() {}, restore() {}, beginPath() {}, rect() {}, clip() {},
        moveTo() {}, lineTo() {}, stroke() {}, fillText() {},
        measureText(s) { return { width: s.length * 7 }; },
      };
    },
  };
}

function makeFakeAudio() {
  let src = '';
  return {
    paused: true,
    volume: 1,
    readyState: 0,
    currentTime: 0,
    get src() { return src; },
    set src(v) { src = v; },
    hasAttribute(name) { return name === 'src' ? src !== '' : false; },
    removeAttribute(name) { if (name === 'src') src = ''; },
    pause() { this.paused = true; },
    load() {},
  };
}

function makeCompareHarness({ fetchOk = true, micError = null, workletBehavior = null } = {}) {
  // Matches lab.html starting DOM state: record, saveSaid, savePredicted start disabled; play and scrub do not.
  const els = {
    record: { disabled: true, textContent: 'Record', classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); } } },
    lead: {
      value: '10',
      disabled: false,
      options: [],
      add(opt) { this.options.push(opt); if (opt.selected) this.value = String(opt.value); },
    },
    summary: { textContent: '' },
    status: { textContent: '' },
    timerEl: { hidden: true, textContent: '' },
    review: { hidden: true, dataset: {} },
    playBtn: { disabled: false, textContent: 'Play' },
    scrub: { disabled: false, value: '0' },
    saveSaidBtn: { disabled: true },
    savePredBtn: { disabled: true },
    saidCanvas: makeFakeCanvas(),
    predCanvas: makeFakeCanvas(),
    radios: [{ value: 'actual', checked: true }, { value: 'predicted', checked: false }],
    audioActual: makeFakeAudio(),
    audioPredicted: makeFakeAudio(),
    audioGated: makeFakeAudio(),
    scoreEl: { textContent: '' },
    stopsEl: { textContent: '' },
    latencyEl: { textContent: '' },
  };

  let lastNode = null;
  let behavior = workletBehavior;
  let curMicError = micError;
  let blobSeq = 0;

  const saved = {
    document: globalThis.document,
    window: globalThis.window,
    Option: globalThis.Option,
    fetch: globalThis.fetch,
    AudioContext: globalThis.AudioContext,
    AudioWorkletNode: globalThis.AudioWorkletNode,
    URL_create: URL.createObjectURL,
    URL_revoke: URL.revokeObjectURL,
    navDesc: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
  };

  globalThis.Option = function (text, value, defSel, sel) { return { text, value, selected: !!(defSel || sel) }; };
  globalThis.document = {
    hidden: false,
    createElement(tag) { return tag === 'canvas' ? makeFakeCanvas() : { click() {}, remove() {} }; },
    addEventListener() {},
    body: { appendChild() {} },
  };
  globalThis.window = { addEventListener() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  URL.createObjectURL = () => `blob:test-${++blobSeq}`;
  URL.revokeObjectURL = () => {};
  globalThis.fetch = async () => {
    if (!fetchOk) throw new Error('network failed');
    return { ok: true, json: async () => weights };
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        async getUserMedia() {
          if (curMicError) throw curMicError;
          return {
            getTracks() { return [{ stop() {} }]; },
            getAudioTracks() { return [{ onended: null, stop() {} }]; },
          };
        },
      },
    },
  });
  globalThis.AudioContext = function () {
    return {
      sampleRate: RATE,
      state: 'running',
      currentTime: 0,
      destination: {},
      audioWorklet: { async addModule() {} },
      async resume() {},
      async close() {},
      createMediaStreamSource() { return { connect() { return { connect() { return { connect() {} }; } }; } }; },
      createGain() { return { gain: { value: 1, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {}, disconnect() {} }; },
      createBuffer(ch, len, r) { return { duration: len / r, copyToChannel() {} }; },
      createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {} }; },
      createChannelSplitter() { return { connect() {} }; },
    };
  };
  globalThis.AudioWorkletNode = function (_ctx, _name, opts) {
    const node = {
      opts,
      port: {
        onmessage: null,
        postMessage(msg) {
          if (msg === 'stop' && behavior) behavior(node);
        },
      },
      connect(dest) { return dest; },
      disconnect() {},
    };
    lastNode = node;
    return node;
  };

  const ctrl = mountCompare(els);
  return {
    els,
    ctrl,
    setBehavior(fn) { behavior = fn; },
    setMicError(err) { curMicError = err; },
    getLastNode() { return lastNode; },
    async runOneTake(fn) {
      behavior = fn;
      lastNode = null;
      els.record.onclick();
      for (let i = 0; i < 40 && (!ctrl.isRecording() || !lastNode || els.record.disabled); i++) {
        await new Promise((r) => setTimeout(r, 0));
      }
      if (ctrl.isRecording() && lastNode) els.record.onclick();
      await new Promise((r) => setTimeout(r, 0));
    },
    restore() {
      ctrl.leaveMode();
      globalThis.document = saved.document;
      globalThis.window = saved.window;
      globalThis.Option = saved.Option;
      globalThis.fetch = saved.fetch;
      globalThis.AudioContext = saved.AudioContext;
      globalThis.AudioWorkletNode = saved.AudioWorkletNode;
      URL.createObjectURL = saved.URL_create;
      URL.revokeObjectURL = saved.URL_revoke;
      globalThis.requestAnimationFrame = saved.raf;
      globalThis.cancelAnimationFrame = saved.caf;
      if (saved.navDesc) Object.defineProperty(globalThis, 'navigator', saved.navDesc);
      else delete globalThis.navigator;
    },
  };
}

function assertCleanEmptyState(els, ctrl, label) {
  assert.equal(els.review.hidden, true, `${label}: review must remain hidden`);
  assert.equal(els.scoreEl.textContent, '', `${label}: scoreEl must be empty`);
  assert.equal(els.stopsEl.textContent, '', `${label}: stopsEl must be empty`);
  assert.equal(els.playBtn.disabled, true, `${label}: playBtn must be disabled`);
  assert.equal(els.scrub.disabled, true, `${label}: scrub must be disabled`);
  assert.equal(els.scrub.value, '0', `${label}: scrub value must reset to 0`);
  assert.equal(els.saveSaidBtn.disabled, true, `${label}: saveSaidBtn must be disabled`);
  assert.equal(els.savePredBtn.disabled, true, `${label}: savePredBtn must be disabled`);
  assert.equal(els.audioActual.src, '', `${label}: audioActual.src must be empty`);
  assert.equal(els.audioPredicted.src, '', `${label}: audioPredicted.src must be empty`);
  assert.equal(els.audioGated.src, '', `${label}: audioGated.src must be empty`);
  assert.equal(els.saidCanvas.hasPicture, false, `${label}: saidCanvas must have no picture`);
  assert.equal(els.predCanvas.hasPicture, false, `${label}: predCanvas must have no picture`);
  assert.equal(ctrl.getTake(), null, `${label}: getTake() must be null`);
  assert.equal(ctrl.getPlayer(), null, `${label}: getPlayer() must be null`);
  assert.doesNotMatch(els.summary.textContent, /^This recording predicted/, `${label}: summary must not claim this recording predicted`);
}

async function seedGoodTake(h) {
  const validReview = runCapture(makeVoice(RATE * 1.5), { delay: 10 }).review;
  await h.runOneTake((node) => node.port.onmessage({ data: validReview }));
  assert.equal(h.els.review.hidden, false, 'seed good take: review should be visible');
  assert.equal(h.els.playBtn.disabled, false, 'seed good take: playBtn should be enabled');
  assert.equal(h.els.scrub.disabled, false, 'seed good take: scrub should be enabled');
  assert.ok(h.els.scoreEl.textContent.length > 0, 'seed good take: score should be shown');
  assert.ok(h.els.stopsEl.textContent.length > 0, 'seed good take: stops should be shown');
  assert.equal(h.els.saidCanvas.hasPicture, true, 'seed good take: saidCanvas should be drawn');
  assert.equal(h.els.predCanvas.hasPicture, true, 'seed good take: predCanvas should be drawn');
}

function runQueue(audio, predictor, delay = 10, seconds = Math.max(8, Math.ceil(audio.length / RATE))) {
  const q = new ForecastQueue(predictor, delay, { seconds });
  for (let i = 0; i < audio.length; i++) {
    if (!q.push(audio[i])) break;
  }
  return q.review();
}

test('computeCompareScore: refuses missing args, null 4th arg, wrong lengths, missing/low coverage and non-finite inputs while scoring real silent forecast', () => {
  const tone = makeVoice(RATE);
  const zeros = new Float32Array(RATE);
  const nonePresent = new Uint8Array(RATE);
  const fullPresent = new Uint8Array(RATE).fill(1);
  const lowPresent = new Uint8Array(RATE);
  lowPresent.fill(1, 0, Math.floor(RATE * 0.4));

  const rMissing = computeCompareScore(tone, zeros, nonePresent, zeros);
  assert.equal(rMissing.ok, false);
  assert.equal(rMissing.reason, 'no_forecast');
  assert.equal('error' in rMissing, false);
  assert.equal('delta' in rMissing, false);

  const rOmitted = computeCompareScore(tone, zeros);
  assert.equal(rOmitted.ok, false);
  assert.equal('delta' in rOmitted, false);

  // Reproduction 3: null as 4th argument with 1-sample rawPresent must be refused.
  const rNullFull = computeCompareScore(tone, zeros, new Uint8Array([1]), null);
  assert.equal(rNullFull.ok, false);
  assert.equal('error' in rNullFull, false);
  assert.equal('delta' in rNullFull, false);

  // Missing 4th argument, mismatched scored/full lengths, and full shorter than scored must be refused.
  assert.equal(computeCompareScore(tone, zeros, fullPresent).ok, false);
  assert.equal(computeCompareScore(tone, zeros.subarray(0, RATE / 2), fullPresent, zeros).ok, false);
  assert.equal(computeCompareScore(tone, zeros, fullPresent, zeros.subarray(0, RATE / 2)).ok, false);
  assert.equal(computeCompareScore(tone, zeros, new Uint8Array(RATE / 2).fill(1), zeros.subarray(0, RATE / 2)).ok, false);

  const rLow = computeCompareScore(tone, zeros, lowPresent, zeros);
  assert.equal(rLow.ok, false);
  assert.equal(rLow.reason, 'insufficient_coverage');
  assert.equal('error' in rLow, false);
  assert.equal('delta' in rLow, false);

  const withNaN = zeros.slice();
  withNaN[10] = Number.NaN;
  const rNaN = computeCompareScore(tone, withNaN, fullPresent, withNaN);
  assert.equal(rNaN.ok, false);
  assert.equal(rNaN.reason, 'non_finite');
  assert.equal('error' in rNaN, false);
  assert.equal('delta' in rNaN, false);

  const rFullNaN = computeCompareScore(tone, zeros, fullPresent, withNaN);
  assert.equal(rFullNaN.ok, false);
  assert.equal(rFullNaN.reason, 'non_finite');

  // Real forecast of exact silence with full rawPresent === 1 coverage still gets normal score (delta === 0).
  const rRealSilent = computeCompareScore(tone, zeros, fullPresent, zeros);
  assert.equal(rRealSilent.ok, true);
  assert.ok(rRealSilent.energy > 1);
  assert.equal(rRealSilent.error, rRealSilent.energy);
  assert.equal(rRealSilent.delta, 0);
});

test('missing forecast from real 5 s ForecastQueue whose predictor never answers: says no forecast was made and leaves clean empty state', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const rev = runQueue(makeVoice(RATE * 5), { push() { return null; } }, 10, 6);
    assert.equal(rev.actual.length, 0, 'real ForecastQueue with unanswered predictor sends empty actual');
    assert.equal(rev.fullActual.length, RATE * 5);
    await h.runOneTake((node) => node.port.onmessage({ data: rev }));
    assert.equal(h.els.status.textContent, 'No forecast was made for this take. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'real 5 s unanswered ForecastQueue');
  } finally {
    h.restore();
  }
});

test('mid-take dropout in a 5 s real ForecastQueue (<50% coverage not explained by start-up): says most had no forecast and try again', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const inner = new SampleForecast(weights, 10);
    let pushed = 0;
    const rev = runQueue(
      makeVoice(RATE * 5),
      {
        push(block) {
          pushed += block.length;
          return pushed <= RATE ? inner.push(block) : null;
        },
      },
      10,
      6,
    );
    assert.ok(rev.actual.length > RATE * 4, 'scored tail after first should exceed 4 s');
    await h.runOneTake((node) => node.port.onmessage({ data: rev }));
    assert.equal(h.els.status.textContent, 'Most of this take had no forecast. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, '5 s mid-take dropout');
  } finally {
    h.restore();
  }
});

test('short accepted take (0.815 s total, 0.25 s scored) at 500 ms lead from capture.mjs (<50% rawPresent explained by start-up): says try a longer take', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    h.els.lead.value = '500';
    const short500 = runCapture(makeVoice(Math.round(0.815 * RATE)), { delay: 500 }).review;
    assert.equal(short500.actual.length, RATE / 4);
    await h.runOneTake((node) => node.port.onmessage({ data: short500 }));
    assert.equal(h.els.status.textContent, 'Most of this take had no forecast. Try a longer take.');
    assertCleanEmptyState(h.els, h.ctrl, '500 ms short take (<50% rawPresent)');
  } finally {
    h.restore();
  }
});

test('non-finite (NaN) raw forecast: reports damaged forecast instead of NaN% above silence', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const tone = makeVoice(RATE);
    const bad = new Float32Array(RATE);
    bad[100] = Number.NaN;
    await h.runOneTake((node) => node.port.onmessage({
      data: {
        actual: tone,
        predicted: bad,
        gated: new Float32Array(RATE),
        fullActual: tone,
        fullPredicted: bad,
        fullGated: new Float32Array(RATE),
        rawPresent: new Uint8Array(RATE).fill(1),
        stops: 0,
      },
    }));
    assert.equal(h.els.status.textContent, 'The forecast for this take was damaged, so it cannot be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'NaN raw forecast');
  } finally {
    h.restore();
  }
});

test('non-finite (NaN/Infinity) muted track: reports damaged forecast and leaves clean empty state', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const rev = runCapture(makeVoice(RATE * 1.5), { delay: 10 }).review;
    const badGated = rev.fullGated.slice();
    badGated[10] = Number.NaN;
    await h.runOneTake((node) => node.port.onmessage({
      data: { ...rev, fullGated: badGated },
    }));
    assert.equal(h.els.status.textContent, 'The forecast for this take was damaged, so it cannot be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'NaN muted track');

    const infGated = rev.gated.slice();
    infGated[5] = Number.POSITIVE_INFINITY;
    await h.runOneTake((node) => node.port.onmessage({
      data: { ...rev, gated: infGated },
    }));
    assert.equal(h.els.status.textContent, 'The forecast for this take was damaged, so it cannot be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'Infinity scored muted track');
  } finally {
    h.restore();
  }
});

test('wrong track lengths in showTake (reproduction 4): refuses cleanly before writing score, stops or playable audio', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const tone = makeVoice(RATE);
    const zeros = new Float32Array(RATE);
    await h.runOneTake((node) => node.port.onmessage({
      data: {
        actual: tone,
        predicted: zeros,
        gated: zeros,
        fullActual: tone.subarray(0, RATE - 100),
        fullPredicted: zeros,
        fullGated: zeros,
        rawPresent: new Uint8Array(RATE).fill(1),
        stops: 2,
      },
    }));
    assert.equal(h.els.status.textContent, 'This take could not be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'wrong track lengths');
  } finally {
    h.restore();
  }
});

test('missing muted track in showTake: refuses cleanly without throwing or leaving partial score or audio', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const tone = makeVoice(RATE);
    const zeros = new Float32Array(RATE);
    await h.runOneTake((node) => node.port.onmessage({
      data: {
        actual: tone,
        predicted: zeros,
        fullActual: tone,
        fullPredicted: zeros,
        rawPresent: new Uint8Array(RATE).fill(1),
        stops: 0,
      },
    }));
    assert.equal(h.els.status.textContent, 'This take could not be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'missing muted track');
  } finally {
    h.restore();
  }
});

test('non-finite fullActual or unexpected failure while building review: ends in clear() and could-not-compare message', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const rev = runCapture(makeVoice(RATE * 1.5), { delay: 10 }).review;
    const badMic = rev.fullActual.slice();
    badMic[10] = Number.NaN; // inside start-up [0, first), outside scored actual
    await h.runOneTake((node) => node.port.onmessage({
      data: { ...rev, fullActual: badMic },
    }));
    assert.equal(h.els.status.textContent, 'This take could not be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'non-finite fullActual');

    await seedGoodTake(h);
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = () => { throw new Error('blob failed'); };
    try {
      await h.runOneTake((node) => node.port.onmessage({ data: rev }));
    } finally {
      URL.createObjectURL = origCreate;
    }
    assert.equal(h.els.status.textContent, 'This take could not be compared. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'unexpected review-build failure');
  } finally {
    h.restore();
  }
});

test('too short take (< 0.25 s scored with normal start, or unanswered shorter than first + 0.25 s): says try a longer take and empties old review', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const tiny = runCapture(makeVoice(Math.round(0.2 * RATE)), { delay: 10 }).review;
    await h.runOneTake((node) => node.port.onmessage({ data: tiny }));
    assert.equal(h.els.status.textContent, 'Try a longer take.');
    assertCleanEmptyState(h.els, h.ctrl, 'too short 0.2 s at 10 ms');

    await seedGoodTake(h);
    const shortUnanswered = runQueue(makeVoice(Math.round(0.2 * RATE)), { push() { return null; } }, 10, 2);
    await h.runOneTake((node) => node.port.onmessage({ data: shortUnanswered }));
    assert.equal(h.els.status.textContent, 'Try a longer take.');
    assertCleanEmptyState(h.els, h.ctrl, 'unanswered < first + 0.25 s');

    await seedGoodTake(h);
    h.els.lead.value = '500';
    const shortNormal500 = runCapture(makeVoice(Math.round(0.7 * RATE)), { delay: 500 }).review;
    assert.ok(shortNormal500.actual.length > 0 && shortNormal500.actual.length < RATE / 4);
    await h.runOneTake((node) => node.port.onmessage({ data: shortNormal500 }));
    assert.equal(h.els.status.textContent, 'Try a longer take.');
    assertCleanEmptyState(h.els, h.ctrl, 'too short 0.7 s at 500 ms');
  } finally {
    h.restore();
  }
});

test('silent microphone take after a valid take: empties old score, stops, picture, play, scrub and save', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    const silent = runCapture(new Float32Array(RATE), { delay: 10 }).review;
    await h.runOneTake((node) => node.port.onmessage({ data: silent }));
    assert.equal(h.els.status.textContent, 'No clear microphone signal. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'silent mic');
  } finally {
    h.restore();
  }
});

test('microphone refused after a valid take: empties old score, stops, picture, play, scrub and save', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    h.setMicError({ name: 'NotAllowedError', message: 'Permission denied' });
    h.els.record.onclick();
    await new Promise((r) => setTimeout(r, 10));
    assert.match(h.els.status.textContent, /microphone was not allowed/i);
    assertCleanEmptyState(h.els, h.ctrl, 'mic refused');
  } finally {
    h.restore();
  }
});

test('model not loaded (starting like lab.html): disables play and scrub alongside record and save with clean empty state', async () => {
  const h = makeCompareHarness({ fetchOk: false });
  try {
    const ok = await h.ctrl.ready;
    assert.equal(ok, false);
    assert.equal(h.els.record.disabled, true);
    assert.equal(h.els.status.textContent, 'Unable to load the waveform model.');
    assertCleanEmptyState(h.els, h.ctrl, 'model not loaded');
  } finally {
    h.restore();
  }
});

test('gap in recording (worklet discontinuity) after a valid take: empties old score, stops, picture, play, scrub and save', async () => {
  const h = makeCompareHarness();
  try {
    await h.ctrl.ready;
    await seedGoodTake(h);
    await h.runOneTake((node) => node.port.onmessage({
      data: { error: 'Input discontinuity — recording could not keep up and was discarded.' },
    }));
    assert.equal(h.els.status.textContent, 'The recording had a gap, so it was discarded. Try again.');
    assertCleanEmptyState(h.els, h.ctrl, 'recording gap');
  } finally {
    h.restore();
  }
});
