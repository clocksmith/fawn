// Waiting for a native queue, with a stand-in for the addon that completes work when the test says so.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVER_ERROR } from './driver-contract.js';
import { NativeQueue } from './native-queue.js';
import { WordStream } from './native-stream.js';

class FakeQueue extends NativeQueue {
  constructor() {
    const host = { polls: 0, armed: [], done: () => 0, wake: null };
    const native = { queue: () => 1, on_wake: (wake) => { host.wake = wake; }, failed: () => 0, hold() {}, release() {}, error: () => '',
      arm: (serial) => { host.armed.push(serial); return 0; }, close: () => { host.done = () => { throw new TypeError('the transport is closed'); }; },
      completed: () => { host.polls++; return host.done(); } };
    const losses = [];
    super(native, 1, new WordStream(), { name: 'Fake', onLost: (message, cause) => { losses.push({ message, cause }); } });
    Object.assign(this, { host, losses });
  }

  submit() { return this.host.refuses ? 1 : 0; }
  record() { this.stream.record(1); return this.serial; }
}

test('an urgent wait watches short work and does not sleep, but still settles later', async () => {
  const queue = new FakeQueue(), { host } = queue, { now } = performance, order = [];
  host.done = () => (host.polls >= 5 ? 1 : 0);
  performance.now = () => 0; // a busy machine could use up the time to watch before the fifth poll
  const done = queue.wait(queue.record(), true).then(() => order.push('settled'));
  performance.now = now;
  order.push('returned');
  await done;
  assert.deepEqual([order, host.armed], [['returned', 'settled'], []]);
});

test('an urgent wait gives up and sleeps when the work is long, and one behind it does not watch', async () => {
  const queue = new FakeQueue(), { host } = queue, started = performance.now();
  const first = queue.wait(queue.record(), true), watched = performance.now() - started, { polls } = host;
  assert.ok(watched >= 0.2 && host.armed.length === 1, `${watched} ms`);
  const second = queue.wait(queue.record(), true);
  assert.ok(host.polls - polls <= 3, 'the second wait polled in a loop');
  host.done = () => 2;
  host.wake();
  await Promise.all([first, second]);
});

test('an ordinary wait sleeps at once', async () => {
  const queue = new FakeQueue(), { host } = queue, wait = queue.wait(queue.record());
  assert.ok(host.polls <= 2 && host.armed.length === 1);
  host.done = () => 1;
  host.wake();
  await wait;
});

test('a signal that arrives after close() is ignored', async () => {
  const queue = new FakeQueue(), { host } = queue, wait = queue.wait(queue.record());
  host.done = () => 1; // the signal is on its way, but close() sees the end of the work first
  await Promise.all([queue.close(), wait]);
  assert.throws(() => queue.native.completed(), /transport is closed/);
  host.wake();
});

test('close() is immediate when nothing runs, and answers every wait when the last work cannot be submitted', async () => {
  const idle = new FakeQueue();
  idle.close();
  assert.throws(() => idle.native.completed(), /transport is closed/);

  const queue = new FakeQueue(), { host } = queue, running = queue.wait(queue.record());
  queue.record();
  host.refuses = true;
  const closed = queue.close();
  host.done = () => 1;
  host.wake();
  await running;
  await assert.rejects(closed, { code: DRIVER_ERROR.INTERNAL });
  assert.ok(queue.isClosed);
});

test('close() of a lost queue rejects every wait', async () => {
  const queue = new FakeQueue(), wait = queue.wait(queue.record());
  queue.lose('gone');
  await Promise.all([assert.rejects(wait, { code: DRIVER_ERROR.DEVICE_LOST }), queue.close()]);
});

test('a wait for work that cannot be submitted rejects, and does not throw at the call', async () => {
  const queue = new FakeQueue(), serial = queue.record();
  queue.host.refuses = true;
  const wait = queue.wait(serial);
  await assert.rejects(wait, { code: DRIVER_ERROR.INTERNAL });
});

test('a refused submission loses the device once, and close() still waits for accepted work', async () => {
  const queue = new FakeQueue(), { host, losses } = queue, running = queue.wait(queue.record());
  queue.record();
  host.refuses = true;
  assert.throws(() => queue.flush(), { code: DRIVER_ERROR.INTERNAL });
  assert.equal(losses.length, 1);
  assert.match(losses[0].message, /^a submission could not run: Fake: /);
  assert.equal(losses[0].cause.code, DRIVER_ERROR.INTERNAL);
  host.refuses = false;
  const later = queue.record();
  assert.throws(() => queue.flush(), { code: DRIVER_ERROR.DEVICE_LOST });
  await assert.rejects(queue.wait(later), { code: DRIVER_ERROR.DEVICE_LOST });
  assert.deepEqual([queue.submitted, losses.length], [1, 1]);
  const closed = queue.close();
  await new Promise(setImmediate);
  assert.ok(!queue.isClosed);
  host.done = () => 1;
  host.wake();
  await Promise.all([running, closed]);
  assert.ok(queue.isClosed);
});
