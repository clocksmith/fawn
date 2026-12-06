// The WGSL frontend gives D3D12 the exact register, register space and access for each structured view.
import { compileWGSLToHLSL } from './wgsl-hlsl.js';

export function makeD3D12Compute(api, device) {
  const stride = api.viewStride(device);
  if (!stride) throw new Error('D3D12 returned no descriptor increment');
  function createComputePipeline(shader) {
    const dxil = api.finalize(shader);
    const kinds = shader.bindings.map(b => b.bufferType === 'uniform' ? 2 : Number(b.access === 'read_write'));
    const layout = Uint32Array.from(shader.bindings.flatMap((b, i) => [b.group, b.binding, kinds[i]]));
    const root = api.createRoot(device, layout);
    try {
      const pso = api.createPSO(device, root, dxil);
      return { root, pso, kinds };
    } catch (error) { api.release(root); throw error; }
  }

  function record(list, dispatch, transition, heaps) {
    const { pipeline, buffers, lengths, offsets = [], counts } = dispatch;
    api.setRoot(list, pipeline.root);
    api.setPSO(list, pipeline.pso);
    if (buffers.length) {
      const heap = api.createViewHeap(device, buffers.length);
      heaps.push(heap);
      const states = new Map();
      for (const [i, buffer] of buffers.entries()) {
        const state = [0x40, 0x8, 0x1][pipeline.kinds[i]]; // SRV, UAV or CONSTANT_BUFFER.
        states.set(buffer, (states.get(buffer) ?? 0) | state);
      }
      for (const [buffer, state] of states) transition(buffer, state);
      const base = api.bufferView ? 0n : BigInt(api.cpuBase(heap));
      for (let i = 0; i < buffers.length; i++) {
        const kind = pipeline.kinds[i];
        const buffer = buffers[i];
        const offset = offsets[i] ?? 0;
        const bytes = kind === 2 ? Math.ceil(lengths[i] / 256) * 256 : lengths[i];
        if (api.bufferView) {
          api.bufferView(device, buffer, kind, offset, bytes, heap, i);
          continue;
        }
        if (offset) throw new Error('This D3D12 binding does not support nonzero buffer offsets');
        const dest = base + BigInt(i * stride);
        const words = Math.floor(lengths[i] / 4);
        if (kind === 2) api.cbv(device, buffer, bytes, dest);
        else if (kind === 1) api.uav(device, buffer, words, dest);
        else api.srv(device, buffer, words, dest);
      }
      api.setHeap(list, heap);
      api.setTable(list, api.gpuBase(heap));
    }
    api.dispatch(list, ...counts);
    for (let i = 0; i < buffers.length; i++) {
      if (pipeline.kinds[i] === 1) api.uavBarrier(list, buffers[i]);
    }
  }
  return {
    compileShader: compileWGSLToHLSL, createComputePipeline, record,
    releaseComputePipeline({ root, pso }) { api.release(pso); api.release(root); },
  };
}
