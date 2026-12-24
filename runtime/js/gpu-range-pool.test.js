import test from 'node:test';
import assert from 'node:assert/strict';
import { RangePool } from './gpu-range-pool.js';

const BIG = 1 << 20, OTHER = 2 << 20;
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
