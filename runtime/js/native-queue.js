// Submission order, completion, upload memory and delayed release for one native queue.
//
// All work is numbered. `submitted` is the last number handed to the GPU, and work being recorded has the next one.
// An object whose last use is at or below `completed` is idle.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ProcessHold } from './native-jobs.js';
import { SubmissionBundle } from './submission-bundle.js';

const UPLOAD_BYTES = 1 << 20;
const UPLOAD_ALIGNMENT = 16; // the largest texel block. A caller can ask for more.
const STAGED_LIMIT = 32 << 20; // submit early rather than hold more staging memory than this
const REASON_BYTES = 512;
const SPIN_MS = 0.2; // the C runtime's limit. Longer waits are worth a sleep.

/** A subclass adds `buffer(size)`, `uploadBuffer(size)` and `send()`, which submits the stream under `serial`. */
class NativeQueue {
  constructor(native, device, stream, { name, bundleItems, onLost }) {
    this.native = native;
    this.device = device;
    this.stream = stream;
    this.name = name;
    this.onLost = onLost;
    this.handle = native.queue(device);
    if (!this.handle) throw this.nativeError();
    this.submitted = 0;
    this.completed = 0;
    this.lost = null;
    this.refused = null; // why nothing is submitted any more
    this.waiters = [];
    this.retired = []; // { serial, handle }, oldest first
    this.upload = null; // the staging chunk being filled
    this.uploads = []; // full or submitted chunks, oldest first
    this.stagedBytes = 0; // recorded but not yet submitted
    this.counters = { submissions: 0, directWrites: 0, stagedWrites: 0, uploadChunks: 0 };
    this.bundle = new SubmissionBundle(this, bundleItems);
    this.isClosed = false;
    this.jobs = null; // a driver with worker threads sets this, see NativeJobs
    this.hold = new ProcessHold(native);
    // Bun and Deno still deliver a signal that was waiting in the event loop when the transport closed.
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
    this.completed = this.native.completed();
    return serial <= this.completed;
  }

  /** Release a native object after everything recorded so far has completed. */
  retire(handle) {
    const serial = this.stream.length ? this.serial : this.submitted;
    if (this.isIdle(serial)) this.native.release(handle);
    else this.retired.push({ serial, handle });
  }

  collect() {
    let count = 0;
    while (count < this.retired.length && this.retired[count].serial <= this.completed) {
      this.native.release(this.retired[count++].handle);
    }
    if (count) this.retired.splice(0, count);
  }

  /** Copy bytes into staging memory that lives until the work being recorded completes. */
  stage(bytes, alignment = UPLOAD_ALIGNMENT) {
    const { length } = bytes;
    this.stagedBytes += length;
    const place = length > UPLOAD_BYTES / 2 ? { handle: this.keep(this.uploadBuffer(length)), offset: 0 } : this.reserve(length, alignment);
    this.write(place.handle, place.offset, bytes);
    return place;
  }

  /** A small range that the work being recorded can use until it completes. */
  reserve(length, alignment = UPLOAD_ALIGNMENT) {
    let offset = this.upload ? Math.ceil(this.upload.used / alignment) * alignment : 0;
    if (!this.upload || offset + length > UPLOAD_BYTES) {
      this.nextUpload();
      offset = 0;
    }
    this.upload.used = offset + length;
    this.upload.serial = this.serial;
    return { handle: this.upload.handle, offset };
  }

  /** A buffer that lives until the work being recorded has completed. */
  scratch(size) { return this.keep(this.buffer(size)); }

  keep(handle) {
    this.retired.push({ serial: this.serial, handle });
    return handle;
  }

  nativeError() { return new DriverError(DRIVER_ERROR.INTERNAL, this.native.error()); }

  /** Queue writes call this after recording, so that a long run of them cannot pile up. */
  limitStaging() {
    if (this.stagedBytes > STAGED_LIMIT) this.flush();
  }

  nextUpload() {
    if (this.upload) this.uploads.push(this.upload);
    if (this.uploads.length && this.isIdle(this.uploads[0].serial)) {
      this.upload = this.uploads.shift();
      this.upload.used = 0;
      return;
    }
    this.upload = null;
    this.upload = { handle: this.uploadBuffer(UPLOAD_BYTES), used: 0, serial: 0 };
    this.counters.uploadChunks++;
  }

  write(handle, offset, bytes) {
    if (bytes.length && this.native.write(handle, offset, bytes, bytes.length)) {
      throw this.nativeError();
    }
  }

  /** Hand everything recorded so far to the GPU. */
  flush() {
    const { stream } = this;
    if (!stream.length) return;
    if (this.refused) throw this.refused;
    const failed = this.send();
    stream.length = 0;
    this.stagedBytes = 0;
    if (failed) {
      const error = this.nativeError();
      this.bundle.clear();
      this.refuse(error);
      throw error;
    }
    this.submitted++;
    this.counters.submissions++;
    this.bundle.taken(this.submitted);
    // A chunk may be filled from the start again once its last submission completes.
    if (this.upload && this.isIdle(this.upload.serial)) this.upload.used = 0;
  }

  /**
   * Resolves when work `serial` has completed. Rejects when the device is lost or the work cannot be submitted. With
   * `isUrgent` this first watches for the end of short work, because waking up costs far more than a small copy.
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
    if (isUrgent && !this.waiters.length) this.spin(serial);
    this.settle();
    if (this.lost) return Promise.reject(this.lost);
    if (serial <= this.completed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ serial, resolve, reject });
      // Equal numbers keep their order, because sort is stable.
      this.waiters.sort((a, b) => a.serial - b.serial);
      if (this.waiters.length === 1) this.hold.add(1);
      if (this.native.arm(this.waiters[0].serial)) this.settle();
    });
  }

  /** Watch for `serial` to complete, for a short time. Callers that already wait would only be held up. */
  spin(serial) {
    const end = performance.now() + SPIN_MS;
    while (!this.isIdle(serial) && performance.now() < end) {}
  }

  /** Take in what the GPU has finished: failures, waiting promises and retired objects. */
  settle() {
    this.completed = this.native.completed();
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
    if (waiters.length && this.native.arm(waiters[0].serial)) this.settle();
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

  checkFailure() {
    if (this.lost) return;
    const reason = new Uint8Array(REASON_BYTES);
    if (!this.native.failed(reason, REASON_BYTES)) return;
    this.lose(new TextDecoder().decode(reason.subarray(0, reason.indexOf(0))));
  }

  lose(message) {
    if (this.lost) return;
    this.lost = new DriverError(DRIVER_ERROR.DEVICE_LOST, `${this.name}: ${message}`);
    this.onLost(this.lost.message);
  }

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
      this.jobs?.close();
      this.native.close();
    }
    if (failure !== null && !this.lost) throw failure;
  }
}

export { NativeQueue };
