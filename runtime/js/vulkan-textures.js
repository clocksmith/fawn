const h = 'u64',
  p = 'ptr',
  u = 'u32',
  r = 'i32',
  v = 'void';
const GENERAL_LAYOUT = 1,
  COLOR_STAGE = 0x400,
  TRANSFER_STAGE = 0x1000;
const COLOR_WRITE = 0x100,
  TRANSFER_WRITE = 0x1000;
const LOAD = 0,
  CLEAR = 1,
  STORE = 0,
  DISCARD = 1;
const copyArgs = [h, h, h, h, u, u, u, u, u];
export const textureSignatures = {
  render_image: [[h, u, u, u, p], r],
  render_pass: [[h, u, u, u, p], r],
  destroy_render_pass: [[h, h], v],
  framebuffer: [[h, h, h, u, u, p], r],
  destroy_framebuffer: [[h, h], v],
  begin_render: [[h, h, h, u, u, p], v],
  end_render: [[h], v],
  image: [[h, u, u, p], r],
  destroy_image: [[h, h], v],
  image_requirements: [[h, h, p, p], v],
  bind_image: [[h, h, h], r],
  image_view: [[h, h, p], r],
  destroy_view: [[h, h], v],
  sampler: [[h, p], r],
  destroy_sampler: [[h, h], v],
  image_barrier: [[h, h, u, u, u, u, u, u], v],
  clear_color: [[h, h], v],
  buffer_to_image: [copyArgs, v],
  image_to_buffer: [copyArgs, v],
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

  function createTexture(width, height, usage) {
    // The admitted WebGPU bits match Vulkan TRANSFER_SRC/DST, SAMPLED and COLOR_ATTACHMENT.
    // Internal zero initialization also needs TRANSFER_DST.
    const image =
      usage & 16
        ? make('render_image', device, width, height, usage | 2)
        : make('image', device, width, height);
    const texture = { image, width, height, views: [], initialized: false };
    try {
      const size = new BigUint64Array(1),
        bits = new Uint32Array(1);
      vk.image_requirements(device, texture.image, ptr(size), ptr(bits));
      const allowed = (index) => (bits[0] & (1 << index)) !== 0;
      let type = memoryFlags.findIndex((flags, i) => allowed(i) && flags & 1);
      if (type < 0) type = memoryFlags.findIndex((_, i) => allowed(i));
      if (type < 0) throw new Error('No compatible Vulkan image memory type');
      texture.memory = vk.image_allocate
        ? make('image_allocate', device, texture.image, size[0], type)
        : make('allocate', device, size[0], type);
      check(vk.bind_image(device, texture.image, texture.memory), 'vkBindImageMemory');
      return texture;
    } catch (error) {
      releaseTexture(texture);
      throw error;
    }
  }

  function initialize(command, texture, initialized, overwrite = false) {
    if (texture.initialized || initialized.has(texture)) return;
    const dstStage = overwrite ? COLOR_STAGE : TRANSFER_STAGE;
    const dstAccess = overwrite ? COLOR_WRITE : TRANSFER_WRITE;
    vk.image_barrier(command, texture.image, 0, GENERAL_LAYOUT, 1, dstStage, 0, dstAccess);
    if (!overwrite) {
      vk.clear_color(command, texture.image);
      barrier(command);
    }
    initialized.add(texture);
  }

  function recordPass(command, attachment, initialized, framebuffers) {
    const { texture, view, loadOp, storeOp, clearValue } = attachment;
    const clear = loadOp === 'clear';
    const discard = storeOp === 'discard';
    initialize(command, texture, initialized, clear);
    const pass = make(
      'render_pass',
      device,
      clear ? CLEAR : LOAD,
      discard ? DISCARD : STORE,
      GENERAL_LAYOUT,
    );
    const resources = { pass };
    framebuffers.push(resources);
    resources.framebuffer = make('framebuffer', device, pass, view, texture.width, texture.height);
    vk.begin_render(
      command,
      pass,
      resources.framebuffer,
      texture.width,
      texture.height,
      ptr(clearValue),
    );
    vk.end_render(command);
    barrier(command);
    if (discard) {
      // Vulkan permits undefined bytes after DONT_CARE. WebGPU requires zero on subsequent reads.
      vk.clear_color(command, texture.image);
      barrier(command);
    }
  }

  function record(command, copy, initialized) {
    const { texture, buffer, offset, pitch, x, y, width, height, upload } = copy;
    initialize(command, texture, initialized);
    const issue = upload ? vk.buffer_to_image : vk.image_to_buffer;
    issue.call(
      vk,
      command,
      buffer.buffer,
      texture.image,
      BigInt(offset),
      pitch / 4,
      x,
      y,
      width,
      height,
    );
    barrier(command);
  }
  return {
    createTexture,
    releaseTexture,
    record,
    recordPass,
    createView(texture) {
      const view = make('image_view', device, texture.image);
      texture.views.push(view);
      return view;
    },
    createSampler() {
      return make('sampler', device);
    },
    releaseSampler(sampler) {
      vk.destroy_sampler(device, sampler);
    },
  };
}
