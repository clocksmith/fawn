// Platform FFI for a specifically selected DXC DLL. Generated HLSL stays in memory.
import { ptr, toArrayBuffer } from 'bun:ffi';
const P = 'ptr', U = 'u32', L = 'u64', I = 'i32', V = 'void';
export const computeSignatures = {
  load_dxc: [[P],P], unload_dxc: [[P],V], compiler: [[P,P],I], compile: [[P,P,L,P,P,P],I],
  compile_status: [[P],I], compile_errors: [[P],P], compile_output: [[P,P],I],
  blob_data: [[P],P], blob_size: [[P],L], sm6: [[P],I], serialize_root: [[P,U,P],I],
  root: [[P,P,P],I], compute_pso: [[P,P,P,L,P],I], view_heap: [[P,U,P],I], view_stride: [[P],U],
  cpu_base: [[P],L], gpu_base: [[P],L], cbv: [[P,P,U,L],I], srv: [[P,P,U,L],V], uav: [[P,P,U,L],V],
  set_root: [[P,P],V], set_pso: [[P,P],V], set_heap: [[P,P],V], set_table: [[P,L],V],
  dispatch: [[P,U,U,U],V], uav_barrier: [[P,P],V],
};

export function openDXC(dx, path) {
  const module = dx.load_dxc(ptr(Buffer.from(path + '\0', 'utf16le')));
  if (!module) throw new Error(`Cannot load DXC module at ${path}`);
  function object(method, ...args) {
    const slot = new BigUint64Array(1);
    const hr = dx[method](...args, ptr(slot));
    if (hr < 0 || !slot[0]) {
      const error = new Error(`D3D12 ${method} failed: HRESULT 0x${(hr >>> 0).toString(16)}`);
      if ((hr >>> 0) === 0x8007000e) error.code = 'DOE_JS_OUT_OF_MEMORY';
      throw error;
    }
    return Number(slot[0]);
  }
  let compiler;
  try { compiler = object('compiler', module); }
  catch (error) { dx.unload_dxc(module); throw error; }

  function blobBytes(blob) {
    const size = Number(dx.blob_size(blob));
    const address = dx.blob_data(blob);
    if (!size) return new Uint8Array();
    if (!address || !Number.isSafeInteger(size)) throw new Error('Invalid DXC blob');
    return new Uint8Array(toArrayBuffer(address, 0, size));
  }
  function finalize({ hlsl, entryPoint, targetProfile }) {
    const text = new TextEncoder().encode(hlsl);
    const entry = Buffer.from(entryPoint + '\0', 'utf16le');
    const profile = Buffer.from(targetProfile + '\0', 'utf16le');
    const result = object('compile', compiler, ptr(text), BigInt(text.length), ptr(entry), ptr(profile));
    try {
      if (dx.compile_status(result) < 0) {
        const errors = dx.compile_errors(result);
        let diagnostic = 'no diagnostic';
        if (errors) {
          try { diagnostic = new TextDecoder().decode(blobBytes(errors)); }
          finally { dx.release(errors); }
        }
        throw new Error(`DXC cs_6_0: ${diagnostic}`);
      }
      const code = object('compile_output', result);
      try { return blobBytes(code).slice(); }
      finally { dx.release(code); }
    } finally { dx.release(result); }
  }

  return {
    finalize,
    ...(dx.buffer_view && { bufferView(d, b, kind, offset, size, heap, slot) {
      if (dx.buffer_view(d, b, kind, BigInt(offset), size, heap, slot) < 0) throw new Error('Invalid D3D12 buffer view range');
    } }),
    requireShaderModel(device) {
      if (dx.sm6(device) < 0) throw new Error('D3D12 device requires shader model 6.0 for DXC compute');
    },
    createRoot(device, layout) {
      const desc = object('serialize_root', layout.length ? ptr(layout) : null, layout.length / 3);
      try { return object('root', device, desc); }
      finally { dx.release(desc); }
    },
    createPSO: (device, root, dxil) => object('compute_pso', device, root, ptr(dxil), BigInt(dxil.length)),
    createViewHeap: (device, count) => object('view_heap', device, count),
    viewStride: dx.view_stride, cpuBase: dx.cpu_base, gpuBase: dx.gpu_base, srv: dx.srv, uav: dx.uav,
    cbv(d, b, bytes, dest) {
      if (dx.cbv(d, b, bytes, dest) < 0) throw new Error('invalid D3D12 constant-buffer view');
    },
    setRoot: dx.set_root, setPSO: dx.set_pso, setHeap: dx.set_heap, setTable: dx.set_table,
    dispatch: dx.dispatch, uavBarrier: dx.uav_barrier,
    closeDXC() { dx.release(compiler); dx.unload_dxc(module); },
  };
}
