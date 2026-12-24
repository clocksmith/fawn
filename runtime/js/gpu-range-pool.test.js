import test from 'node:test';
import assert from 'node:assert/strict';
import { RangePool } from './gpu-range-pool.js';

const BIG = 1 << 20, OTHER = 2 << 20, HUGE = 16 << 20;
const IDLE_MS = 1000, LATE_MS = 100; // how long a spare is kept, and how late a timer may be
const canReuse = typeof ArrayBuffer.prototype.transfer === 'function'; // without it nothing is kept

/** A range that the app has written, and then unmapped. */
function used(pool, size) {
  const range = pool.take(size, true);
  new Uint8Array(range).fill(7);
  pool.retire(range);
  return range;
}

test('a range comes back detached for the app, and zeroed only when the caller asks', () => {
  const pool = new RangePool();
  assert.equal(used(pool, BIG).byteLength, 0, 'the app cannot reach it any more');
  assert.ok(new Uint8Array(pool.take(BIG, true)).every((byte) => byte === 0));
  if (!canReuse) return;
  used(pool, BIG);
  assert.equal(new Uint8Array(pool.take(BIG, false))[0], 7, 'the same memory');
  assert.equal(new Uint8Array(pool.take(BIG, false))[0], 0, 'it was given out once');
});

test('a spare that nobody needs is let go while others are used', { skip: !canReuse }, () => {
  const pool = new RangePool();
  used(pool, OTHER);
  for (let i = 0; i < 40; i++) used(pool, BIG);
  assert.equal(new Uint8Array(pool.take(OTHER, false))[0], 0, 'new memory');
  assert.equal(new Uint8Array(pool.take(BIG, false))[0], 7, 'the one in use is kept');
});

test('a spare that nobody needs for a while is let go', { skip: !canReuse }, async () => {
  const pool = new RangePool();
  used(pool, BIG);
  await new Promise((resolve) => { setTimeout(resolve, IDLE_MS / 2); });
  used(pool, OTHER);
  await new Promise((resolve) => { setTimeout(resolve, IDLE_MS / 2 + LATE_MS); });
  assert.equal(new Uint8Array(pool.take(BIG, false))[0], 0, 'new memory');
  assert.equal(new Uint8Array(pool.take(OTHER, false))[0], 7, 'the later one is still there');
});

test('very large ranges come from the driver when it has any to give, and go back to it', () => {
  const given = [], released = [];
  const pool = new RangePool({
    createRange(size) { given.push(size); return size === HUGE ? new Uint8Array(size).fill(9).buffer : null; },
    releaseRange(range) { released.push(range.byteLength); return range.byteLength === HUGE; },
  });
  assert.equal(pool.take(BIG, true).byteLength, BIG);
  const range = pool.take(HUGE, true), other = pool.take(2 * HUGE, true);
  assert.equal(new Uint8Array(range)[0], 9, 'the memory of the driver');
  assert.equal(new Uint8Array(other)[0], 0, 'memory of the host');
  assert.deepEqual(given, [HUGE, 2 * HUGE]);
  pool.retire(range);
  pool.retire(other);
  assert.deepEqual(released, [HUGE, 2 * HUGE]);
  assert.equal(other.byteLength, 0, 'detached here, because the driver did not know it');
});
