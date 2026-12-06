// Explicit provider selection before device creation; each backend owns its device.
export async function requestRawDevice(options) {
  if (!options || !['metal', 'vulkan', 'd3d12'].includes(options.backend)) {
    throw new TypeError('Select a Doe JS backend: metal, vulkan, or d3d12');
  }
  if (typeof Bun === 'undefined') {
    if (options.backend === 'vulkan' && typeof process !== 'undefined' && process.release?.name === 'node') {
      return (await import('./node-vulkan.js')).requestRawDevice(options);
    }
    throw new Error('Doe JS supports Vulkan on Node and Vulkan, Metal, or D3D12 on Bun');
  }
  switch (options.backend) {
    case 'metal':
      return (await import('./bun-metal.js')).requestRawDevice(options);
    case 'vulkan':
      return (await import('./bun-vulkan.js')).requestRawDevice(options);
    case 'd3d12':
      return (await import('./bun-d3d12.js')).requestRawDevice(options);
  }
}
