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
    const { pipeline, buffers, lengths, counts } = dispatch;
    api.setRoot(list, pipeline.root);
    api.setPSO(list, pipeline.pso);
    if (buffers.length) {
      const heap = api.createViewHeap(device, buffers.length);
      heaps.push(heap);
      const base = BigInt(api.cpuBase(heap));
      for (let i = 0; i < buffers.length; i++) {
        const kind = pipeline.kinds[i];
        const buffer = buffers[i];
        transition(buffer, [0x40, 0x8, 0x1][kind]); // NON_PIXEL_SHADER_RESOURCE, UNORDERED_ACCESS, CONSTANT_BUFFER.
        const dest = base + BigInt(i * stride);
        const words = Math.floor(lengths[i] / 4);
        if (kind === 2) api.cbv(device, buffer, Math.ceil(lengths[i] / 256) * 256, dest);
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
