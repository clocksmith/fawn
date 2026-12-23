// Metal on Node. openAdapter is the host module entry of DRIVER.md. The other two serve the first frontend.
import { createBufferDevice } from './buffer-device.js';
import { createComputeSurface } from './compute-device.js';
import { openAdapter } from './metal-adapter.js';
import { createLegacyDriver, legacyInfo } from './metal-legacy-driver.js';

function selectAdapter(options) {
  const adapter = openAdapter(options);
  if (!adapter) throw new Error('No supported Metal GPU is available');
  return adapter;
}

function inspectAdapter(options) {
  const adapter = selectAdapter(options);
  adapter.close();
  return legacyInfo(adapter);
}

function openLegacyDriver(options) {
  const adapter = selectAdapter(options);
  return createLegacyDriver(adapter, adapter.openDevice({ features: new Set(), limits: adapter.limits, onLost() {} }));
}

async function requestRawDevice(options) {
  const legacy = openLegacyDriver(options);
  try {
    return Object.assign(createBufferDevice(legacy, createComputeSurface), { adapterInfo: legacy.adapterInfo });
  } catch (error) {
    await legacy.close();
    throw error;
  }
}

export { inspectAdapter, openAdapter, openLegacyDriver, requestRawDevice };
