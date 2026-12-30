// The D3D12 queue: heaps by purpose, and command lists that are used again once the GPU is done with them.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { D3D12Stream } from './d3d12-stream.js';
import { NativeQueue } from './native-queue.js';

// CACHED is system memory that the processor can also read fast.
const HEAP = Object.freeze({ DEFAULT: 1, UPLOAD: 2, READBACK: 3, CACHED: 4 });
const RESOURCE_FLAG = Object.freeze({ NONE: 0, RENDER_TARGET: 1, DEPTH_STENCIL: 2, UNORDERED_ACCESS: 4 });
const BUNDLE_ITEMS = 16; // more gain nothing on AMD's driver

class D3D12Queue extends NativeQueue {
  constructor(native, device, onLost) {
    super(native, device, new D3D12Stream(), { name: 'D3D12', bundleItems: BUNDLE_ITEMS, onLost });
    this.lists = []; // { handle, serial }, oldest first
    this.onSent = () => {}; // the driver sets this
  }

  allocate(size, heap, flags) {
    const handle = this.native.buffer(this.device, size, heap, flags);
    if (!handle) throw new DriverError(DRIVER_ERROR.OUT_OF_MEMORY, `${this.native.error()} for ${size} bytes`);
    return handle;
  }

  buffer(size) { return this.allocate(size, HEAP.DEFAULT, RESOURCE_FLAG.NONE); }
  uploadBuffer(size) { return this.allocate(size, HEAP.UPLOAD, RESOURCE_FLAG.NONE); }

  submit() {
    const list = this.lists.length && this.isIdle(this.lists[0].serial) ? this.lists.shift() : { handle: this.native.commands(this.device), serial: 0 };
    if (!list.handle) throw this.nativeError();
    const failed = this.native.submit(this.handle, list.handle, this.stream.words, this.stream.length, this.serial);
    this.lists.push(list);
    if (!failed) list.serial = this.serial;
    this.onSent();
    return failed;
  }
}

export { D3D12Queue, HEAP, RESOURCE_FLAG };
