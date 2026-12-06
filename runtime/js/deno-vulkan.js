// Deno retains typed arrays during each synchronous call and gates the library with --allow-ffi.
import { isAbsolute } from 'node:path';
import { vulkanSignatures } from './vulkan-buffer-driver.js';
import { bindVulkanTransport } from './vulkan-host.js';

export function openTransport({ abiPath = Deno.env.get('DOE_JS_VULKAN_ABI') }) {
  if (typeof abiPath !== 'string' || !isAbsolute(abiPath)) throw new TypeError('Supply an absolute Vulkan ABI path');
  const entries = Object.entries(vulkanSignatures).map(([name, [args, returns]]) => [
    'doe_vk_' + name, { parameters: args.map(type => type === 'ptr' ? 'buffer' : type), result: returns },
  ]);
  const copied = { parameters: ['u64', 'usize', 'usize', 'buffer', 'usize'], result: 'i32' };
  const library = Deno.dlopen(abiPath, {
    ...Object.fromEntries(entries), doe_vk_mapped_read: copied, doe_vk_mapped_write: copied,
  });
  const vk = Object.fromEntries(Object.keys(vulkanSignatures).map(name => [name, library.symbols['doe_vk_' + name]]));
  const cleared = new Uint8Array(65536);
  function write(mapping, capacity, offset, data) {
    if (!library.symbols.doe_vk_mapped_write(mapping, BigInt(capacity), BigInt(offset), data, BigInt(data.byteLength))) {
      throw new RangeError('Write exceeds Vulkan mapping');
    }
  }
  return {
    supportsIndexedIndirect: true,
    vk, ptr: array => array, close: () => library.close(),
    zero(mapping, length) {
      for (let offset = 0; offset < length; offset += cleared.length) {
        write(mapping, length, offset, cleared.subarray(0, Math.min(cleared.length, length - offset)));
      }
    },
    write(mapping, offset, data, capacity) { write(mapping, capacity, offset, data); },
    read(mapping, offset, length, capacity) {
      const data = new Uint8Array(length);
      if (!library.symbols.doe_vk_mapped_read(mapping, BigInt(capacity), BigInt(offset), data, BigInt(length))) {
        throw new RangeError('Read exceeds Vulkan mapping');
      }
      return data;
    },
  };
}

export const { inspectAdapter, requestRawDevice } = bindVulkanTransport(openTransport);
