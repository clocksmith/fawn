// Memory of unmapped buffer ranges, kept for later mappings of the same size on the same device.
//
// Fresh memory for a large range costs more than filling it, because the system hands it out page by page.
import { markAsUntransferable } from 'node:worker_threads';

const MIN_BYTES = 64 << 10; // below this a new ArrayBuffer is just as fast
const LIMIT_BYTES = 64 << 20;
const PATIENCE = 32; // a spare that was not needed while this many ranges came back is let go

/**
 * Whether this host can refuse to send an ArrayBuffer to a worker, and still let retire() detach it. Node 22 can. Since
 * Node 24 a marked buffer cannot be detached at all, and Bun has the function, but it throws.
 */
const canProtect = (() => {
  if (typeof ArrayBuffer.prototype.transfer !== 'function') return false; // retire() then needs a transfer itself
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
  #spares = []; // { memory, turn }, detached from the app, oldest first
  #bytes = 0;
  #turn = 0;

  /** An ArrayBuffer of zeros, or one whose contents the caller will overwrite completely. */
  take(size, isZeroed) {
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
    if (typeof arrayBuffer.transfer !== 'function') {
      structuredClone(arrayBuffer, { transfer: [arrayBuffer] });
      return;
    }
    if (byteLength < MIN_BYTES || byteLength > LIMIT_BYTES) {
      arrayBuffer.transfer(0);
      return;
    }
    this.#turn++;
    this.#spares.push({ memory: arrayBuffer.transfer(), turn: this.#turn }); // moves the memory without copying
    this.#bytes += byteLength;
    while (this.#bytes > LIMIT_BYTES || this.#turn - this.#spares[0].turn > PATIENCE) {
      const { memory } = this.#spares.shift();
      this.#bytes -= memory.byteLength;
      memory.transfer(0); // frees it now, not at the next garbage collection
    }
  }

  clear() {
    this.#spares.length = 0;
    this.#bytes = 0;
  }
}

export { RangePool, protectRange };
