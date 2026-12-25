// The order of a queue's work, and how it ends: completion, waiting, refusal, loss and closing.
//
// All work is numbered. `submitted` is the last number handed to the GPU, and work being recorded has the next one.
// An object whose last use is at or below `completed` is idle.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ProcessHold } from './native-jobs.js';
import { SubmissionBundle } from './submission-bundle.js';

const STAGED_LIMIT = 32 << 20; // submit early rather than hold more staging memory than this

/**
 * A subclass adds `send()`, which hands the stream to the driver under `serial` and returns null or a DriverError,
 * `poll()`, which updates `completed`, and `collect()`, which frees what completed work used.
 */
class SubmissionQueue {
  constructor(native, stream, { name, bundleItems, onLost }) {
    this.native = native;
    this.stream = stream;
    this.name = name;
    this.onLost = onLost;
    this.submitted = 0;
    this.completed = 0;
    this.lost = null;
    this.refused = null; // why nothing is submitted any more
    this.waiters = []; // { serial, resolve, reject }, lowest number first
    this.stagedBytes = 0; // recorded but not yet submitted
    this.counters = { submissions: 0, directWrites: 0, stagedWrites: 0, uploadChunks: 0 };
    this.bundle = new SubmissionBundle(this, bundleItems);
    this.isClosed = false;
    this.jobs = null; // a driver with worker threads sets this, see NativeJobs
    this.hold = new ProcessHold(native);
    // A signal can still be in the event loop when the transport closes.
    native.on_wake(() => {
      if (this.isClosed) return;
      this.jobs?.settle();
      this.settle();
    });
  }

  /** The number of the work being recorded now. */
  get serial() { return this.submitted + 1; }

  isIdle(serial) {
    if (serial <= this.completed) return true;
    if (serial > this.submitted) return false;
    this.poll();
    return serial <= this.completed;
  }

  // === Submission ===

  /** Queue writes call this after recording, so that a long run of them cannot pile up. */
  limitStaging() {
    if (this.stagedBytes > STAGED_LIMIT) this.flush();
  }

  /** Hand everything recorded so far to the GPU. */
  flush() {
    const { stream } = this;
    if (!stream.length) return;
    if (this.refused) throw this.refused;
    const error = this.send();
    stream.length = 0;
    this.stagedBytes = 0;
    if (error) this.fail(error);
    this.hasSubmitted();
  }

  hasSubmitted() {
    this.submitted++;
    this.counters.submissions++;
    this.bundle.taken(this.submitted);
    this.recycle();
  }

  /** Work was submitted: a subclass can use memory of finished work again. */
  recycle() {}

  /** The driver did not take a submission. */
  fail(error) {
    this.bundle.clear();
    if (error.code === DRIVER_ERROR.DEVICE_LOST) this.lose('the device was lost');
    else this.refuse(error);
    throw error;
  }

  /**
   * The driver could not record or submit the application's commands. They are gone, so later results would be wrong:
   * nothing more is submitted and the device is lost. Accepted work still ends. A mistake of the application is only
   * an error.
   */
  refuse(error) {
    if (error.code !== DRIVER_ERROR.OUT_OF_MEMORY && error.code !== DRIVER_ERROR.INTERNAL) return;
    this.bundle.handOver(); // what came before still runs
    if (this.lost || this.refused) return;
    const reason = error.message.startsWith(this.name) ? error.message : `${this.name}: ${error.message}`;
    this.refused = new DriverError(DRIVER_ERROR.DEVICE_LOST, `a submission could not run: ${reason}`);
    this.onLost(this.refused.message, error);
  }

  // === Completion ===

  /**
   * Resolves when work `serial` has completed. Rejects when the device is lost or the work cannot be submitted. The
   * program does nothing else until an urgent wait ends, see `watch`.
   */
  wait(serial, isUrgent = false) {
    try {
      if (serial > this.submitted) this.flush();
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.refused) return Promise.reject(this.refused);
    // A failed submission leaves its number on the objects it touched, but no such work exists.
    return this.reach(Math.min(serial, this.submitted), isUrgent);
  }

  /** Resolves when submitted work `serial` has completed. */
  reach(serial, isUrgent = false) {
    if (!this.waiters.length) this.watch(serial, isUrgent); // callers that already wait would only be held up
    this.settle();
    if (this.lost) return Promise.reject(this.lost);
    if (serial <= this.completed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ serial, resolve, reject });
      // Equal numbers keep their order, because sort is stable.
      this.waiters.sort((a, b) => a.serial - b.serial);
      if (this.waiters.length === 1) this.hold.add(1);
      this.arm();
    });
  }

  /** Before a sleep: a subclass can watch for the end of short work, because waking up costs more than a small copy. */
  watch() {}

  /** Ask for a signal at the end of the first work that somebody waits for. It may have ended by now. */
  arm() {
    if (this.native.arm(this.waiters[0].serial)) this.settle();
  }

  /** Take in what the GPU has finished: failures, waiting promises and retired objects. */
  settle() {
    this.poll();
    this.bundle.learn();
    this.checkFailure();
    const { waiters } = this;
    let count = 0;
    while (count < waiters.length && (this.lost || waiters[count].serial <= this.completed)) {
      const { resolve, reject } = waiters[count++];
      if (this.lost) reject(this.lost);
      else resolve();
    }
    if (count) {
      waiters.splice(0, count);
      if (!waiters.length) this.hold.add(-1);
    }
    this.collect();
    if (waiters.length) this.arm();
  }

  /** Where `poll` does not notice that the device is lost, a subclass asks for it here. */
  checkFailure() {}

  lose(message) {
    if (this.lost) return;
    this.lost = new DriverError(DRIVER_ERROR.DEVICE_LOST, `${this.name}: ${message}`);
    this.onLost(this.lost.message);
  }

  // === End ===

  /** Close the native side when the GPU is done: at once if it already is, so that destroy() leaves nothing open. */
  async close() {
    let failure = null;
    try {
      if (!this.refused) this.flush();
    } catch (error) {
      failure = error; // earlier work still runs
    }
    try {
      if (!this.lost && !this.isIdle(this.submitted)) await this.reach(this.submitted);
      this.settle(); // answer every wait and free what is left
    } catch (error) {
      failure ??= error;
    } finally {
      this.isClosed = true;
      this.closeNative();
    }
    if (failure !== null && !this.lost) throw failure;
  }

  closeNative() {
    this.jobs?.close();
    this.native.close();
  }
}

export { SubmissionQueue };
