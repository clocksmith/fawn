import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { invalid } from './vulkan-textures.js';

const h = 'u64', p = 'ptr', n = 'u32', status = 'i32', none = 'void';
export const vulkanComputeSignatures = {
  shader: [[h, p, 'u64', p], status], destroy_shader: [[h, h], none],
  set_layout: [[h, p, n, p], status], destroy_set_layout: [[h, h], none],
  pipeline_layout: [[h, p, n, p], status], destroy_pipeline_layout: [[h, h], none],
  compute_pipeline: [[h, h, p, h, p], status], destroy_pipeline: [[h, h], none],
  descriptor_pool: [[h, n, p, n, p], status], destroy_descriptor_pool: [[h, h], none],
  sets: [[h, h, p, n, p], status], write_buffer: [[h, h, n, n, h, 'u64', 'u64'], none],
  bind_pipeline: [[h, n, h], none], bind_sets: [[h, n, h, n, p, n, p, n], none], dispatch: [[h, n, n, n], none],
};
const COMPUTE = 1, UNIFORM_BUFFER = 6, STORAGE_BUFFER = 7, COMPUTE_STAGE = 0x20;

export function makeVulkanComputeDriver({ vk, ptr, device, limits, make, check, barrier, lifetime, textures }) {
  const { own, acquire, releaseHold, retire } = lifetime;
  function destroy(pipeline) {
    if (pipeline.handle) vk.destroy_pipeline(device, pipeline.handle);
    if (pipeline.explicit) releaseHold(pipeline.explicit);
    else {
      if (pipeline.layout) vk.destroy_pipeline_layout(device, pipeline.layout);
      for (const set of pipeline.setLayouts) if (set) vk.destroy_set_layout(device, set);
    }
  }

  // shader: { spirv, entryPoint, workgroupSize, bindings } from the WGSL compiler, or
  // prebuilt SPIR-V with an explicit driver pipeline layout in shader.layout.
  function createComputePipeline(shader) {
    const { workgroupSize: size, bindings = [], layout: explicit } = shader;
    const uniforms = bindings.filter(b => b.bufferType === 'uniform').length;
    const setCount = explicit ? explicit.groups.length
      : bindings.reduce((count, binding) => Math.max(count, binding.group + 1), 0);
    if (size.some((value, i) => value > limits.threads[i]) || size.reduce((a, b) => a * b, 1) > limits.invocations ||
        bindings.length - uniforms > limits.bindings || uniforms > 12 || setCount > limits.sets) {
      throw new RangeError('Shader exceeds selected Vulkan device limits');
    }
    const pipeline = { bindings, setLayouts: new BigUint64Array(explicit ? 0 : setCount), explicit };
    const module = make('shader', device, ptr(shader.spirv), BigInt(shader.spirv.byteLength));
    try {
      if (explicit) pipeline.layout = explicit.handle;
      else {
        for (let i = 0; i < setCount; i++) {
          const words = Uint32Array.from(bindings.filter(b => b.group === i)
            .flatMap(b => [b.binding, b.bufferType === 'uniform' ? UNIFORM_BUFFER : STORAGE_BUFFER, COMPUTE_STAGE]));
          pipeline.setLayouts[i] = make('set_layout', device, words.length ? ptr(words) : null, words.length / 3);
        }
        pipeline.layout = make('pipeline_layout', device, setCount ? ptr(pipeline.setLayouts) : null, setCount);
      }
      const name = new TextEncoder().encode(shader.entryPoint + '\0');
      pipeline.handle = make('compute_pipeline', device, module, ptr(name), pipeline.layout);
      if (explicit) acquire(explicit);
      return own(pipeline, () => destroy(pipeline));
    } catch (error) {
      pipeline.explicit = undefined;
      if (explicit) pipeline.layout = undefined;
      destroy(pipeline);
      throw error;
    } finally { vk.destroy_shader(device, module); }
  }

  // dispatch: { pipeline, counts } with legacy { buffers, lengths } storage bindings, or
  // groups: [{ group, offsets }] indexed by bind group slot for explicit layouts.
  function recordDispatch(command, dispatch, pools, used, initialized) {
    const { pipeline, buffers, lengths, offsets = [], counts, groups } = dispatch;
    if (counts.some((count, i) => count > limits.groups[i]) || (lengths ?? []).some((size, i) => size > (pipeline.bindings[i]?.bufferType === 'uniform' ? limits.uniformRange : limits.range))) {
      throw new RangeError('Dispatch exceeds selected Vulkan device limits');
    }
    used.add(pipeline);
    if (pipeline.explicit) {
      // Initialize bound textures before binding; their transitions are outside the dispatch.
      for (const bound of groups ?? []) {
        for (const texture of bound?.group?.textures ?? []) textures.initialize(command, texture, initialized);
      }
    }
    vk.bind_pipeline(command, COMPUTE, pipeline.handle);
    if (pipeline.explicit) {
      for (const [slot, layout] of pipeline.explicit.groups.entries()) {
        if (!layout) continue;
        const bound = groups?.[slot];
        if (!bound?.group || (bound.group.layout !== layout && bound.group.layout.signature !== layout.signature)) {
          invalid('dispatch.bindGroup', `bind group ${slot} is missing or incompatible`);
        }
        const offsets = Uint32Array.from(bound.offsets ?? []);
        if (offsets.length !== bound.group.dynamic.length) {
          invalid('dispatch.bindGroup', 'dynamic offset count differs');
        }
        bound.group.dynamic.forEach(({ buffer, offset, size }, i) => {
          if (offsets[i] % 256 || offset + offsets[i] + size > buffer.capacity) {
            invalid('dispatch.bindGroup', 'dynamic offset exceeds buffer');
          }
        });
        used.add(bound.group);
        vk.bind_sets(command, COMPUTE, pipeline.layout, slot, ptr(BigUint64Array.of(bound.group.set)), 1,
          offsets.length ? ptr(offsets) : null, offsets.length);
      }
    } else if (pipeline.setLayouts.length) {
      const sets = new BigUint64Array(pipeline.setLayouts.length);
      const uniforms = pipeline.bindings.filter(b => b.bufferType === 'uniform').length;
      const sizes = [];
      if (uniforms) sizes.push(UNIFORM_BUFFER, uniforms);
      if (uniforms < pipeline.bindings.length) sizes.push(STORAGE_BUFFER, pipeline.bindings.length - uniforms);
      const pool = make('descriptor_pool', device, sets.length, ptr(Uint32Array.from(sizes)), sizes.length / 2);
      pools.push(pool);
      check(vk.sets(device, pool, ptr(pipeline.setLayouts), sets.length, ptr(sets)), 'vkAllocateDescriptorSets');
      for (const { group, binding, index, bufferType } of pipeline.bindings) {
        const offset = offsets[index] ?? 0;
        const size = lengths[index];
        if (!Number.isSafeInteger(offset) || offset < 0 || offset % 256 || !Number.isSafeInteger(size) ||
            size <= 0 || size > buffers[index].capacity - offset) invalid('dispatch.bindings', 'invalid Vulkan descriptor range');
        used.add(buffers[index]);
        vk.write_buffer(device, sets[group], binding, bufferType === 'uniform' ? UNIFORM_BUFFER : STORAGE_BUFFER, buffers[index].buffer, BigInt(offset),
          BigInt(size));
      }
      vk.bind_sets(command, COMPUTE, pipeline.layout, 0, ptr(sets), sets.length, null, 0);
    }
    vk.dispatch(command, ...counts);
    barrier(command);
  }
  return { compileShader: compileWGSLToSPIRV, createComputePipeline, releaseComputePipeline: retire, recordDispatch };
}
