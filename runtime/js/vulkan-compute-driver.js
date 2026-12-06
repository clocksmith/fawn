import { compileWGSLToSPIRV } from './wgsl-spirv.js';

const h = 'u64', p = 'ptr', n = 'u32', status = 'i32', none = 'void';
export const vulkanComputeSignatures = {
  shader: [[h, p, 'u64', p], status], destroy_shader: [[h, h], none],
  set_layout: [[h, p, n, p], status], destroy_set_layout: [[h, h], none],
  pipeline_layout: [[h, p, n, p], status], destroy_pipeline_layout: [[h, h], none],
  compute_pipeline: [[h, h, p, h, p], status], destroy_pipeline: [[h, h], none],
  descriptor_pool: [[h, n, n, p], status], destroy_descriptor_pool: [[h, h], none],
  sets: [[h, h, p, n, p], status], storage: [[h, h, n, h, 'u64'], none],
  bind_pipeline: [[h, h], none], bind_sets: [[h, h, p, n], none], dispatch: [[h, n, n, n], none],
};

export function makeVulkanComputeDriver(vk, ptr, device, limits, make, check, barrier) {
  function releaseComputePipeline(pipeline) {
    if (pipeline.handle) vk.destroy_pipeline(device, pipeline.handle);
    if (pipeline.layout) vk.destroy_pipeline_layout(device, pipeline.layout);
    for (const set of pipeline.setLayouts) if (set) vk.destroy_set_layout(device, set);
  }

  function createComputePipeline(shader) {
    const { workgroupSize: size, bindings } = shader;
    const setCount = bindings.reduce((count, binding) => Math.max(count, binding.group + 1), 0);
    if (size.some((n, i) => n > limits.threads[i]) || size.reduce((a, b) => a * b, 1) > limits.invocations ||
        bindings.length > limits.bindings || setCount > limits.sets) {
      throw new RangeError('Shader exceeds selected Vulkan device limits');
    }
    const pipeline = { bindings, setLayouts: new BigUint64Array(setCount) };
    const module = make('shader', device, ptr(shader.spirv), BigInt(shader.spirv.byteLength));
    try {
      for (let i = 0; i < setCount; i++) {
        const indices = Uint32Array.from(bindings.filter(b => b.group === i), b => b.binding);
        pipeline.setLayouts[i] = make('set_layout', device, indices.length ? ptr(indices) : null, indices.length);
      }
      pipeline.layout = make('pipeline_layout', device, setCount ? ptr(pipeline.setLayouts) : null, setCount);
      const name = new TextEncoder().encode(shader.entryPoint + '\0');
      pipeline.handle = make('compute_pipeline', device, module, ptr(name), pipeline.layout);
      return pipeline;
    } catch (error) {
      releaseComputePipeline(pipeline);
      throw error;
    } finally { vk.destroy_shader(device, module); }
  }

  function recordDispatch(command, dispatch, pools) {
    const { pipeline, buffers, lengths, counts } = dispatch;
    if (counts.some((count, i) => count > limits.groups[i]) || lengths.some(size => size > limits.range)) {
      throw new RangeError('Dispatch exceeds selected Vulkan device limits');
    }
    const sets = new BigUint64Array(pipeline.setLayouts.length);
    if (sets.length) {
      const pool = make('descriptor_pool', device, sets.length, pipeline.bindings.length);
      pools.push(pool);
      check(vk.sets(device, pool, ptr(pipeline.setLayouts), sets.length, ptr(sets)), 'vkAllocateDescriptorSets');
      for (const { group, binding, index } of pipeline.bindings) {
        vk.storage(device, sets[group], binding, buffers[index].buffer, BigInt(lengths[index]));
      }
    }
    vk.bind_pipeline(command, pipeline.handle);
    if (sets.length) vk.bind_sets(command, pipeline.layout, ptr(sets), sets.length);
    vk.dispatch(command, ...counts);
    barrier(command);
  }
  return { compileShader: compileWGSLToSPIRV, createComputePipeline, releaseComputePipeline, recordDispatch };
}
