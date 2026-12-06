// Node loads the fixed Vulkan Node-API transport. The companion's shared
// JavaScript driver owns the same adapter selection, memory and queue policy.
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { openVulkanBufferDriver } from './vulkan-buffer-driver.js';

export async function requestRawDevice({ abiPath = process.env.DOE_JS_VULKAN_NODE_ABI, adapterType } = {}) {
  if (typeof abiPath !== 'string' || !isAbsolute(abiPath) || !abiPath.endsWith('.node')) {
    throw new TypeError('Supply an absolute Vulkan Node-API .node bridge path');
  }
  const vk = createRequire(import.meta.url)(abiPath).openTransport();
  const driver = openVulkanBufferDriver({
    vk, ptr: array => array, close: () => vk.close_transport(),
    zero: (id, length) => vk.zero_mapping(id, length),
    write: (id, offset, data) => vk.write_mapping(id, offset, data),
    read: (id, offset, length) => vk.read_mapping(id, offset, length),
  }, adapterType);
  try {
    return Object.assign(createBufferDevice(driver, createComputeSurface), { adapterInfo: driver.info });
  } catch (error) { driver.close(); throw error; }
}
