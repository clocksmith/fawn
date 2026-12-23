import { loadVulkanHost } from './vulkan-host.js';

// Explicit provider selection before device creation; each backend owns its device.
export async function requestRawDevice(options) {
  if (!options || !['metal', 'vulkan', 'd3d12'].includes(options.backend)) {
    throw new TypeError('Select a Doe JS backend: metal, vulkan, or d3d12');
  }
  if (options.backend === 'vulkan') return (await loadVulkanHost()).requestRawDevice(options);
  if (options.backend === 'd3d12') {
    if (typeof Bun === 'undefined') return (await import('./node-d3d12.js')).requestRawDevice(options);
    return (await import('./bun-d3d12.js')).requestRawDevice(options);
  }
  if (typeof Bun === 'undefined') return (await import('./node-metal.js')).requestRawDevice(options);
  return (await import('./bun-metal.js')).requestRawDevice(options);
}

export { createGPU } from './provider-adapter.js';
