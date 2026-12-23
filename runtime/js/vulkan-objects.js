// The table of native objects. JavaScript picks the slot numbers, so creating an object returns no handle to convert.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { RESULT } from './vulkan-constants.js';

const FIRST_CAPACITY = 1024;
const DESTROY_BATCH = 256;
const TWO_32 = 2 ** 32;
const OUT_OF_MEMORY = new Set([RESULT.OUT_OF_HOST_MEMORY, RESULT.OUT_OF_DEVICE_MEMORY, RESULT.OUT_OF_POOL_MEMORY]);

/** Write a 64-bit number as two words, low word first. */
function setWide(words, index, value) {
  words[index] = value % TWO_32;
  words[index + 1] = value / TWO_32;
}
const wide = (words, index) => words[index] + words[index + 1] * TWO_32;

class VulkanObjects {
  constructor(native) {
    this.native = native;
    this.free = [];
    this.next = 1; // slot 0 is the null handle
    this.capacity = 0;
    this.doomed = new Uint32Array(DESTROY_BATCH);
    this.doomedCount = 0;
  }

  /** The error for a failed native call. */
  failure(result) {
    const message = `Vulkan: ${this.native.error()} failed with ${result}`;
    if (OUT_OF_MEMORY.has(result)) return new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, message);
    return new DriverError(result === RESULT.DEVICE_LOST ? DRIVER_ERROR.DEVICE_LOST : DRIVER_ERROR.INTERNAL, message);
  }

  check(result) {
    if (result !== RESULT.SUCCESS) throw this.failure(result);
  }

  /** A free slot number. Give it back with `giveBack` when nothing was made in it. */
  take() {
    if (this.free.length) return this.free.pop();
    if (this.next >= this.capacity) {
      const capacity = Math.max(FIRST_CAPACITY, this.capacity * 2);
      this.check(this.native.reserve(capacity));
      this.capacity = capacity;
    }
    return this.next++;
  }

  giveBack(slot) { this.free.push(slot); }

  /** Make an object from words and return its slot. */
  create(kind, words, count = words.length) {
    const slot = this.take();
    const result = this.native.create(kind, slot, words, count);
    if (result === RESULT.SUCCESS) return slot;
    this.giveBack(slot);
    throw this.failure(result);
  }

  /** Queue an idle object for destruction. `sweep` destroys the queued ones with one native call. */
  destroy(slot) {
    this.doomed[this.doomedCount++] = slot;
    if (this.doomedCount === DESTROY_BATCH) this.sweep();
  }

  sweep() {
    const { doomed, doomedCount } = this;
    if (!doomedCount) return;
    this.native.destroy(doomed, doomedCount);
    for (let i = 0; i < doomedCount; i++) this.free.push(doomed[i]);
    this.doomedCount = 0;
  }
}

export { VulkanObjects, setWide, wide };
