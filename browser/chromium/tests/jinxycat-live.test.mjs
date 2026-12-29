// Offline 48 kHz Node regression suite for Jinxycat live engine (worklet.js + live.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiveCompanion } from '../jinxycat/live.mjs';

const RATE = 48000;
const QUANTUM = 128;
const LIMIT_30MS = 1440; // 30.0 ms at 48 kHz
const RING = 8192;

// Minimal headless AudioWorklet host shim (zero browser/microphone/playback).
const processors = {};
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  port = {
    postMessage: (msg) => {
      if (msg?.error) throw new Error(msg.error);
    },
  };
};
globalThis.registerProcessor = (name, cls) => {
  processors[name] = cls;
};
await import('../jinxycat/worklet.js');
const FawnVoice = processors['fawn-voice'];

function makeSignal(freqHz, length, amp = 0.22, seed = 17) {
  let rng = seed >>> 0;
  return Float32Array.from({ length }, (_, i) => {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
    const ph = 2 * Math.PI * ((i * freqHz) / RATE + 0.13);
    return freqHz
      ? amp * (Math.sin(ph) + 0.26 * Math.sin(3 * ph))
      : (rng / 2147483648 - 1) * amp;
  });
}

function runWorklet(x, { predict = false, leadS = 0.08, offAt = -1, gapStart = -1, gapQuanta = 0, jumpAt = -1, jumpDelta = 0, dirtyBuffers = false } = {}) {
  const proc = new FawnVoice();
  proc.port.onmessage({ data: { on: true, predict, leadS } });
  const call = new Float32Array(x.length);
  const mon = new Float32Array(x.length);
  let frame = 0;
  for (let i = 0; i < x.length; i += QUANTUM) {
    if (jumpAt >= 0 && i === jumpAt) frame += jumpDelta;
    globalThis.currentFrame = frame;
    if (offAt >= 0 && i === offAt) proc.port.onmessage({ data: { on: false } });
    const inGap = gapStart >= 0 && i >= gapStart && i < gapStart + gapQuanta * QUANTUM;
    const outCall = call.subarray(i, i + QUANTUM);
    const outMon = mon.subarray(i, i + QUANTUM);
    if (dirtyBuffers) {
      outCall.fill(0.42);
      outMon.fill(-0.37);
    }
    const ok = proc.process(
      [inGap ? [] : [x.subarray(i, i + QUANTUM)]],
      [[outCall], [outMon]],
    );
    assert.equal(ok, true);
    frame += QUANTUM;
  }
  delete globalThis.currentFrame;
  const companionOnly = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const inGap = gapStart >= 0 && i >= gapStart && i < gapStart + gapQuanta * QUANTUM;
    companionOnly[i] = inGap ? call[i] : call[i] - x[i];
  }
  return { call: companionOnly, rawCall: call, mon };
}

function rmsRange(arr, start, end) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

function tailSamples(y, at, eps = 0) {
  assert.ok(y.every(Number.isFinite), 'non-finite output detected');
  assert.ok(y.subarray(at - 960, at).some((v) => Math.abs(v) > 0.001), 'companion inactive before stop');
  const last = y.findLastIndex((v) => Math.abs(v) > eps);
  return Math.max(0, last + 1 - at);
}

test('stop latency is <= 30.0 ms across zero, +/-0.001, +/-0.006, +/-0.01 floors, off, and phase sweeps (Follow & Predict)', () => {
  const stopBase = 15360;
  const noisePool = makeSignal(0, 12000, 1.0, 91);
  // Span full lcm(128, 240) = 1920 sample quantum/hop phase cycle
  const offsets = [0, 1, 63, 127, 128, 207, 239, 240, 241, 383, 511, 720, 959, 1200, 1439, 1919];
  const freqs = [70, 105, 145, 220, 380, 0];

  for (const mode of ['zero', 'low', 'high', 'off']) {
    const modeOffsets = mode === 'off' ? [0, 128, 256, 512] : offsets;
    for (const f of freqs) {
      for (const delta of modeOffsets) {
        const at = stopBase + delta;
        const len = QUANTUM * Math.ceil((at + 9600) / QUANTUM);
        const x = makeSignal(f, len, 0.22, 17);
        if (mode !== 'off') x.fill(0, at);
        if (mode === 'low' || mode === 'high') {
          const amp = mode === 'low' ? 0.001 : 0.006;
          for (let i = at; i < x.length; i++) x[i] = noisePool[i - at] * amp;
        }
        for (const predict of [false, true]) {
          const { call, mon } = runWorklet(x, {
            predict,
            leadS: 0.08,
            offAt: mode === 'off' ? at : -1,
          });
          const callTail = tailSamples(call, at, 0);
          const monTail = tailSamples(mon, at, 0);
          assert.ok(
            callTail <= LIMIT_30MS,
            `call tail ${callTail} > ${LIMIT_30MS} (${mode}, f=${f}, delta=${delta}, predict=${predict})`,
          );
          assert.ok(
            monTail <= LIMIT_30MS,
            `mon tail ${monTail} > ${LIMIT_30MS} (${mode}, f=${f}, delta=${delta}, predict=${predict})`,
          );
        }
      }
    }
  }

  // Abrupt quiet voiced speech (0.03, 0.05; no pre-roll) cutting to +/-0.006 and +/-0.01 broadband floors
  for (const hz of [65, 80, 105, 145, 220, 380]) {
    for (const gain of [0.03, 0.05]) {
      for (const floor of [0.006, 0.01]) {
        for (const delta of [0, 127, 239, 240, 1919]) {
          const at = stopBase + delta;
          const len = QUANTUM * Math.ceil((at + 7680) / QUANTUM);
          const x = makeSignal(hz, len, gain, 17);
          for (let i = at; i < len; i++) x[i] = noisePool[i - at] * floor;
          for (const predict of [false, true]) {
            const { call, mon } = runWorklet(x, { predict, leadS: 0.08 });
            assert.ok(
              tailSamples(call, at, 0) <= LIMIT_30MS,
              `quiet abrupt stop call >30ms (hz=${hz}, gain=${gain}, floor=${floor}, delta=${delta}, p=${predict})`,
            );
            assert.ok(
              tailSamples(mon, at, 0) <= LIMIT_30MS,
              `quiet abrupt stop mon >30ms (hz=${hz}, gain=${gain}, floor=${floor}, delta=${delta}, p=${predict})`,
            );
          }
        }
      }
    }
  }
});

test('missing quanta, empty channel buffers, and currentFrame jumps reset cleanly with 0 ms tail and zero dirty buffers', () => {
  const stopAt = 15360;
  const len = stopAt + 6400;
  for (const predict of [false, true]) {
    const xSilence = makeSignal(145, len, 0.22);
    xSilence.fill(0, stopAt);
    const gapRes = runWorklet(xSilence, {
      predict,
      leadS: 0.08,
      gapStart: stopAt,
      gapQuanta: 16,
      dirtyBuffers: true,
    });
    assert.equal(tailSamples(gapRes.call, stopAt, 0), 0);
    assert.equal(tailSamples(gapRes.mon, stopAt, 0), 0);

    for (const jumpDelta of [512, -256]) {
      const jumpRes = runWorklet(xSilence, {
        predict,
        leadS: 0.08,
        jumpAt: stopAt,
        jumpDelta,
      });
      assert.equal(tailSamples(jumpRes.call, stopAt, 0), 0);
      assert.equal(tailSamples(jumpRes.mon, stopAt, 0), 0);
    }

    const xResume = makeSignal(180, stopAt + 19200, 0.22);
    const resResumed = runWorklet(xResume, {
      predict,
      leadS: 0.08,
      gapStart: stopAt,
      gapQuanta: 8,
      dirtyBuffers: true,
    });
    assert.ok(resResumed.rawCall.subarray(stopAt, stopAt + 8 * QUANTUM).every((v) => v === 0));
    assert.ok(resResumed.mon.subarray(stopAt, stopAt + 8 * QUANTUM).every((v) => v === 0));
    assert.ok(resResumed.call.subarray(stopAt + 4800, stopAt + 14400).some((v) => Math.abs(v) > 0.02));
    assert.ok(resResumed.mon.subarray(stopAt + 4800, stopAt + 14400).some((v) => Math.abs(v) > 0.02));
  }

  const proc = new FawnVoice();
  proc.port.onmessage({ data: { on: true, predict: true, leadS: 0.08 } });
  const outBuf = new Float32Array(QUANTUM).fill(0.5);
  const monBuf = new Float32Array(QUANTUM).fill(-0.5);
  globalThis.currentFrame = 0;
  assert.equal(proc.process([], [[outBuf], [monBuf]]), true);
  assert.ok(outBuf.every((v) => v === 0) && monBuf.every((v) => v === 0));
  outBuf.fill(0.5);
  monBuf.fill(-0.5);
  assert.equal(proc.process([[new Float32Array(0)]], [[outBuf], [monBuf]]), true);
  assert.ok(outBuf.every((v) => v === 0) && monBuf.every((v) => v === 0));
  delete globalThis.currentFrame;
});

test('ring buffer enforces exact [oldest, now] logical bounds in align() and sumBank() directly and across 6+ wraparounds', () => {
  // 1) Explicit logical boundary tests on a fully populated ring where old/future logical indices alias real data
  for (const now of [0, 8191, 8192, 17453, 65536]) {
    const c = new LiveCompanion(RATE);
    c.now = now;
    const buf = c.ring;
    const oldest = Math.max(0, now - RING + 1);
    const reads = [];
    buf.fill(0.25);
    c.ring = new Proxy(buf, {
      get(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) reads.push(Number(prop));
        return target[prop];
      },
    });
    const checkSum = (index, expectedLogical, expectedOut) => {
      reads.length = 0;
      const out = c.sumBank([{ out: now, in: index, half: 32, tract: 1, gain: 1, live: true }]);
      assert.deepEqual(reads, expectedLogical.map((n) => n & (RING - 1)));
      assert.equal(out, expectedOut);
    };
    for (const k of [oldest - 1, oldest - 0.5, now + 1, now + RING, oldest - RING]) {
      checkSum(k, [], 0);
    }
    checkSum(now, [now], 0.25);
    if (now > 0) {
      checkSum(now - 0.5, [now - 1, now], 0.25);
      checkSum(oldest + 0.5, [oldest, oldest + 1], 0.25);
    }
    for (const from of [oldest - 256, now + 256]) {
      reads.length = 0;
      const pick = c.align(now, 120, from);
      assert.equal(reads.length, 0);
      assert.ok(pick >= oldest && pick <= now);
    }
  }

  // 2) Streaming multi-wraparound check from cold start now=0 through 6+ full RING wraps with poisoned invalid reads
  const totalSamples = RING * 6 + 4096;
  for (const leadS of [0, 0.02, 0.08]) {
    for (const f of [72, 145, 280, 390]) {
      const comp = new LiveCompanion(RATE);
      comp.setLead(leadS);
      const rawRing = comp.ring;
      const writtenLogical = new Int32Array(RING).fill(-1);
      let badReads = 0;
      let totalReads = 0;

      comp.ring = new Proxy(rawRing, {
        get(target, prop) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            const slot = Number(prop);
            const logical = writtenLogical[slot];
            const oldest = Math.max(0, comp.now - RING + 1);
            totalReads++;
            if (logical < oldest || logical > comp.now) {
              badReads++;
              return Number.NaN;
            }
          }
          return target[prop];
        },
        set(target, prop, value) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            writtenLogical[Number(prop)] = comp.now;
          }
          target[prop] = value;
          return true;
        },
      });

      for (let i = 0; i < totalSamples; i++) {
        const t = i / RATE;
        const s = 0.2 * Math.sin(2 * Math.PI * (t * f + t * t * 1.5));
        const out = comp.sample(s);
        assert.ok(Number.isFinite(out) && Number.isFinite(comp.monitorOut));
      }
      assert.ok(totalReads > 100000, `expected >100k ring reads, saw ${totalReads}`);
      assert.equal(badReads, 0, `saw ${badReads} out-of-bounds ring reads (leadS=${leadS}, f=${f})`);
    }
  }
});

test('speech preservation: activates on quiet low-pitch voices in +/-0.006 room with -18 dB dip, VCV, and stays silent on stationary noise', () => {
  // 1) Stationary +/-0.001, +/-0.003, +/-0.006, +/-0.01 broadband room noise -> ZERO false opens
  for (const floor of [0.001, 0.003, 0.006, 0.01]) {
    for (const seed of [17, 42, 137, 2026]) {
      const room = makeSignal(0, RATE, floor, seed);
      const { call, mon } = runWorklet(room, { predict: true, leadS: 0.08 });
      assert.ok(call.every((v) => v === 0), `false open on +/-${floor} noise (call, seed=${seed})`);
      assert.ok(mon.every((v) => v === 0), `false open on +/-${floor} noise (mon, seed=${seed})`);
    }
  }

  // 2) Stationary +/-0.006 room pre-roll + quiet low-pitch voiced speech (65-145 Hz, 0.03-0.05) + 15 ms -18 dB dip -> activates, recovers, stops <= 30 ms
  const a = 15360, b = a + 19200, dip = a + 8640, resume = dip + 720;
  const totalLen = QUANTUM * Math.ceil((b + 7200) / QUANTUM);
  for (const hz of [65, 80, 105, 145]) {
    for (const gain of [0.03, 0.04, 0.05]) {
      const x = makeSignal(0, totalLen, 0.006, 137);
      const vowel = makeSignal(hz, b - a, gain, 137);
      for (let j = 0; j < vowel.length; j++) {
        const i = a + j;
        x[i] += vowel[j] * (i >= dip && i < resume ? 10 ** (-18 / 20) : 1);
      }
      for (const predict of [false, true]) {
        const { call, mon } = runWorklet(x, { predict, leadS: 0.08 });
        for (const [name, y] of [['call', call], ['mon', mon]]) {
          assert.equal(rmsRange(y, 0, a), 0, `pre-roll trigger (${hz}Hz, ${gain}, ${name})`);
          assert.ok(rmsRange(y, a + 2880, dip) > 0.001, `early inactive (${hz}Hz, ${gain}, ${name})`);
          assert.ok(rmsRange(y, resume, resume + 1440) > 0.001, `failed dip recovery (${hz}Hz, ${gain}, ${name})`);
          assert.ok(rmsRange(y, resume + 2880, b) > 0.001, `late inactive (${hz}Hz, ${gain}, ${name})`);
          assert.ok(tailSamples(y, b, 0) <= LIMIT_30MS, `late stop (${hz}Hz, ${gain}, ${name})`);
        }
      }
    }
  }

  // 2b) Quiet 80 Hz (0.03) over continuous +/-0.010 room pre-roll -> no pre-trigger, activates cleanly, stops <= 30 ms
  {
    const x = makeSignal(0, totalLen, 0.01, 812733);
    const vowel = makeSignal(80, b - a, 0.03, 812733);
    for (let j = 0; j < vowel.length; j++) x[a + j] += vowel[j];
    for (const predict of [false, true]) {
      const { call, mon } = runWorklet(x, { predict, leadS: 0.08 });
      for (const [name, y] of [['call', call], ['mon', mon]]) {
        assert.equal(rmsRange(y, 0, a), 0, `pre-roll trigger (80Hz/0.03 in +/-0.01, ${name})`);
        assert.ok(rmsRange(y, a + 2880, b) > 0.005, `inactive (80Hz/0.03 in +/-0.01, ${name})`);
        assert.ok(tailSamples(y, b, 0) <= LIMIT_30MS, `late stop (80Hz/0.03 in +/-0.01, ${name})`);
      }
    }
  }

  // 3) Pitch glide + Vowel-Consonant-Vowel (0.22 vowel -> 0.045 fricative -> 0.22 vowel) stays active
  const vcv = new Float32Array(RATE);
  let rng = 55;
  for (let i = 0; i < RATE; i++) {
    rng = (Math.imul(1664525, rng) + 1013904223) >>> 0;
    const t = i / RATE;
    if (i >= 16000 && i < 20800) {
      vcv[i] = (rng / 2147483648 - 1) * 0.045;
    } else {
      const f = 130 + 60 * t;
      vcv[i] = 0.22 * (Math.sin(2 * Math.PI * f * t) + 0.25 * Math.sin(6 * Math.PI * f * t));
    }
  }
  const vcvRes = runWorklet(vcv, { predict: true, leadS: 0.08 });
  assert.ok(vcvRes.mon.subarray(16000, 20800).some((v) => Math.abs(v) > 0.005), 'chopped VCV consonant');
  assert.ok(vcvRes.mon.subarray(24000, 44000).some((v) => Math.abs(v) > 0.05), 'lost second vowel after VCV');
});

test('strict causality canary: perturbing x[pos] = 1e4 produces exact 0.0 diff for all samples < pos', () => {
  const x = makeSignal(145, 24000, 0.22, 31);
  for (const predict of [false, true]) {
    const base = runWorklet(x, { predict, leadS: 0.08 });
    for (const pos of [15359, 15360, 15361, 15487, 15488]) {
      const mut = x.slice();
      mut[pos] = 1e4;
      const other = runWorklet(mut, { predict, leadS: 0.08 });
      let maxBefore = 0;
      let maxAfter = 0;
      for (let i = 0; i < x.length; i++) {
        const d = Math.max(Math.abs(base.call[i] - other.call[i]), Math.abs(base.mon[i] - other.mon[i]));
        if (i < pos) maxBefore = Math.max(maxBefore, d);
        else maxAfter = Math.max(maxAfter, d);
      }
      assert.equal(maxBefore, 0, `future leakage at pos=${pos}, predict=${predict}: ${maxBefore}`);
      assert.ok(maxAfter > 0 && Number.isFinite(maxAfter), `no causal response after pos=${pos}`);
    }
  }
});
