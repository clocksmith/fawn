// Owns adapter selection, heaps, state transitions, in-flight objects and fence ordering.
const DEFAULT = 1, UPLOAD = 2, READBACK = 3;
const COMMON = 0, COPY_DEST = 0x400, COPY_SOURCE = 0x800, GENERIC_READ = 0xac3;
const DEVICE_REMOVED = (1n << 64n) - 1n;
const tick = () => new Promise(resolve => setTimeout(resolve, 1));

function required(pointer, operation) {
  if (!pointer) throw new Error(`D3D12 ${operation} returned no object`);
  return pointer;
}
function check(status, operation) {
  if (status < 0) throw new Error(`D3D12 ${operation} failed: HRESULT 0x${(status >>> 0).toString(16)}`);
}

function makeD3D12BufferDriver(api, adapterKind = 'hardware') {
  if (!['hardware', 'warp'].includes(adapterKind)) throw new TypeError('adapterKind must be hardware or warp');
  let device, queue, fence, identity;
  const resources = new Map();
  let nextValue = 0n;
  let lost;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const handle of [fence, queue, device]) if (handle) api.release(handle);
    api.dispose();
  }
  try {
    const factory = required(api.factory(), 'DXGI factory');
    try {
      for (let index = 0; ; index++) {
        const adapter = adapterKind === 'warp' ? api.warp(factory) : api.adapter(factory, index);
        if (!adapter) break;
        try {
          const info = api.info(adapter);
          if (info.software === (adapterKind === 'warp')) {
            device = api.device(adapter);
            if (device) {
              identity = Object.freeze({ ...info, backend: 'd3d12', adapterKind });
              break;
            }
          }
        } finally { api.release(adapter); }
        if (adapterKind === 'warp') break;
      }
    } finally { api.release(factory); }
    required(device, `${adapterKind} device`);
    queue = required(api.queue(device), 'direct queue');
    fence = required(api.fence(device), 'queue fence');
  } catch (error) {
    close();
    throw error;
  }

  function allocate(size, heap = DEFAULT, state = COMMON) {
    return required(api.buffer(device, BigInt(size), heap, state), 'committed buffer');
  }

  async function completion(value) {
    // ExecuteCommandLists has no HRESULT. After it runs, the list, allocator,
    // resources and staging cannot be freed until a fence or removal proves retirement.
    let status = api.signal(queue, fence, value);
    const firstStatus = status;
    if (status < 0) lost = new Error('D3D12 queue signal failed after ExecuteCommandLists');
    while (status < 0) {
      check(api.removed(device), 'device removal');
      await tick();
      status = api.signal(queue, fence, value);
    }
    for (;;) {
      const current = BigInt(api.completed(fence));
      if (current === DEVICE_REMOVED) {
        lost = new Error('D3D12 device removed before fence completion');
        throw lost;
      }
      if (current >= value) break;
      await tick();
    }
    check(firstStatus, 'first queue signal');
  }

  // A fresh allocator belongs to each issued command list. Default resources
  // start and end in COMMON. UPLOAD and READBACK retain their fixed heap states.
  async function transfer(batch) {
    if (lost) throw lost;
    const allocator = required(api.allocator(device), 'command allocator');
    let list, zeroUpload;
    try {
      list = required(api.list(device, allocator), 'command list');
      const states = new Map();
      function transition(buffer, after) {
        if (!resources.has(buffer)) return;
        const before = states.get(buffer) ?? COMMON;
        if (before !== after) api.barrier(list, buffer, before, after);
        states.set(buffer, after);
      }
      // A committed allocation is not a portable zero-initialization oracle.
      // Clear any fresh default resource whose first access can expose old bytes.
      const firstUse = new Map();
      function note(buffer, fullyOverwritten) {
        const resource = resources.get(buffer);
        if (resource && !resource.initialized && !firstUse.has(buffer)) {
          firstUse.set(buffer, fullyOverwritten ? 0 : resource.size);
        }
      }
      for (const { src, dst, dstOffset, length } of batch) {
        note(src, false);
        note(dst, dstOffset === 0 && length === resources.get(dst)?.size);
      }
      let maxClear = 0;
      for (const size of firstUse.values()) maxClear = Math.max(maxClear, size);
      if (maxClear) {
        zeroUpload = allocate(maxClear, UPLOAD, GENERIC_READ);
        api.writeMapped(zeroUpload, new Uint8Array(maxClear));
        for (const [buffer, size] of firstUse) {
          if (!size) continue;
          transition(buffer, COPY_DEST);
          api.copy(list, zeroUpload, 0n, buffer, 0n, BigInt(size));
        }
      }
      for (const { src, srcOffset, dst, dstOffset, length } of batch) {
        transition(src, COPY_SOURCE);
        transition(dst, COPY_DEST);
        api.copy(list, src, BigInt(srcOffset), dst, BigInt(dstOffset), BigInt(length));
      }
      for (const buffer of states.keys()) transition(buffer, COMMON);
      check(api.end(list), 'close command list');
      api.execute(queue, list);
      for (const buffer of firstUse.keys()) resources.get(buffer).initialized = true;
      await completion(++nextValue);
    } finally {
      if (zeroUpload) api.release(zeroUpload);
      if (list) api.release(list);
      api.release(allocator);
    }
  }

  return Object.freeze({
    name: 'd3d12', identity,
    allocate(size) {
      const resource = allocate(size);
      resources.set(resource, { size, initialized: false });
      return resource;
    },
    async write(buffer, offset, bytes) {
      if (!bytes.byteLength) return;
      const staging = allocate(bytes.byteLength, UPLOAD, GENERIC_READ);
      try {
        api.writeMapped(staging, bytes);
        await transfer([{ src: staging, srcOffset: 0, dst: buffer, dstOffset: offset, length: bytes.byteLength }]);
      } finally { api.release(staging); }
    },
    async read(buffer, offset, length) {
      if (!length) return new Uint8Array();
      const staging = allocate(length, READBACK, COPY_DEST);
      try {
        await transfer([{ src: buffer, srcOffset: offset, dst: staging, dstOffset: 0, length }]);
        return api.readMapped(staging, length);
      } finally { api.release(staging); }
    },
    copy: transfer,
    release(buffer) { resources.delete(buffer); api.release(buffer); },
    close,
  });
}

export { makeD3D12BufferDriver };
