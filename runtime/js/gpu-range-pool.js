// Memory of unmapped buffer ranges, kept for later mappings of the same size on the same device.
//
// Fresh memory for a large range costs more than filling it, because the system hands it out page by page.
const MIN_BYTES = 64 << 10; // below this a new ArrayBuffer is just as fast
const LIMIT_BYTES = 64 << 20;

class RangePool {
  #spares = []; // detached from the app, oldest first
  #bytes = 0;

  /** An ArrayBuffer whose contents the caller must overwrite completely. */
  take(size) {
    const index = size < MIN_BYTES ? -1 : this.#spares.findLastIndex(({ byteLength }) => byteLength === size);
    if (index < 0) return new ArrayBuffer(size);
    this.#bytes -= size;
    return this.#spares.splice(index, 1)[0];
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
    this.#spares.push(arrayBuffer.transfer()); // moves the memory without copying
    this.#bytes += byteLength;
    while (this.#bytes > LIMIT_BYTES) this.#bytes -= this.#spares.shift().byteLength;
  }

  clear() {
    this.#spares.length = 0;
    this.#bytes = 0;
  }
}

export { RangePool };
