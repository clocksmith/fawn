// The Metal queue. Apple silicon shares memory, so every buffer is an upload buffer too.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { MetalStream } from './metal-stream.js';
import { NativeQueue } from './native-queue.js';

const SHARED_STORAGE = 0;

class MetalQueue extends NativeQueue {
  constructor(native, device, onLost) {
    super(native, device, new MetalStream(), { name: 'Metal', onLost });
    this.counters.hostCopies = 0;
  }

  buffer(size) {
    const handle = this.native.buffer(this.device, size, SHARED_STORAGE);
    if (!handle) throw new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, `Metal could not allocate ${size} bytes`);
    return handle;
  }

  uploadBuffer(size) { return this.buffer(size); }

  send() {
    this.stream.end();
    return this.native.submit(this.handle, this.stream.words, this.stream.length, this.serial);
  }
}

export { MetalQueue };
