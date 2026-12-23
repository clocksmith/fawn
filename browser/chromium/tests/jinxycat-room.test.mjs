import test from 'node:test';
import assert from 'node:assert/strict';
import { createEcho, createSegmenter, pauses, RATE } from '../jinxycat/room.mjs';

const tone = (ms, rms) => Int16Array.from({ length: (RATE * ms) / 1000 }, (_, i) => Math.sin(i / 3) * rms * Math.SQRT2);
test('speech is cut out of silence', () => {
  const pcm = new Int16Array(RATE * 3);
  for (let i = RATE; i < RATE * 2; i += 1) pcm[i] = Math.sin(i / 8) * 9000;
  const found = [];
  const ears = createSegmenter({ onSpeech: (part, when) => found.push(when) });
  ears.push(pcm);
  assert.equal(found.length, 1);
  assert.ok(Math.abs(found[0].beganMs - 1000) < 120);
});

test('her own words coming back are ignored, but an answer spoken over her is not', async () => {
  let t = 0;
  const echo = createEcho(() => t);
  echo.said('Paddington 2?');
  assert.ok(echo.is('Paddington 2.'));
  assert.ok(!echo.is('Yes, Paddington 2.'));
  assert.ok(!echo.is(''));
  echo.ended();
  t = 2000;
  assert.ok(!echo.is('Paddington 2.'));
});

test('talking is noticed as it starts, not only when it ends', () => {
  const seen = [];
  const ears = createSegmenter({ onStart: () => seen.push('start'), onSpeech: () => seen.push('end') });
  ears.push(new Int16Array(RATE));
  ears.push(Int16Array.from({ length: RATE }, (_, i) => Math.sin(i / 8) * 9000));
  assert.deepEqual(seen, ['start']);
  ears.push(new Int16Array(RATE));
  assert.deepEqual(seen, ['start', 'end']);
});

test('her own leaking voice does not cut her off, but a person does', () => {
  for (const [over, ms, rms, starts] of [[true, 1000, 580, 0], [true, 120, 3000, 0], [true, 600, 3000, 1], [false, 600, 580, 1]]) {
    let n = 0;
    const ears = createSegmenter({ onSpeech: () => {}, onStart: () => (n += 1), isTalking: () => over });
    ears.push(tone(1000, 20));
    ears.push(tone(ms, rms));
    assert.equal(n, starts, `talking ${over}, ${ms} ms at ${rms}`);
  }
});

test('a fan that starts up is learned, and a voice over it is still heard', () => {
  const found = [];
  const ears = createSegmenter({ onSpeech: (pcm) => found.push(pcm.length / RATE) });
  ears.push(tone(1000, 20));
  ears.push(tone(40_000, 280));
  assert.equal(found.length, 1);
  ears.push(tone(900, 3000));
  ears.push(tone(1500, 280));
  assert.equal(found.length, 2);
  assert.ok(found[1] < 3);
});

test('a pause inside a line shows where somebody else may have taken over', () => {
  const join = (...parts) => Int16Array.from(parts.flatMap((part) => [...part]));
  const [cut, ...more] = pauses(join(tone(1200, 4000), tone(300, 20), tone(1200, 4000)));
  assert.equal(more.length, 0);
  assert.ok(Math.abs(cut / RATE - 1.35) < 0.05);
  assert.deepEqual(pauses(join(tone(1200, 4000), tone(90, 20), tone(1200, 4000))), []); // between words
  assert.deepEqual(pauses(join(tone(300, 4000), tone(300, 20), tone(1200, 4000))), []); // too little to know a voice by
});

test('a short pause is told once, with what was said so far, and the line can be ended there', () => {
  const [told, found] = [[], []];
  const ears = createSegmenter({ onSpeech: (pcm) => found.push(pcm.length), onPause: (pcm) => told.push(pcm.length) });
  for (const [ms, rms] of [[600, 20], [900, 4000], [330, 20]]) ears.push(tone(ms, rms));
  assert.equal(told.length, 1);
  assert.equal(found.length, 0);
  assert.ok(ears.quietMs >= 240);
  ears.flush();
  assert.equal(found.length, 1);
  ears.push(tone(900, 4000)); // the next person is heard from the start
  ears.push(tone(700, 20));
  assert.equal(found.length, 2);
});
