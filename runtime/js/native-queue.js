// The part of a queue that Metal and Direct3D 12 share: upload memory and delayed release.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { SubmissionQueue } from './submission-queue.js';

const UPLOAD_BYTES = 1 << 20;
const UPLOAD_REUSE_WINDOW = 2; // keep the last two completed submissions, e.g. an upload and its readback
// A large write gets a staging buffer of its own. Asking for memory is slow, and Windows sometimes takes half a second. So
// some buffers are kept for the next writes, but not for long: a program that has loaded its data does not need them.
const LARGE_KEPT_BYTES = 64 << 20;
const LARGE_REUSE_WINDOW = 64;
const UPLOAD_ALIGNMENT = 16; // the largest texel block. A caller can ask for more.
const REASON_BYTES = 512;
const SPIN_MS = 0.2; // the C runtime's limit. Longer waits are worth a sleep.

/** A subclass adds `buffer(size)`, `uploadBuffer(size)` and `submit()`, which returns whether the driver refused the stream. */
class NativeQueue extends SubmissionQueue {
  constructor(native, device, stream, options) {
    const handle = native.queue(device); // the signals that the base class asks for need it
    if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    super(native, stream, options);
    this.device = device;
    this.handle = handle;
    this.retired = []; // { serial, handle }, oldest first
    this.upload = null; // the staging chunk being filled
    this.uploads = []; // full or submitted chunks, oldest first
    this.large = []; // { serial, handle, size }: staging buffers for one large write each, oldest use first
  }

  nativeError() { return new DriverError(DRIVER_ERROR.INTERNAL, this.native.error()); }

  // === Delayed release ===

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

    // Keep one spare alongside the current chunk when a burst subsides.
    const oldest = this.completed - UPLOAD_REUSE_WINDOW;
    let excess = 0;
    while (excess + 1 < this.uploads.length && this.uploads[excess].serial <= oldest) {
      this.native.release(this.uploads[excess++].handle);
    }
    if (excess) this.uploads.splice(0, excess);
    this.collectLarge();
  }

  /** Of the large staging buffers that the GPU is done with, keep the ones used last. */
  collectLarge() {
    const { large, completed } = this;
    let idle = 0;
    while (idle < large.length && large[idle].serial <= completed) idle++;
    let bytes = 0, first = idle;
    while (first && large[first - 1].serial > completed - LARGE_REUSE_WINDOW && bytes + large[first - 1].size <= LARGE_KEPT_BYTES) {
      bytes += large[--first].size;
    }
    for (const { handle } of large.splice(0, first)) this.native.release(handle);
  }

  // === Upload memory ===

  /** Copy bytes into staging memory that lives until the work being recorded completes. */
  stage(bytes, alignment = UPLOAD_ALIGNMENT) {
    const { length } = bytes;
    this.stagedBytes += length;
    const place = length > UPLOAD_BYTES / 2 ? { handle: this.largeUpload(length), offset: 0 } : this.reserve(length, alignment);
    this.write(place.handle, place.offset, bytes);
    return place;
  }

  largeUpload(length) {
    const { large } = this;
    if (large.length) this.poll();
    const found = large.findIndex(({ serial, size }) => serial <= this.completed && size >= length);
    const [upload] = found < 0 ? [{ handle: this.uploadBuffer(length), size: length }] : large.splice(found, 1);
    upload.serial = this.serial;
    large.push(upload);
    return upload.handle;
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
    if (bytes.length && this.native.write(handle, offset, bytes, bytes.length)) throw this.nativeError();
  }

  // === What SubmissionQueue asks for ===

  send() { return this.submit() ? this.nativeError() : null; }
  poll() { this.completed = this.native.completed(); }

  recycle() {
    // A chunk may be filled from the start again once its last submission completes.
    if (this.upload && this.isIdle(this.upload.serial)) this.upload.used = 0;
    // A program that uploads a lot may not wait for the GPU before the end, and then nothing else frees these. The rest can
    // wait for settle(): freeing many small objects here would hold up the next submission.
    if (!this.large.length) return;
    this.poll(); // the first may be one that is kept, which says nothing about the others
    this.collectLarge();
  }

  watch(serial, isUrgent) {
    if (!isUrgent) return;
    const end = performance.now() + SPIN_MS;
    while (!this.isIdle(serial) && performance.now() < end) {}
  }

  checkFailure() {
    if (this.lost) return;
    const reason = new Uint8Array(REASON_BYTES);
    if (!this.native.failed(reason, REASON_BYTES)) return;
    this.lose(new TextDecoder().decode(reason.subarray(0, reason.indexOf(0))));
  }
}

export { NativeQueue };
