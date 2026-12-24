// Buffers: memory, mapping, queue writes and lazy zeroing.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { GPUBufferUsage } from './gpu-constants.js';
import { ACCESS, BUFFER_USAGE, KIND, STAGE } from './vulkan-constants.js';
import { MAP, PLACEMENT } from './vulkan-memory.js';
import { setWide } from './vulkan-objects.js';

const SIZE_ALIGNMENT = 16; // a uniform binding may be read in whole 16-byte rows
const { MAP_READ, MAP_WRITE } = GPUBufferUsage;
const USAGE_FLAGS = Object.freeze([
  [GPUBufferUsage.INDEX, BUFFER_USAGE.INDEX],
  [GPUBufferUsage.VERTEX, BUFFER_USAGE.VERTEX],
  [GPUBufferUsage.UNIFORM, BUFFER_USAGE.UNIFORM],
  [GPUBufferUsage.STORAGE, BUFFER_USAGE.STORAGE],
  [GPUBufferUsage.INDIRECT, BUFFER_USAGE.INDIRECT],
]);

function nativeUsage(usage) {
  // Zeroing and queue writes copy into any buffer.
  let flags = BUFFER_USAGE.TRANSFER_SRC | BUFFER_USAGE.TRANSFER_DST;
  for (const [flag, native] of USAGE_FLAGS) if (usage & flag) flags |= native;
  return flags;
}

function placementOf(usage) {
  if (usage & MAP_READ) return PLACEMENT.READBACK;
  return usage & MAP_WRITE ? PLACEMENT.UPLOAD : PLACEMENT.BUFFER;
}

class VulkanBuffer {
  constructor(slot, slice, size, usage) {
    this.slot = slot;
    this.slice = slice;
    this.memory = slice.block.memory;
    this.base = slice.offset;
    this.size = size;
    this.isMappable = slice.block.map !== MAP.NONE;
    this.isHostRead = (usage & MAP_READ) !== 0;
    this.needsZero = true;
    this.use = 0; // the last work that uses it
    this.readEpoch = 0;
    this.writeEpoch = 0;
  }
}

class VulkanBuffers {
  constructor(queue) {
    this.queue = queue;
    this.words = new Uint32Array(3);
    this.unproven = []; // buffers whose zeroing depends on commands of the submission being recorded
  }

  create({ size, usage }) {
    const { memory, objects } = this.queue;
    setWide(this.words, 0, Math.max(SIZE_ALIGNMENT, Math.ceil(size / SIZE_ALIGNMENT) * SIZE_ALIGNMENT));
    this.words[2] = nativeUsage(usage);
    const slot = objects.create(KIND.BUFFER, this.words);
    try {
      return new VulkanBuffer(slot, memory.allocate(slot, placementOf(usage)), size, usage);
    } catch (error) {
      objects.destroy(slot);
      objects.sweep(); // a failed large buffer must not keep its slot until the next submission
      throw error;
    }
  }

  destroy(buffer) { this.queue.retire(buffer.slot, buffer.slice); }

  /** Fill a buffer nothing has used yet with zeros. */
  zero(buffer) {
    buffer.needsZero = false;
    const { native, stream, tracker, serial } = this.queue;
    const { size } = buffer.slice;
    if (buffer.isMappable) {
      native.zero(buffer.memory, buffer.base, size);
      return;
    }
    this.unproven.push(buffer);
    tracker.use(buffer, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE);
    stream.fill(buffer.slot, 0, Math.ceil(Math.max(buffer.size, SIZE_ALIGNMENT) / SIZE_ALIGNMENT) * SIZE_ALIGNMENT, 0);
    buffer.use = serial;
  }

  /** Called before `length` bytes at `offset` are overwritten. Overwriting everything makes zeroing needless. */
  overwrite(buffer, offset, length) {
    if (offset !== 0 || length !== buffer.size) {
      this.zero(buffer);
      return;
    }
    buffer.needsZero = false;
    this.unproven.push(buffer);
  }

  /** The commands recorded since the last call are kept, or thrown away. */
  settleZeroing(isKept) {
    if (!isKept) for (const buffer of this.unproven) buffer.needsZero = true;
    this.unproven.length = 0;
  }

  map(buffer) {
    if (buffer.needsZero) this.zero(buffer);
    return this.queue.wait(buffer.use);
  }

  readMapped(buffer, offset, target) {
    if (target.length) this.queue.native.read(buffer.memory, buffer.base + offset, target, target.length);
  }

  writeMapped(buffer, offset, source) {
    if (!source.length) return;
    if (buffer.needsZero) this.overwrite(buffer, offset, source.length);
    this.queue.native.write(buffer.memory, buffer.base + offset, source, source.length);
    this.settleZeroing(true);
  }

  /** Straight into the buffer when nothing pending uses it, otherwise as a copy in queue order. */
  write(buffer, offset, bytes) {
    const { queue } = this, { length } = bytes;
    if (!length) return;
    if (buffer.needsZero) this.overwrite(buffer, offset, length);
    if (buffer.isMappable && queue.isIdle(buffer.use)) {
      queue.native.write(buffer.memory, buffer.base + offset, bytes, length);
      queue.counters.directWrites++;
      this.settleZeroing(true);
      return;
    }
    if (queue.lost) throw new DriverError(DRIVER_ERROR.DEVICE_LOST, queue.lost.message);
    const chunk = queue.staging.stage(bytes);
    queue.tracker.use(buffer, STAGE.TRANSFER, ACCESS.TRANSFER_WRITE);
    queue.stream.copyBuffer(chunk.slot, chunk.offset, buffer.slot, offset, length);
    buffer.use = queue.serial;
    queue.counters.stagedWrites++;
    this.settleZeroing(true);
    queue.limitStaging();
  }
}

export { VulkanBuffers };
