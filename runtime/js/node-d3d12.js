// Opt-in Windows x64 Node-API D3D12 backend. Shares JS driver and DXC policy with Bun.
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { createComputeSurface } from './compute-device.js';
import { createBufferDevice } from './buffer-device.js';
import { makeD3D12BufferDriver } from './d3d12-buffer-driver.js';

export async function requestRawDevice({
  abiPath = process.env.DOE_JS_D3D12_NODE_ABI,
  adapterKind = 'hardware',
  dxcPath = process.env.DOE_JS_DXC_DLL,
} = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64' ||
      typeof abiPath !== 'string' || !isAbsolute(abiPath) || !abiPath.endsWith('.node')) {
    throw new TypeError('Direct Node D3D12 requires Windows x64 and an absolute DOE_JS_D3D12_NODE_ABI .node path');
  }
  if (!['hardware', 'warp'].includes(adapterKind)) {
    throw new TypeError('adapterKind must be hardware or warp');
  }
  if (dxcPath !== undefined && (typeof dxcPath !== 'string' || !isAbsolute(dxcPath) || dxcPath.includes('\0'))) {
    throw new TypeError('Supply an absolute DXC DLL path');
  }
  const dx = createRequire(import.meta.url)(abiPath).openTransport();
  let dxcOpen = false;
  if (dxcPath) {
    try {
      dx.openDXC(dxcPath);
      dxcOpen = true;
    } catch (error) {
      dx.close();
      throw error;
    }
  }
  const driver = makeD3D12BufferDriver({
    factory: () => dx.factory(),
    adapter: (f, i) => dx.adapter(f, i),
    warp: (f) => dx.warp(f),
    info: (a) => dx.info(a),
    device: (a) => dx.device(a),
    removed: (d) => dx.removed(d),
    queue: (d) => dx.queue(d),
    fence: (d) => dx.fence(d),
    completed: (f) => dx.completed(f),
    signal: (q, f, v) => dx.signal(q, f, v),
    buffer: (d, size, heap, state, flags) => dx.buffer(d, BigInt(size), heap, state, flags),
    writeMapped: (r, bytes) => dx.writeMapped(r, bytes),
    readMapped: (r, length) => dx.readMapped(r, BigInt(length)),
    allocator: (d) => dx.allocator(d),
    list: (d, a) => dx.list(d, a),
    barrier: (l, r, before, after) => dx.barrier(l, r, before, after),
    copy: (l, src, srcOff, dst, dstOff, size) => dx.copy(l, src, BigInt(srcOff), dst, BigInt(dstOff), BigInt(size)),
    end: (l) => dx.end(l),
    execute: (q, l) => dx.execute(q, l),
    release: (h) => dx.release(h),
    dispose: () => dx.close(),
    ...(dxcOpen && {
      finalize: ({ hlsl, entryPoint, targetProfile }) => dx.finalize(hlsl, entryPoint, targetProfile),
      requireShaderModel: (d) => dx.requireShaderModel(d),
      createRoot: (d, layout) => dx.createRoot(d, layout),
      createPSO: (d, root, dxil) => dx.createPSO(d, root, dxil),
      createViewHeap: (d, count) => dx.createViewHeap(d, count),
      viewStride: (d) => dx.viewStride(d),
      cpuBase: (h) => dx.cpuBase(h),
      gpuBase: (h) => dx.gpuBase(h),
      ...(dx.bufferView && { bufferView: (d, b, kind, offset, size, heap, slot) =>
        dx.bufferView(d, b, kind, BigInt(offset), size, heap, slot) }),
      cbv: (d, b, bytes, dest) => dx.cbv(d, b, bytes, BigInt(dest)),
      srv: (d, b, words, dest) => dx.srv(d, b, words, BigInt(dest)),
      uav: (d, b, words, dest) => dx.uav(d, b, words, BigInt(dest)),
      setRoot: (l, r) => dx.setRoot(l, r),
      setPSO: (l, p) => dx.setPSO(l, p),
      setHeap: (l, h) => dx.setHeap(l, h),
      setTable: (l, base) => dx.setTable(l, BigInt(base)),
      dispatch: (l, x, y, z) => dx.dispatch(l, x, y, z),
      uavBarrier: (l, r) => dx.uavBarrier(l, r),
      closeDXC: () => dx.closeDXC(),
    }),
  }, adapterKind);
  try {
    const device = createBufferDevice(driver, dxcOpen ? createComputeSurface : undefined);
    return Object.assign(device, { adapterInfo: Object.freeze({ ...driver.identity, ...(dxcOpen && { dxcPath }) }) });
  } catch (error) {
    driver.close();
    throw error;
  }
}

export { requestRawDevice as requestBufferDevice };
