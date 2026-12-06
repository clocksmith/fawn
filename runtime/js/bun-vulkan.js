import { dlopen, ptr, toArrayBuffer } from 'bun:ffi';
import { isAbsolute } from 'node:path';
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { openVulkanBufferDriver, vulkanSignatures } from './vulkan-buffer-driver.js';

export async function requestRawDevice({ abiPath = process.env.DOE_JS_VULKAN_ABI, adapterType } = {}) {
  if (typeof abiPath !== 'string' || !isAbsolute(abiPath)) throw new TypeError('Supply an absolute Vulkan ABI path');
  const signatures = Object.fromEntries(Object.entries(vulkanSignatures).map(([name, [args, returns]]) =>
    ['doe_vk_' + name, { args, returns }]));
  const lib = dlopen(abiPath, signatures);
  const vk = Object.fromEntries(Object.keys(vulkanSignatures).map(name => [name, lib.symbols['doe_vk_' + name]]));
  function view(address, offset, length) {
    const pointer = Number(address);
    if (!Number.isSafeInteger(pointer)) throw new Error('Mapped address is outside Bun pointer range');
    return length ? new Uint8Array(toArrayBuffer(pointer, offset, length)) : new Uint8Array();
  }
  const driver = openVulkanBufferDriver({
    vk, ptr, close: () => lib.close(),
    zero(mapping, length) { view(mapping, 0, length).fill(0); },
    write(mapping, offset, data) { view(mapping, offset, data.byteLength).set(data); },
    read(mapping, offset, length) { return view(mapping, offset, length).slice(); },
  }, adapterType);
  try {
    return Object.assign(createBufferDevice(driver, createComputeSurface), { adapterInfo: driver.info });
  } catch (error) { driver.close(); throw error; }
}
