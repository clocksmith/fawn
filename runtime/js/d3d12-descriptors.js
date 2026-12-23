// Descriptor memory.
//
// A bind group writes its descriptors once, into memory only the processor uses. Before a command that needs them
// they are copied to a heap the GPU sees, and stay there until that part of the heap is needed again.
import { OP } from './d3d12-stream.js';

const HEAP_TYPE = Object.freeze({ VIEW: 0, SAMPLER: 1 });
const POOL_COUNT = 1024;
// D3D12 allows 2048 visible samplers. Ranges never cross a page, and the largest one is a layout with 1000 bindings.
const VISIBLE = Object.freeze({ [HEAP_TYPE.VIEW]: { pages: 32, pageSize: 2048 }, [HEAP_TYPE.SAMPLER]: { pages: 16, pageSize: 128 } });

/** Ranges of descriptors that shaders cannot see. A range is free again as soon as it is released. */
class DescriptorPool {
  constructor(queue, type) {
    this.queue = queue;
    this.type = type;
    this.free = new Map(); // by count
    this.heap = 0;
    this.used = 0;
    this.capacity = 0;
  }

  allocate(count) {
    const freed = this.free.get(count)?.pop();
    if (freed) return freed;
    if (this.used + count > this.capacity) {
      this.capacity = Math.max(POOL_COUNT, count);
      this.heap = this.queue.native.heap(this.queue.device, this.type, this.capacity, 0);
      this.used = 0;
      if (!this.heap) throw this.queue.nativeError();
    }
    const range = { heap: this.heap, first: this.used, count };
    this.used += count;
    return range;
  }

  release(range) {
    let list = this.free.get(range.count);
    if (!list) this.free.set(range.count, list = []);
    list.push(range);
  }
}

/** The heap that shaders see. It is filled page by page, and a page is used again when the GPU is done with it. */
class VisibleHeap {
  constructor(queue, type) {
    this.queue = queue;
    this.type = type;
    this.handle = 0;
    this.pages = [];
    this.page = null;
  }

  open() {
    const { pages, pageSize } = VISIBLE[this.type], { native, device } = this.queue;
    if (this.handle) this.queue.retire(this.handle);
    this.handle = native.heap(device, this.type, pages * pageSize, 1);
    if (!this.handle) throw this.queue.nativeError();
    this.pages = Array.from({ length: pages }, (_, i) => ({ first: i * pageSize, used: 0, serial: 0, generation: 0, heap: this.handle }));
    this.page = this.pages.shift();
  }

  /** Room for `count` descriptors. When every page is busy a new heap replaces this one. */
  take(count) {
    if (!this.handle) this.open();
    if (this.page.used + count > VISIBLE[this.type].pageSize) {
      this.pages.push(this.page);
      if (this.queue.isIdle(this.pages[0].serial)) {
        this.page = this.pages.shift();
        this.page.used = 0;
        this.page.generation++;
      } else this.open();
    }
    const { page } = this, first = page.first + page.used;
    page.used += count;
    page.serial = this.queue.serial;
    return { page, generation: page.generation, first };
  }

  /** Whether a range that was taken earlier still holds its descriptors. Keeps it for the work being recorded. */
  keeps(range) {
    if (!range || range.page.heap !== this.handle || range.page.generation !== range.generation) return false;
    range.page.serial = this.queue.serial;
    return true;
  }

  /** The copies recorded since the last submission will not happen, so no range can be trusted. */
  invalidate() {
    if (this.page) for (const page of [this.page, ...this.pages]) page.generation++;
  }

  /** Copy a pool range and return where it is now. */
  copy({ heap, first, count }) {
    const range = this.take(count);
    this.queue.stream.record(OP.COPY_DESCRIPTORS, this.type, this.handle, range.first, heap, first, count);
    return range;
  }
}

export { DescriptorPool, HEAP_TYPE, VisibleHeap };
