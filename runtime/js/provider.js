import { loadVulkanHost } from './vulkan-host.js';

// Explicit provider selection before device creation; each backend owns its device.
export async function requestRawDevice(options) {
  if (!options || !['metal', 'vulkan', 'd3d12'].includes(options.backend)) {
    throw new TypeError('Select a Doe JS backend: metal, vulkan, or d3d12');
  }
  if (options.backend === 'vulkan') return (await loadVulkanHost()).requestRawDevice(options);
  if (typeof Bun === 'undefined') throw new Error('Metal and D3D12 currently require Bun');
  switch (options.backend) {
    case 'metal':
      return (await import('./bun-metal.js')).requestRawDevice(options);
    case 'd3d12':
      return (await import('./bun-d3d12.js')).requestRawDevice(options);
  }
}

export { createGPU } from './provider-adapter.js';
