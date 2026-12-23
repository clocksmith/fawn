// Submission order, completion, upload memory and delayed release for one Metal queue.
//
// All work is numbered. `submitted` is the last number handed to Metal, and work being recorded has the next one.
// An object whose last use is at or below `completed` is idle.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { MetalStream } from './metal-stream.js';

const UPLOAD_BYTES = 1 << 20;
const UPLOAD_ALIGNMENT = 16; // the largest texel block
const STAGED_LIMIT = 32 << 20; // submit early rather than hold more staging memory than this
const REASON_BYTES = 512;
const SHARED_STORAGE = 0;

class MetalQueue {
  constructor(native, device, onLost) {
    this.native = native;
    this.device = device;
    this.handle = native.queue(device);
    if (!this.handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    this.onLost = onLost;
    this.stream = new MetalStream();
    this.submitted = 0;
    this.completed = 0;
    this.lost = null;
    this.waiters = [];
    this.retired = []; // { serial, handle }, oldest first
    this.upload = null; // the staging chunk being filled
    this.uploads = []; // full or submitted chunks, oldest first
    this.stagedBytes = 0; // recorded but not yet submitted
    this.counters = { submissions: 0, directWrites: 0, stagedWrites: 0, uploadChunks: 0 };
    native.on_wake(() => this.settle());
  }

  /** The number of the work being recorded now. */
  get serial() { return this.submitted + 1; }

  isIdle(serial) {
    if (serial <= this.completed) return true;
    if (serial > this.submitted) return false;
    this.completed = this.native.completed();
    return serial <= this.completed;
  }

  buffer(size) {
    const handle = this.native.buffer(this.device, size, SHARED_STORAGE);
    if (!handle) throw new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, `Metal could not allocate ${size} bytes`);
    return handle;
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
  stage(bytes) {
    const { length } = bytes;
    this.stagedBytes += length;
    const place = length > UPLOAD_BYTES / 2 ? { handle: this.scratch(length), offset: 0 } : this.reserve(length);
    this.write(place.handle, place.offset, bytes);
    return place;
  }

  /** A small range that the work being recorded can use until it completes. */
  reserve(length) {
    if (!this.upload || this.upload.used + length > UPLOAD_BYTES) this.nextUpload();
    const { handle, used } = this.upload;
    this.upload.used = Math.ceil((used + length) / UPLOAD_ALIGNMENT) * UPLOAD_ALIGNMENT;
    this.upload.serial = this.serial;
    return { handle, offset: used };
  }

  /** A buffer that lives until the work being recorded has completed. */
  scratch(size) {
    const handle = this.buffer(size);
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
    this.upload = { handle: this.buffer(UPLOAD_BYTES), used: 0, serial: 0 };
    this.counters.uploadChunks++;
  }

  write(handle, offset, bytes) {
    if (bytes.length && this.native.write(handle, offset, bytes, bytes.length)) {
      throw new DriverError(DRIVER_ERROR.INTERNAL, this.native.error());
    }
  }

  /** Hand everything recorded so far to Metal. */
  flush() {
    const { stream } = this;
    if (!stream.length) return;
    stream.end();
    const failed = this.native.submit(this.handle, stream.words, stream.length, this.serial);
    stream.length = 0;
    this.stagedBytes = 0;
    if (failed) throw new DriverError(DRIVER_ERROR.INTERNAL, this.native.error());
    this.submitted++;
    this.counters.submissions++;
    // A chunk may be filled from the start again once its last submission completes.
    if (this.upload && this.isIdle(this.upload.serial)) this.upload.used = 0;
  }

  /** Resolves when work `serial` has completed. Rejects only when the device is lost. */
  wait(serial) {
    if (serial > this.submitted) this.flush();
    // A failed submission leaves its number on the objects it touched, but no such work exists.
    serial = Math.min(serial, this.submitted);
    this.settle();
    if (this.lost) return Promise.reject(this.lost);
    if (serial <= this.completed) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.waiters.push({ serial, resolve, reject });
      // Equal numbers keep their order, because sort is stable.
      this.waiters.sort((a, b) => a.serial - b.serial);
      if (this.waiters.length === 1) this.native.hold(1);
      if (this.native.arm(this.waiters[0].serial)) this.settle();
    });
  }

  /** Take in what the GPU has finished: failures, waiting promises and retired objects. */
  settle() {
    this.completed = this.native.completed();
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
      if (!waiters.length) this.native.hold(0);
    }
    this.collect();
    if (waiters.length && this.native.arm(waiters[0].serial)) this.settle();
  }

  checkFailure() {
    if (this.lost) return;
    const reason = new Uint8Array(REASON_BYTES);
    if (!this.native.failed(reason, REASON_BYTES)) return;
    const message = new TextDecoder().decode(reason.subarray(0, reason.indexOf(0)));
    this.lost = new DriverError(DRIVER_ERROR.DEVICE_LOST, `Metal: ${message}`);
    this.onLost(this.lost.message);
  }

  async close() {
    try {
      if (!this.lost) await this.wait(this.stream.length ? this.serial : this.submitted);
    } catch (error) {
      if (error !== this.lost) throw error;
    } finally {
      this.native.close();
    }
  }
}

export { MetalQueue };
