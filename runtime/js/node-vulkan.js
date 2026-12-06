// Node loads the fixed Vulkan Node-API transport. The companion's shared
// JavaScript driver owns the same adapter selection, memory and queue policy.
import { createRequire } from 'node:module';
import { isAbsolute } from 'node:path';
import { bindVulkanTransport } from './vulkan-host.js';

export function openTransport({ abiPath = process.env.DOE_JS_VULKAN_NODE_ABI } = {}) {
  if (typeof abiPath !== 'string' || !isAbsolute(abiPath) || !abiPath.endsWith('.node')) {
    throw new TypeError('Supply an absolute Vulkan Node-API .node bridge path');
  }
  const vk = createRequire(import.meta.url)(abiPath).openTransport();
  return {
    vk, ptr: array => array, close: () => vk.close_transport(),
    zero: (id, length) => vk.zero_mapping(id, length),
    write: (id, offset, data) => vk.write_mapping(id, offset, data),
    read: (id, offset, length) => vk.read_mapping(id, offset, length),
  };
}

export const { inspectAdapter, requestRawDevice } = bindVulkanTransport(openTransport);
