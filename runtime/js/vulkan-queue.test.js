// Vulkan completion with a fake timeline semaphore. Every counter read takes 25 microseconds on the test clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DRIVER_ERROR } from './driver-contract.js';
import { VulkanDriver } from './vulkan-driver.js';

const READ_MS = 0.025;
const MAX_CLOCK_CHECKS = 100; // A lost device stops advancing the fake clock. Fail a spin instead of hanging.

function withSubmission(name, run) {
  test(name, async () => {
    const host = { reads: 0, counter: () => 0, armed: [], waits: [], holds: [], losses: [] };
    const native = {
      reserve: () => 0, create: () => 0, close() {},
      on_wake(wake) { host.wake = wake; },
      completed() { return host.counter(++host.reads); },
      wait(serial, limit) { host.waits.push([serial, limit]); },
      arm(serial) { host.armed.push(serial); return 0; },
      hold(value) { host.holds.push(value); },
    };
    const adapter = { queueFamily: 0, types: [], heaps: [], features: new Set() };
    const driver = new VulkanDriver(native, adapter, { onLost: reason => host.losses.push(reason) });
    const { now } = performance;
    try {
      let checks = 0;
      performance.now = () => {
        assert.ok(++checks <= MAX_CLOCK_CHECKS, 'the queue kept checking the clock after progress stopped');
        return host.reads * READ_MS;
      };
      driver.queue.hasSubmitted();
      await run(driver, host);
    } finally {
      performance.now = now;
      host.counter = () => driver.queue.submitted;
      await driver.close();
    }
  });
}

withSubmission('a short map completes during the counter check without sleeping', async (driver, host) => {
  host.counter = reads => reads === 1 ? 0 : 1;
  const mapped = driver.mapBuffer({ use: 1 });
  assert.deepEqual([host.reads, host.waits, host.armed, host.holds], [2, [], [], []]);
  await mapped;
});

withSubmission('at 50 microseconds the waiter thread takes over and wakes promises in order', async (driver, host) => {
  const order = [];
  const first = driver.onSubmittedWorkDone().then(() => order.push(1));
  assert.equal(host.reads, 3); // two reads before the deadline, then settle() checks once before arming
  assert.deepEqual(host.armed, [1]);
  driver.queue.hasSubmitted();
  const second = driver.mapBuffer({ use: 2 }).then(() => order.push(2));
  await Promise.resolve();
  assert.deepEqual(order, []);
  host.counter = () => 1;
  host.wake();
  await first;
  assert.deepEqual(order, [1]);
  assert.equal(host.armed.at(-1), 2);
  host.counter = () => 2;
  host.wake();
  await second;
  assert.deepEqual(order, [1, 2]);
  assert.deepEqual(host.holds, [1, 0]);
  assert.deepEqual(host.waits, []);
});

withSubmission('device loss during the counter check rejects without arming the worker', async (driver, host) => {
  host.counter = () => -1;
  await assert.rejects(driver.onSubmittedWorkDone(), { code: DRIVER_ERROR.DEVICE_LOST });
  assert.equal(host.losses.length, 1);
  assert.deepEqual([host.reads, host.waits, host.armed, host.holds], [1, [], [], []]);
});

withSubmission('an explicit finish still passes its timeout to the blocking wait', (driver, host) => {
  driver.queue.finish(123);
  assert.deepEqual(host.waits, [[1, 123]]);
});
