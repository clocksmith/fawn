// Explicit opt-in Bun entry; the ABI and its device belong to this request.
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { openMetalBufferDriver } from './metal-buffer-driver.js';

export function inspectAdapter({ abiPath = process.env.DOE_JS_METAL_ABI } = {}) {
  if (!abiPath) throw new TypeError('Supply abiPath or set DOE_JS_METAL_ABI');
  const driver = openMetalBufferDriver(abiPath);
  try { return driver.adapterInfo; }
  finally { driver.close(); }
}

export async function requestRawDevice({ abiPath = process.env.DOE_JS_METAL_ABI } = {}) {
  if (!abiPath) throw new TypeError('Supply abiPath or set DOE_JS_METAL_ABI');
  const driver = openMetalBufferDriver(abiPath);
  try { return Object.assign(createBufferDevice(driver, createComputeSurface), { adapterInfo: driver.adapterInfo }); }
  catch (error) { driver.close(); throw error; }
}

export { requestRawDevice as requestBufferDevice };
