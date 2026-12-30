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

test('an upload burst can repeat after readback, then gives up unused chunks as the queue advances', async () => {
  const queue = new FakeQueue(), { host } = queue, released = [];
  let allocated = 0, completed = 0;
  queue.uploadBuffer = () => ++allocated;
  queue.native.release = handle => released.push(handle);
  host.done = () => completed;
  const chunk = 1 << 20;
  const submit = count => {
    for (let i = 0; i < count; i++) queue.reserve(chunk);
    queue.record();
    queue.flush();
  };
  const finish = serial => { completed = serial; host.wake(); };

  submit(4);
  finish(1);
  submit(0); // readback
  finish(2);
  submit(4);
  assert.equal(allocated, 4);
  submit(2); // the previous burst is still in flight
  assert.equal(allocated, 6);
  finish(3);
  finish(4);
  assert.deepEqual(released, []);
  submit(0);
  finish(5);
  assert.deepEqual(released.sort(), [1, 2, 3, 4]);
  submit(2);
  assert.equal(allocated, 6);
  finish(6);
  await queue.close();
  assert.equal(released.length, 4);
});

test('large uploads are freed as the GPU finishes them, although the program never waits', async () => {
  const queue = new FakeQueue(), { host } = queue, released = [], bytes = { length: 65 << 20 }; // more than is kept
  let allocated = 0, completed = 0;
  queue.uploadBuffer = () => ++allocated;
  queue.native.write = () => 0;
  queue.native.release = handle => released.push(handle);
  host.done = () => completed;
  const upload = () => {
    queue.stage(bytes);
    queue.record();
    queue.flush();
  };
  upload();
  upload();
  assert.deepEqual(released, [], 'the GPU still reads both');
  completed = 1;
  queue.record();
  queue.flush();
  assert.deepEqual(released, [1], 'only what is finished');
  upload();
  completed = 4;
  queue.record();
  queue.flush();
  assert.deepEqual(released, [1, 2, 3]);
  queue.keep(9);
  queue.record();
  queue.flush();
  completed = 6;
  queue.record();
  queue.flush();
  assert.deepEqual(released, [1, 2, 3], 'other objects wait until the program does');
  completed = queue.submitted;
  await queue.close();
  assert.deepEqual(released, [1, 2, 3, 9]);
});

test('staging buffers of large writes are used again, a limited amount for a limited time', async () => {
  const queue = new FakeQueue(), { host } = queue, released = [], written = [], MIB = 1 << 20;
  let allocated = 0, completed = 0;
  queue.uploadBuffer = () => ++allocated;
  queue.native.write = handle => { written.push(handle); return 0; };
  queue.native.release = handle => released.push(handle);
  host.done = () => completed;
  const upload = (...sizes) => {
    written.length = 0;
    for (const size of sizes) queue.stage({ length: size * MIB });
    queue.record();
    queue.flush();
    return [...written];
  };
  assert.deepEqual(upload(4, 4), [1, 2]);
  assert.deepEqual(upload(4), [3], 'the GPU still reads the first two');
  completed = 1;
  assert.deepEqual(upload(4, 1, 1), [1, 2, 4], 'each only once in a submission, also for less');
  completed = 3;
  assert.deepEqual(upload(8), [5], 'one that is too small is not used');
  completed = 4;
  assert.deepEqual(released, []);
  upload(60);
  completed = 5;
  upload();
  assert.deepEqual(released, [3, 1, 2, 4, 5], 'the last 64 MiB stay');
  completed = 6;
  assert.deepEqual(upload(60), [6]);
  for (let i = 0; i < 64; i++) {
    completed = queue.submitted;
    upload();
  }
  assert.equal(released.length, 5);
  completed = queue.submitted;
  upload();
  assert.deepEqual(released.slice(5), [6], 'unused for 64 submissions');
  completed = queue.submitted;
  await queue.close();
});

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
