import { makeMetalTextures, metalTextureSignatures } from './metal-textures.js';
// JS sequences Metal operations via a typed Objective-C ABI shim, never Doe C.
import { metalComputeSignatures, makeMetalComputeDriver } from './metal-compute-driver.js';
import { dlopen, toArrayBuffer } from 'bun:ffi';

const COMMAND_COMPLETED = 4n;
const prefix = 'doe_js_mtl_';
const signatures = Object.freeze({
  pool_push: { args: [], returns: 'ptr' },
  pool_pop: { args: ['ptr'], returns: 'void' },
  device: { args: [], returns: 'ptr' },
  device_name: { args: ['ptr'], returns: 'cstring' },
  registry_id: { args: ['ptr'], returns: 'u64' },
  queue: { args: ['ptr'], returns: 'ptr' },
  buffer: { args: ['ptr', 'u64'], returns: 'ptr' },
  contents: { args: ['ptr'], returns: 'ptr' },
  command: { args: ['ptr'], returns: 'ptr' },
  blit: { args: ['ptr'], returns: 'ptr' },
  copy: { args: ['ptr', 'ptr', 'u64', 'ptr', 'u64', 'u64'], returns: 'void' },
  end: { args: ['ptr'], returns: 'void' },
  commit: { args: ['ptr'], returns: 'void' },
  status: { args: ['ptr'], returns: 'u64' },
  release: { args: ['ptr'], returns: 'void' },
  ...metalComputeSignatures, ...metalTextureSignatures,
});

function requirePointer(value, operation) {
  if (!value) throw new Error(`Metal: ${operation} returned nil`);
  return value;
}

function openMetalBufferDriver(library) {
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !library?.startsWith('/')) {
    throw new Error('Direct JS Metal driver requires macOS arm64, Bun, and an absolute ABI shim path.');
  }
  const lib = dlopen(library, Object.fromEntries(Object.entries(signatures)
    .map(([name, signature]) => [prefix + name, signature])));
  const metal = Object.fromEntries(Object.keys(signatures)
    .map((name) => [name, lib.symbols[prefix + name]]));
  let device;
  let queue;
  let closed = false;
  function withPool(action) {
    const pool = requirePointer(metal.pool_push(), 'autorelease pool');
    try { return action(); } finally { metal.pool_pop(pool); }
  }
  // The caller transfers its +1 command reference after commit. The core drains
  // every completion before closing the dylib or releasing leased storage.
  async function waitForCommand(command) {
    try {
      for (;;) {
        const status = BigInt(metal.status(command));
        if (status === COMMAND_COMPLETED) return;
        if (status > COMMAND_COMPLETED) throw new Error(`Metal command status: ${status}`);
        await new Promise(resolve => setTimeout(resolve, 1));
      }
    } finally {
      withPool(() => metal.release(command));
    }
  }
  function close() {
    if (closed) return;
    closed = true;
    try {
      if (queue || device) withPool(() => {
        if (queue) metal.release(queue);
        if (device) metal.release(device);
      });
    } finally { lib.close(); }
  }

  try {
    let adapterInfo;
    withPool(() => {
      device = requirePointer(metal.device(), 'create system device');
      queue = requirePointer(metal.queue(device), 'create command queue');
      const adapterName = String(metal.device_name(device) || 'Metal Device');
      const registryId = BigInt(metal.registry_id(device));
      adapterInfo = Object.freeze({
        backend: 'metal',
        adapterType: 'hardware',
        adapterName,
        vendorId: 0x106b,
        deviceId: Number(registryId & 0xffffffffn),
        registryId: registryId.toString(16),
      });
    });
    function bytes(buffer, offset, length) {
      if (!length) return new Uint8Array();
      const contents = requirePointer(metal.contents(buffer), 'map shared buffer');
      return new Uint8Array(toArrayBuffer(contents, offset, length));
    }
    function submitBlit(record) {
      return withPool(() => {
        const command = requirePointer(metal.command(queue), 'create command buffer');
        try {
          const blit = requirePointer(metal.blit(command), 'create blit encoder');
          record(blit);
          metal.end(blit);
          metal.commit(command);
        } catch (error) { metal.release(command); throw error; }
        return waitForCommand(command);
      });
    }
    return Object.freeze({
      name: 'metal',
      adapterInfo,
      allocate(length) {
        return withPool(() => {
          const buffer = metal.buffer(device, BigInt(length));
          if (!buffer) throw Object.assign(new Error('Metal shared buffer allocation failed'), { code: 'DOE_JS_OUT_OF_MEMORY' });
          try {
            bytes(buffer, 0, length).fill(0);
            return buffer;
          } catch (error) {
            metal.release(buffer);
            throw error;
          }
        });
      },
      write(buffer, offset, source) { bytes(buffer, offset, source.byteLength).set(source); },
      read(buffer, offset, length) { return bytes(buffer, offset, length).slice(); },
      copy(batch) {
        return submitBlit(blit => {
          for (const { src, srcOffset, dst, dstOffset, length } of batch) {
            metal.copy(blit, src, BigInt(srcOffset), dst, BigInt(dstOffset), BigInt(length));
          }
        });
      },
      ...makeMetalTextures(metal, device, withPool, requirePointer, submitBlit),
      ...makeMetalComputeDriver(metal, device, queue, withPool, waitForCommand),
      release(buffer) { withPool(() => metal.release(buffer)); },
      close,
    });
  } catch (error) {
    close();
    throw error;
  }
}

export { openMetalBufferDriver };
