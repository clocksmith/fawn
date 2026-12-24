// Samplers. Equal ones share one Vulkan object, because devices allow as few as 4,000 of them.
import { DEVICE_TYPE, KIND } from './vulkan-constants.js';
import { ADDRESS_MODE, COMPARE, FILTER } from './vulkan-names.js';

const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

function bitsOf(value) {
  floatValue[0] = value;
  return floatBits[0];
}

class VulkanSamplers {
  constructor(queue, adapter) {
    this.queue = queue;
    this.maxAnisotropy = adapter.features.has('samplerAnisotropy') ? adapter.native.anisotropy : 1;
    // Mesa's software rasterizer grows its sampler table without a lock (llvmpipe_register_sampler, seen in 26.0.3).
    // A draw running at that moment reads freed memory: it samples with the wrong sampler, or the process crashes.
    this.createsOnlyWhenIdle = adapter.type === DEVICE_TYPE.CPU;
    this.shared = new Map(); // state words as text -> { slot, key, users }
  }

  create({
    addressModeU,
    addressModeV,
    addressModeW,
    magFilter,
    minFilter,
    mipmapFilter,
    lodMinClamp,
    lodMaxClamp,
    compare,
    maxAnisotropy,
  }) {
    const anisotropy =
      maxAnisotropy > 1 && this.maxAnisotropy > 1 ? Math.min(maxAnisotropy, this.maxAnisotropy) : 0;
    const words = Uint32Array.of(
      FILTER[magFilter],
      FILTER[minFilter],
      FILTER[mipmapFilter],
      ADDRESS_MODE[addressModeU],
      ADDRESS_MODE[addressModeV],
      ADDRESS_MODE[addressModeW],
      compare ? 1 : 0,
      COMPARE[compare ?? 'never'],
      bitsOf(anisotropy),
      bitsOf(lodMinClamp),
      bitsOf(lodMaxClamp)
    );
    const key = words.join();
    let sampler = this.shared.get(key);
    if (sampler === undefined) {
      if (this.createsOnlyWhenIdle) this.queue.finish();
      sampler = { slot: this.queue.objects.create(KIND.SAMPLER, words), key, users: 0 };
      this.shared.set(key, sampler);
    }
    sampler.users++;
    return sampler;
  }

  release(sampler) {
    if (--sampler.users) return;
    this.shared.delete(sampler.key);
    this.queue.retire(sampler.slot);
  }
}

export { VulkanSamplers };
