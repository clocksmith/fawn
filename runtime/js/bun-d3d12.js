// Opt-in Windows x64 Bun backend. The caller chooses hardware or WARP explicitly.
import { isAbsolute } from 'node:path';
import { dlopen, ptr, toArrayBuffer } from 'bun:ffi';
import { createComputeSurface } from './compute-device.js';
import { computeSignatures, openDXC } from './d3d12-dxc.js';
import { createBufferDevice } from './buffer-device.js';
import { makeD3D12BufferDriver } from './d3d12-buffer-driver.js';

const P = 'ptr', U = 'u32', L = 'u64', I = 'i32', V = 'void';
const signatures = {
  factory: [[], P], adapter: [[P, U], P], warp: [[P], P], info: [[P, P, P, U], I],
  device: [[P], P], removed: [[P], I], queue: [[P], P], fence: [[P], P],
  completed: [[P], L], signal: [[P, P, L], I], buffer: [[P, L, U, U, U, P], I],
  map: [[P, L, L], P], unmap: [[P, L, L], V], allocator: [[P], P], list: [[P, P], P],
  barrier: [[P, P, U, U], V], copy: [[P, P, L, P, L, L], V], end: [[P], I],
  execute: [[P, P], V], release: [[P], V], ...computeSignatures,
};

export async function requestRawDevice({ abiPath = process.env.DOE_JS_D3D12_ABI, adapterKind = 'hardware', dxcPath = process.env.DOE_JS_DXC_DLL } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64' || !abiPath || !isAbsolute(abiPath)) {
    throw new Error('Direct JS D3D12 requires Windows x64, Bun and an absolute ABI DLL path');
  }
  if (!['hardware', 'warp'].includes(adapterKind)) throw new TypeError('adapterKind must be hardware or warp');
  if (dxcPath !== undefined && (typeof dxcPath !== 'string' || !isAbsolute(dxcPath) || dxcPath.includes('\0'))) {
    throw new TypeError('Supply an absolute DXC DLL path');
  }
  const common = Object.fromEntries(Object.entries(signatures).map(([name, [args, returns]]) =>
    ['doe_js_dx_' + name, { args, returns }]));
  const ranged = { args: [P, P, U, L, U, P, U], returns: I };
  let lib;
  try { lib = dlopen(abiPath, { ...common, doe_js_dx_buffer_view: ranged }); }
  catch (error) {
    if (!String(error.message).includes('doe_js_dx_buffer_view')) throw error;
    lib = dlopen(abiPath, common);
  }
  const dx = Object.fromEntries(Object.keys(signatures).map(name => [name, lib.symbols['doe_js_dx_' + name]]));
  dx.buffer_view = lib.symbols.doe_js_dx_buffer_view;
  let dxc;
  try { if (dxcPath) dxc = openDXC(dx, dxcPath); }
  catch (error) { lib.close(); throw error; }
  const driver = makeD3D12BufferDriver({
    ...dx, ...dxc,
    buffer(device, size, heap, state, flags) {
      const handle = new BigUint64Array(1);
      const hr = dx.buffer(device, size, heap, state, flags, ptr(handle));
      if (hr < 0) {
        const error = new Error(`D3D12 CreateCommittedResource failed: HRESULT 0x${(hr >>> 0).toString(16)}`);
        if ((hr >>> 0) === 0x8007000e) error.code = 'DOE_JS_OUT_OF_MEMORY';
        throw error;
      }
      return Number(handle[0]);
    },
    info(adapter) {
      const values = new Uint32Array(5), name = new Uint8Array(512);
      const hr = dx.info(adapter, ptr(values), ptr(name), name.length);
      if (hr < 0) throw new Error(`DXGI GetDesc1 failed: ${hr}`);
      const [vendorId, deviceId, flags, low, high] = values;
      const hex = value => value.toString(16).padStart(8, '0');
      return { description: new TextDecoder().decode(name.subarray(0, name.indexOf(0))),
        vendorId, deviceId, luid: hex(high) + hex(low), software: Boolean(flags & 2) };
    },
    writeMapped(resource, bytes) {
      const address = dx.map(resource, 0n, 0n);
      if (!address) throw new Error('D3D12 Map(upload) failed');
      try { new Uint8Array(toArrayBuffer(address, 0, bytes.length)).set(bytes); }
      finally { dx.unmap(resource, 0n, BigInt(bytes.length)); }
    },
    readMapped(resource, length) {
      const address = dx.map(resource, 0n, BigInt(length));
      if (!address) throw new Error('D3D12 Map(readback) failed');
      try { return new Uint8Array(toArrayBuffer(address, 0, length)).slice(); }
      finally { dx.unmap(resource, 0n, 0n); }
    },
    dispose() { try { dxc?.closeDXC(); } finally { lib.close(); } },
  }, adapterKind);
  try {
    const device = createBufferDevice(driver, dxc ? createComputeSurface : undefined);
    return Object.assign(device, { adapterInfo: Object.freeze({ ...driver.identity, ...(dxc && { dxcPath }) }) });
  } catch (error) {
    driver.close();
    throw error;
  }
}
export { requestRawDevice as requestBufferDevice };
