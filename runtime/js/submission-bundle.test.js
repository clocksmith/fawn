// Which submissions go together, with a stand-in for the queue and a clock that the test moves.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { SubmissionBundle, itemsOf } from './submission-bundle.js';

const MOST = 4;
const { now: realNow } = performance;
let clock = 0;

/** A test in which time passes only when it says so. Bun would give hooks to the other files' tests as well. */
const timed = (name, body) => test(name, async () => {
  clock = 1000;
  performance.now = () => clock;
  try {
    await body();
  } finally {
    performance.now = realNow;
  }
});

/** Work completes when the test sets `completed`. `sent` lists how many submissions each recording had. */
class FakeQueue {
  constructor(most = MOST) {
    Object.assign(this, { submitted: 0, completed: 0, stream: [], sent: [], refusals: [], failure: null });
    this.bundle = new SubmissionBundle(this, most);
  }

  isIdle(serial) { return serial <= this.completed; }
  submit(items = 1) {
    this.stream.push(items);
    this.bundle.add(items);
  }

  flush() {
    if (this.stream.length === 0) return;
    const { length } = this.stream.splice(0);
    if (this.failure !== null) throw this.failure;
    this.sent.push(length);
    this.bundle.taken(++this.submitted);
  }

  refuse(error) { this.refusals.push(error); }

  /** One recording has run, so the time per item is known to be small. */
  static warm(most) {
    const queue = new FakeQueue(most);
    queue.submit();
    clock += 0.01;
    queue.completed = 1;
    queue.bundle.learn();
    queue.sent.length = 0;
    return queue;
  }
}

const turnEnd = () => new Promise((resolve) => { queueMicrotask(resolve); });

timed('an idle queue gets work at once, and a busy one gets the rest of the turn together', async () => {
  const queue = FakeQueue.warm();
  queue.submit();
  assert.deepEqual(queue.sent, [1]);
  for (let i = 0; i < 3; i++) queue.submit();
  assert.deepEqual(queue.sent, [1]);
  await turnEnd();
  assert.deepEqual(queue.sent, [1, 3]);
});

timed('a recording ends when it is full, counted in dispatches and draws', () => {
  const queue = FakeQueue.warm();
  for (let i = 0; i < 1 + MOST * 2; i++) queue.submit();
  assert.deepEqual(queue.sent, [1, MOST, MOST]);
  queue.submit(MOST);
  assert.deepEqual(queue.sent, [1, MOST, MOST, 1]);
  assert.equal(itemsOf([{ items: 3 }, { items: 0 }, {}]), 4);
});

timed('a recording ends when the queue runs dry or when it has waited', () => {
  const queue = FakeQueue.warm();
  queue.submit();
  queue.submit();
  queue.completed = queue.submitted;
  queue.submit();
  assert.deepEqual(queue.sent, [1, 2]);
  queue.submit();
  clock += 0.2;
  queue.submit();
  assert.deepEqual(queue.sent, [1, 2, 2]);
});

timed('long work goes one by one, and short work goes together again after it', () => {
  const queue = FakeQueue.warm();
  queue.submit();
  clock += 100; // milliseconds for one item: two of them are more than one recording may take
  queue.completed = queue.submitted;
  for (let i = 0; i < 4; i++) queue.submit();
  assert.deepEqual(queue.sent, [1, 1, 1, 1, 1]);
  for (let i = 0; i < 8; i++) {
    clock += 0.01;
    queue.completed = queue.submitted;
    queue.submit();
  }
  queue.sent.length = 0;
  for (let i = 0; i < MOST; i++) queue.submit();
  assert.deepEqual(queue.sent, [MOST]);
});

timed('before any work has finished only a few items go together', () => {
  const queue = new FakeQueue(64);
  for (let i = 0; i < 20; i++) queue.submit();
  assert.deepEqual(queue.sent, [1, 8, 8]);
});

timed('a program that computes after its submissions has them held once and not again', async () => {
  for (const waits of [false, true]) {
    const queue = FakeQueue.warm();
    const turn = async () => {
      queue.sent.length = 0;
      queue.submit();
      queue.submit();
      queue.completed = 2;
      clock += 20;
      if (waits) queue.flush(); // as mapAsync() does, before the turn ends
      queue.completed = queue.submitted;
      await turnEnd();
      return [...queue.sent];
    };
    assert.deepEqual(await turn(), [1, 1]);
    const { submitted } = queue;
    queue.submit();
    queue.submit();
    assert.equal(queue.submitted, submitted + 2, 'the second one waited again');
    for (let i = 0; i < 100; i++) await turn();
    queue.completed = 0;
    queue.submit();
    queue.submit();
    assert.equal(queue.stream.length, 0, 'it forgot after many turns');
  }
});

timed('an open recording does not hold much freed memory', () => {
  const queue = FakeQueue.warm();
  queue.submit();
  queue.submit();
  queue.bundle.free(1 << 20);
  assert.deepEqual(queue.sent, [1]);
  queue.bundle.free(15 << 20);
  assert.deepEqual(queue.sent, [1, 1]);
  queue.bundle.free(1 << 30); // nothing is open
  assert.deepEqual(queue.sent, [1, 1]);
});

timed('work refused at the end of the turn is reported, and a bug is not hidden', async () => {
  const queue = FakeQueue.warm(), error = new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, 'full');
  queue.submit();
  queue.submit();
  queue.failure = error;
  await turnEnd();
  assert.deepEqual(queue.refusals, [error]);
  queue.submit();
  queue.failure = new TypeError('a bug');
  queue.stream.push(1);
  queue.bundle.items = 1;
  assert.throws(() => queue.bundle.handOver(), /a bug/);
});
