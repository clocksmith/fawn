import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { inspectVulkanAdapter, openVulkanBufferDriver } from './vulkan-buffer-driver.js';

export function bindVulkanTransport(openTransport) {
  return {
    inspectAdapter(options) {
      return inspectVulkanAdapter(openTransport(options), options.adapterType);
    },
    async requestRawDevice(options) {
      const driver = openVulkanBufferDriver(openTransport(options), options.adapterType);
      try {
        return Object.assign(createBufferDevice(driver, createComputeSurface), { adapterInfo: driver.info });
      } catch (error) {
        driver.close();
        throw error;
      }
    },
  };
}

export function loadVulkanHost() {
  if (typeof Deno !== 'undefined' && Deno.version?.deno) return import('./deno-vulkan.js');
  if (typeof Bun !== 'undefined') return import('./bun-vulkan.js');
  if (typeof process !== 'undefined' && process.release?.name === 'node') return import('./node-vulkan.js');
  throw new Error('Select a supported JavaScript Vulkan host');
}
