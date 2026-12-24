// Upload memory: chunks the CPU fills and the GPU copies from, reused once their last submission completes.
import { BUFFER_USAGE, KIND } from './vulkan-constants.js';
import { PLACEMENT } from './vulkan-memory.js';
import { setWide } from './vulkan-objects.js';

const CHUNK_BYTES = 1 << 20;
const IDLE_LIMIT_BYTES = 64 << 20; // idle memory kept for the next upload
const ALIGNMENT = 16; // the largest texel block

class VulkanStaging {
  constructor(queue) {
    this.queue = queue;
    this.current = null;
    this.busy = []; // chunks in flight, oldest first
    this.idle = [];
    this.idleBytes = 0;
    this.recordedBytes = 0; // recorded but not yet submitted
    this.words = new Uint32Array(3);
  }

  /** Room for `length` bytes until the work being recorded completes: `{ slot, memory, base }` plus `offset`. */
  reserve(length) {
    this.recordedBytes += length;
    let chunk = this.current;
    if (!chunk || chunk.used + length > chunk.size) chunk = this.next(length);
    chunk.offset = chunk.used;
    chunk.used = Math.ceil((chunk.used + length) / ALIGNMENT) * ALIGNMENT;
    chunk.serial = this.queue.serial;
    return chunk;
  }

  /** Copy bytes into staging memory. The chunk's `offset` is where they are. */
  stage(bytes) {
    const chunk = this.reserve(bytes.length);
    this.queue.native.write(chunk.memory, chunk.base + chunk.offset, bytes, bytes.length);
    return chunk;
  }

  next(length) {
    if (this.current) this.busy.push(this.current);
    this.current = null;
    this.collect();
    const fit = this.idle.findIndex(({ size }) => size >= length);
    if (fit >= 0) {
      [this.current] = this.idle.splice(fit, 1);
      this.idleBytes -= this.current.size;
      this.current.used = 0;
    } else this.current = this.create(Math.max(CHUNK_BYTES, 2 ** Math.ceil(Math.log2(length))));
    return this.current;
  }

  create(size) {
    const { memory, objects, counters } = this.queue;
    setWide(this.words, 0, size);
    this.words[2] = BUFFER_USAGE.TRANSFER_SRC | BUFFER_USAGE.TRANSFER_DST; // also serves as scratch space of the GPU
    const slot = objects.create(KIND.BUFFER, this.words);
    try {
      const slice = memory.allocate(slot, PLACEMENT.UPLOAD);
      counters.stagingChunks++;
      return {
        slot,
        slice,
        memory: slice.block.memory,
        base: slice.offset,
        size,
        used: 0,
        offset: 0,
        serial: 0,
        readEpoch: 0,
        writeEpoch: 0,
      };
    } catch (error) {
      objects.destroy(slot);
      throw error;
    }
  }

  /** Take back chunks whose work has completed. */
  collect() {
    const { completed, memory, objects } = this.queue;
    while (this.busy.length && this.busy[0].serial <= completed) {
      const chunk = this.busy.shift();
      if (this.idleBytes + chunk.size > IDLE_LIMIT_BYTES) {
        objects.destroy(chunk.slot);
        memory.release(chunk.slice);
      } else {
        this.idle.push(chunk);
        this.idleBytes += chunk.size;
      }
    }
    if (this.current && this.current.serial <= completed) this.current.used = 0;
  }
}

export { VulkanStaging };
