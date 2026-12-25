// Jobs on native worker threads, such as compiling a shader. The transport wakes this thread whenever one ends.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';

/** Keeps the process alive while anything waits. Balance every add(1) with an add(-1). */
class ProcessHold {
  constructor(native) {
    this.native = native;
    this.count = 0;
  }

  add(change) {
    const wasHeld = this.count > 0;
    this.count += change;
    if (wasHeld !== this.count > 0) this.native.hold(this.count > 0 ? 1 : 0);
  }
}

class NativeJobs {
  constructor(native, queue) {
    this.native = native;
    this.queue = queue;
    this.open = new Map(); // what a job makes -> { job, waiters }, until its result is taken
    this.waiting = 0; // jobs that somebody waits for
    queue.jobs = this;
  }

  /**
   * Resolves when the result for `key` can be taken without waiting. `start` begins the job unless one is open, and
   * returns its number. It returns 0 where no thread can run it: the caller then has to do the work itself.
   */
  wait(key, start) {
    let entry = this.open.get(key);
    if (!entry) {
      const job = start();
      if (!job) return Promise.resolve();
      entry = { job, waiters: [] };
      this.open.set(key, entry);
    } else if (this.native.job_ended(entry.job)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      if (entry.waiters.push({ resolve, reject }) === 1) this.count(1);
    });
  }

  /** The number of the open job for `key`, or 0. The caller takes its result, which may mean waiting for it. */
  take(key) {
    const entry = this.open.get(key);
    if (!entry) return 0;
    this.open.delete(key);
    this.answer(entry, 'resolve');
    return entry.job;
  }

  settle() {
    if (!this.waiting) return;
    for (const entry of this.open.values()) {
      if (entry.waiters.length && this.native.job_ended(entry.job)) this.answer(entry, 'resolve');
    }
  }

  close() {
    const error = new DriverError(DRIVER_ERROR.DEVICE_LOST, 'the device was closed');
    for (const entry of this.open.values()) this.answer(entry, 'reject', error);
    this.open.clear();
  }

  answer({ waiters }, how, value) {
    if (!waiters.length) return;
    for (const waiter of waiters.splice(0)) waiter[how](value);
    this.count(-1);
  }

  count(change) {
    this.waiting += change;
    this.queue.hold.add(change);
  }
}

export { NativeJobs, ProcessHold };
