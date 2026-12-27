// Memory of unmapped buffer ranges, kept for later mappings of the same size on the same device.
//
// Fresh memory for a large range costs more than filling it, because the system hands it out page by page.
import { markAsUntransferable } from 'node:worker_threads';

const MIN_BYTES = 64 << 10; // below this a new ArrayBuffer is just as fast
const LIMIT_BYTES = 64 << 20;
// From here on a range is not kept. Allocators hold on to what is freed, so the driver may have pages to give instead.
const OWN_PAGES_BYTES = 16 << 20;
const PATIENCE = 32; // a spare that was not needed while this many ranges came back is let go
const IDLE_MS = 1000; // so is one that was not needed for this long: an app may upload once and never map again

const transfer = ArrayBuffer.prototype.transfer;

/**
 * Whether this host can refuse to send an ArrayBuffer to a worker, and still let retire() detach it. Node 22 can. Since
 * Node 24 a marked buffer cannot be detached at all, and Bun has the function, but it throws.
 */
const canProtect = (() => {
  if (!transfer) return false; // retire() then needs a transfer itself
  try {
    const probe = new ArrayBuffer(1);
    markAsUntransferable(probe);
    probe.transfer();
    return true;
  } catch {
    return false;
  }
})();

/** Stop the app from sending mapped memory to a worker, where its writes would never reach the buffer. */
function protectRange(arrayBuffer) {
  if (canProtect) markAsUntransferable(arrayBuffer);
  return arrayBuffer;
}

class RangePool {
  #driver;
  #spares = []; // { memory, turn, at }, detached from the app, oldest first
  #bytes = 0;
  #turn = 0;
  #timer = null; // runs while there are spares, without keeping the program alive

  /** `driver` may have createRange() and releaseRange(), see DRIVER.md. */
  constructor(driver = {}) { this.#driver = driver; }

  /** An ArrayBuffer of zeros, or one whose contents the caller will overwrite completely. */
  take(size, isZeroed) {
    if (size >= OWN_PAGES_BYTES) return this.#driver.createRange?.(size) ?? new ArrayBuffer(size);
    const index = size < MIN_BYTES ? -1 : this.#spares.findLastIndex(({ memory }) => memory.byteLength === size);
    if (index < 0) return new ArrayBuffer(size);
    this.#bytes -= size;
    const [{ memory }] = this.#spares.splice(index, 1);
    if (isZeroed) new Uint8Array(memory).fill(0);
    return memory;
  }

  /** Detach a range from the app, and keep its memory when that is worth it. */
  retire(arrayBuffer) {
    const { byteLength } = arrayBuffer;
    if (byteLength >= OWN_PAGES_BYTES && this.#driver.releaseRange?.(arrayBuffer)) return;
    let memory;
    try {
      if (!transfer) {
        structuredClone(arrayBuffer, { transfer: [arrayBuffer] });
        return;
      }
      if (byteLength < MIN_BYTES || byteLength >= OWN_PAGES_BYTES) {
        transfer.call(arrayBuffer, 0);
        return;
      }
      memory = transfer.call(arrayBuffer);
    } catch (error) {
      // The app can mark a range as untransferable. Leave it with the app and retire its siblings.
      if (!(error instanceof TypeError) && error.name !== 'DataCloneError') throw error;
      return;
    }
    this.#turn++;
    this.#spares.push({ memory, turn: this.#turn, at: performance.now() });
    this.#bytes += byteLength;
    while (this.#bytes > LIMIT_BYTES || this.#turn - this.#spares[0].turn > PATIENCE) this.#freeOldest();
    this.#watch();
  }

  clear() {
    while (this.#spares.length > 0) this.#freeOldest();
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  #freeOldest() {
    const { memory } = this.#spares.shift();
    this.#bytes -= memory.byteLength;
    memory.transfer(0); // frees it now, not at the next garbage collection
  }

  #watch() {
    if (this.#timer !== null || this.#spares.length === 0) return;
    const wait = this.#spares[0].at + IDLE_MS - performance.now();
    this.#timer = setTimeout(() => this.#expire(), Math.max(0, wait));
    this.#timer.unref();
  }

  #expire() {
    this.#timer = null;
    const now = performance.now();
    while (this.#spares.length > 0 && now - this.#spares[0].at >= IDLE_MS) this.#freeOldest();
    this.#watch();
  }
}

export { RangePool, protectRange };
