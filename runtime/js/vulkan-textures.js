const h='u64', p='ptr', u='u32', r='i32', v='void';
const copyArgs=[h,h,h,h,u,u,u,u,u];
export const textureSignatures = {
  image:[[h,u,u,p],r], destroy_image:[[h,h],v], image_requirements:[[h,h,p,p],v],
  bind_image:[[h,h,h],r], image_view:[[h,h,p],r], destroy_view:[[h,h],v], sampler:[[h,p],r],
  destroy_sampler:[[h,h],v], image_barrier:[[h,h,u,u,u,u,u,u],v], clear_color:[[h,h],v],
  buffer_to_image:[copyArgs,v], image_to_buffer:[copyArgs,v],
};

export function makeVulkanTextures(vk, device, memoryFlags, ptr, make, check, barrier) {
  function releaseTexture(texture) {
    for (const view of texture.views) vk.destroy_view(device, view);
    vk.destroy_image(device, texture.image);
    if (texture.memory) {
      if (vk.free_image_memory) vk.free_image_memory(device, texture.memory);
      else vk.free(device, texture.memory);
    }
  }

  function createTexture(width, height) {
    const texture = { image: make('image', device, width, height), views: [], initialized: false };
    try {
      const size = new BigUint64Array(1), bits = new Uint32Array(1);
      vk.image_requirements(device, texture.image, ptr(size), ptr(bits));
      const allowed = index => (bits[0] & (1 << index)) !== 0;
      let type = memoryFlags.findIndex((flags, i) => allowed(i) && (flags & 1));
      if (type < 0) type = memoryFlags.findIndex((_, i) => allowed(i));
      if (type < 0) throw new Error('No compatible Vulkan image memory type');
      texture.memory = vk.image_allocate ? make('image_allocate', device, texture.image, size[0], type) : make('allocate', device, size[0], type);
      check(vk.bind_image(device, texture.image, texture.memory), 'vkBindImageMemory');
      return texture;
    } catch (error) { releaseTexture(texture); throw error; }
  }

  function record(command, copy, initialized) {
    const { texture, buffer, offset, pitch, x, y, width, height, upload } = copy;
    if (!texture.initialized && !initialized.has(texture)) {
      // UNDEFINED → GENERAL, then clear every texel before any partial upload or read.
      vk.image_barrier(command, texture.image, 0, 1, 1, 0x1000, 0, 0x1000);
      vk.clear_color(command, texture.image);
      barrier(command);
      initialized.add(texture);
    }
    const issue = upload ? vk.buffer_to_image : vk.image_to_buffer;
    issue.call(vk, command, buffer.buffer, texture.image, BigInt(offset), pitch / 4, x, y, width, height);
    barrier(command);
  }
  return { createTexture, releaseTexture, record,
    createView(texture) { texture.views.push(make('image_view', device, texture.image)); },
    createSampler() { return make('sampler', device); },
    releaseSampler(sampler) { vk.destroy_sampler(device, sampler); },
  };
}
