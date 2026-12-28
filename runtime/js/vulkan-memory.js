// Device memory: which memory type a resource gets, and slices of shared blocks.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { KIND, MEMORY_FLAG, RESULT } from './vulkan-constants.js';
import { setWide, wide } from './vulkan-objects.js';

const FIRST_BLOCK_BYTES = 4 << 20;
const MAX_BLOCK_BYTES = 64 << 20;
const BLOCKS_PER_STEP = 8;
const { DEVICE_LOCAL, HOST_VISIBLE, HOST_COHERENT, HOST_CACHED } = MEMORY_FLAG;
const HOST = HOST_VISIBLE | HOST_COHERENT;
const MAP = Object.freeze({ NONE: 0, COHERENT: 1, INCOHERENT: 2 });
// The owner's placement rule, the same as doe_vk_resource_profile_select in the C runtime. Do not add another.
const AMD_VENDOR_ID = 0x1002;
const LARGE_LOCAL_HEAP_BYTES = 4 * 2 ** 30;

/** What a resource needs from its memory. */
const PLACEMENT = Object.freeze({ READBACK: 0, UPLOAD: 1, BUFFER: 2, IMAGE: 3 });

/** True when buffers belong in device-local memory that the CPU writes directly. */
function prefersLocalBuffers({ vendorID, types, heaps }) {
  const type = types.find(({ flags }) => (flags & (DEVICE_LOCAL | HOST)) === (DEVICE_LOCAL | HOST));
  return vendorID === AMD_VENDOR_ID && type !== undefined && heaps[type.heap] >= LARGE_LOCAL_HEAP_BYTES;
}

/** Memory type numbers for each placement, best first. */
function rankMemoryTypes(adapter) {
  const rank = (...wanted) => {
    const order = [];
    for (const flags of wanted) {
      adapter.types.forEach((type, i) => { if ((type.flags & flags) === flags && !order.includes(i)) order.push(i); });
    }
    return order;
  };
  const cached = HOST | HOST_CACHED;
  return Object.freeze({
    // Reading memory that is not cached is many times slower, so cached wins over coherent here.
    [PLACEMENT.READBACK]: rank(cached, HOST_VISIBLE | HOST_CACHED, HOST),
    [PLACEMENT.UPLOAD]: rank(cached, HOST),
    [PLACEMENT.BUFFER]: prefersLocalBuffers(adapter)
      ? rank(DEVICE_LOCAL | HOST, cached, HOST, 0)
      : rank(cached, HOST, 0),
    [PLACEMENT.IMAGE]: rank(DEVICE_LOCAL, 0),
  });
}

class VulkanMemory {
  constructor(objects, adapter) {
    this.objects = objects;
    this.types = adapter.types;
    this.order = rankMemoryTypes(adapter);
    this.pools = new Map(); // blocks by memory type and kind of resource
    this.words = new Uint32Array(6);
  }

  /** Give a new buffer or image memory. Returns `{ block, offset, size }`; `block.map` says whether the CPU sees it. */
  allocate(slot, placement) {
    const { native } = this.objects;
    native.requirements(slot, this.words);
    const { words } = this;
    const size = wide(words, 0), alignment = wide(words, 2), typeBits = words[4], isDedicated = words[5] === 1;
    const isImage = placement === PLACEMENT.IMAGE;
    let failure = null;
    for (const type of this.order[placement]) {
      if (!(typeBits >>> type & 1)) continue;
      try {
        const slice =
          isDedicated || size > MAX_BLOCK_BYTES / 2 || alignment > MAX_BLOCK_BYTES
            ? this.dedicate(slot, size, type, isImage)
            : this.slice(size, alignment, type, isImage);
        const result = native.bind(slot, slice.block.memory, slice.offset);
        if (result === RESULT.SUCCESS) return slice;
        this.release(slice);
        throw this.objects.failure(result);
      } catch (error) {
        if (error.code !== DRIVER_ERROR.OUT_OF_MEMORY) throw error;
        failure ??= error;
      }
    }
    throw failure ?? new DriverError(DRIVER_ERROR.INTERNAL, 'Vulkan: no memory type fits this resource');
  }

  mapping(type, isImage) {
    const { flags } = this.types[type];
    if (isImage || !(flags & HOST_VISIBLE)) return MAP.NONE;
    return flags & HOST_COHERENT ? MAP.COHERENT : MAP.INCOHERENT;
  }

  block(size, type, isImage, buffer = 0, image = 0) {
    const words = new Uint32Array(6), map = this.mapping(type, isImage);
    setWide(words, 0, size);
    words.set([type, map, buffer, image], 2);
    return { memory: this.objects.create(KIND.MEMORY, words), size, map, pool: null, free: [{ offset: 0, size }] };
  }

  dedicate(slot, size, type, isImage) {
    return { block: this.block(size, type, isImage, isImage ? 0 : slot, isImage ? slot : 0), offset: 0, size };
  }

  // Images and buffers never share a block, so bufferImageGranularity does not matter.
  slice(bytes, alignment, type, isImage) {
    // Without this, thousands of small buffers leave as many gaps that no other fits, and each new one looks at all.
    const size = Math.ceil(bytes / alignment) * alignment;
    const key = type * 2 + Number(isImage);
    let pool = this.pools.get(key);
    if (!pool) this.pools.set(key, pool = { blocks: [], reserve: 0 });
    for (const block of pool.blocks) {
      const slice = carve(block, size, alignment);
      if (slice) return slice;
    }
    // Each memory type has separate buffer and image pools. Grow with the number of live blocks
    // so a small overflow or the first image cannot reserve an entire large block.
    const step = Math.floor(pool.blocks.length / BLOCKS_PER_STEP);
    const capacity = Math.min(MAX_BLOCK_BYTES, FIRST_BLOCK_BYTES * 2 ** step);
    const needed = Math.max(size, capacity), reserve = pool.reserve;
    pool.reserve = 0;
    let block;
    try {
      block = this.block(Math.max(needed, reserve), type, isImage);
    } catch (error) {
      // Extra space for reuse is optional. Try this memory type without the hint before falling back.
      if (reserve <= needed || error.code !== DRIVER_ERROR.OUT_OF_MEMORY) throw error;
      block = this.block(needed, type, isImage);
    }
    block.pool = pool;
    pool.blocks.push(block);
    return carve(block, size, alignment);
  }

  /** Take back an idle slice after its bound resource is queued for destruction. */
  release({ block, offset, size }) {
    const { free, pool } = block;
    if (!pool) return this.freeBlock(block);
    let i = 0;
    while (i < free.length && free[i].offset < offset) i++;
    free.splice(i, 0, { offset, size });
    join(free, i);
    if (i > 0) join(free, i - 1);
    // Keep one spare. If demand returns, one block large enough for both can replace
    // repeated allocation and freeing of a second block on every frame.
    const isEmpty = candidate => candidate.free.length === 1 && candidate.free[0].size === candidate.size;
    if (!isEmpty(block)) return;
    const spare = pool.blocks.find(other => other !== block && isEmpty(other));
    if (!spare) return;
    pool.reserve = Math.min(MAX_BLOCK_BYTES, spare.size + block.size);
    const drop = block.size > spare.size ? spare : block;
    pool.blocks.splice(pool.blocks.indexOf(drop), 1);
    this.freeBlock(drop);
  }

  freeBlock(block) {
    // Idle buffers can be destroyed after the last submission. Drain their handles in order
    // with the memory, even if the application never submits again.
    this.objects.destroy(block.memory);
    this.objects.sweep();
  }
}

/** Merge a free range with the next one when they touch. */
function join(free, i) {
  const range = free[i], next = free[i + 1];
  if (!next || range.offset + range.size !== next.offset) return;
  range.size += next.size;
  free.splice(i + 1, 1);
}

function carve(block, size, alignment) {
  const { free } = block;
  for (let i = 0; i < free.length; i++) {
    const range = free[i];
    const offset = Math.ceil(range.offset / alignment) * alignment;
    const before = offset - range.offset, after = range.size - before - size;
    if (after < 0) continue;
    if (after) free.splice(i + 1, 0, { offset: offset + size, size: after });
    if (before) range.size = before;
    else free.splice(i, 1);
    return { block, offset, size };
  }
  return null;
}

export { MAP, PLACEMENT, VulkanMemory };
