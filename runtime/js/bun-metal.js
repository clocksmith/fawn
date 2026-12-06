// Explicit opt-in Bun entry; the ABI and its device belong to this request.
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { openMetalBufferDriver } from './metal-buffer-driver.js';

export async function requestRawDevice({ abiPath = process.env.DOE_JS_METAL_ABI } = {}) {
  if (!abiPath) throw new TypeError('Supply abiPath or set DOE_JS_METAL_ABI');
  const driver = openMetalBufferDriver(abiPath);
  try { return createBufferDevice(driver, createComputeSurface); }
  catch (error) { driver.close(); throw error; }
}

export { requestRawDevice as requestBufferDevice };
