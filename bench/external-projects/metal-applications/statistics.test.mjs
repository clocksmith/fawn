import assert from 'node:assert/strict';
import test from 'node:test';
import { armOrder, judge, largestDifference, pairedRatio, quantile } from './statistics.mjs';

test('quantile takes the sample at its rank', () => {
  const samples = Array.from({ length: 100 }, (_, i) => 100 - i);
  assert.equal(quantile(samples, 0.5), 51);
  assert.equal(quantile(samples, 0.95), 96);
  assert.equal(quantile([7], 0.95), 7);
});

test('armOrder balances places and neighbours over four blocks', () => {
  const orders = [0, 1, 2, 3].map(armOrder);
  for (const place of [0, 1, 2, 3]) assert.deepEqual(orders.map(order => order[place]).sort(), [0, 1, 2, 3]);
  const neighbours = orders.flatMap(order => order.slice(1).map((arm, i) => `${order[i]}${arm}`));
  assert.equal(new Set(neighbours).size, 12);
  assert.deepEqual(armOrder(4), armOrder(0));
});

test('pairedRatio removes drift that both arms share', () => {
  const drift = [1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9];
  const { ratio, low, high } = pairedRatio(drift.map(x => 3 * x), drift.map(x => 2 * x));
  for (const value of [ratio, low, high]) assert.ok(Math.abs(value - 1.5) < 1e-9);
  const noisy = pairedRatio(drift, drift.map(() => 1));
  assert.ok(noisy.low < noisy.ratio && noisy.ratio < noisy.high);
  assert.throws(() => pairedRatio([1, 2], [1, 2]), /no 95% point/);
});

test('largestDifference is relative and refuses what it cannot compare', () => {
  assert.equal(largestDifference([1, 2], [1, 2]), 0);
  assert.equal(largestDifference([0, 0], [0, 0]), 0);
  assert.equal(largestDifference([1, 11], [1, 10]), 0.1);
  assert.equal(largestDifference([1], [1, 2]), Infinity);
  assert.equal(largestDifference([NaN, 1], [1, 1]), Infinity);
  assert.equal(largestDifference([1, NaN, 1], [1, 1, 1]), Infinity);
});

test('judge follows the frozen rule', () => {
  const rule = { noiseLow: 0.95, noiseHigh: 1.05, speedupLow: 1.15, tailHigh: 1.05, memoryHigh: 1.05 };
  const at = (low, high) => ({ ratio: (low + high) / 2, low, high });
  const win = { noise: at(0.99, 1.01), speedup: at(1.2, 1.3), tail: at(0.8, 0.9), memory: at(0.9, 1), correct: true };
  assert.equal(judge(win, rule), 'win');
  assert.equal(judge({ ...win, correct: false }, rule), 'wrong output');
  assert.match(judge({ ...win, noise: at(0.9, 1.01) }, rule), /withheld/);
  assert.equal(judge({ ...win, speedup: at(1.1, 1.3) }, rule), 'faster, bar not met: speedup');
  assert.equal(judge({ ...win, tail: at(0.9, 1.1), memory: at(1, 1.2) }, rule), 'faster, bar not met: p95, memory');
  assert.equal(judge({ ...win, speedup: at(0.97, 1.02) }, rule), 'level');
  assert.equal(judge({ ...win, speedup: at(0.9, 0.98) }, rule), 'slower');
});
