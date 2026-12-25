// Opens a device on one explicitly chosen adapter, for the parity scripts and
// tests that name their backend. A missing adapter is an error, never a skip.
import assert from 'node:assert/strict';
import { createGPU } from '../provider.js';

process.env.DOE_SHADER_CACHE_DIR ??= ''; // tests do not fill the user's own shader cache

/** `route` is "vulkan-software", "d3d12-hardware" and so on; "metal" has hardware only. */
function hostOptions(route) {
  const [backend, adapterType = 'hardware'] = route.split('-');
  return { backend, adapterType };
}

async function openDevice(options, descriptor) {
  const adapter = await createGPU(options).requestAdapter();
  assert.ok(adapter, `this machine has no ${options.adapterType} ${options.backend} adapter`);
  return adapter.requestDevice(descriptor);
}

/**
 * A GPU for C programs that ask for a software adapter, which Metal does not have.
 * DOE_JS_ADAPTER_TYPE decides which adapter they get instead.
 */
function withOwnAdapter(gpu) {
  return { requestAdapter: ({ powerPreference } = {}) => gpu.requestAdapter({ powerPreference }) };
}

export { hostOptions, openDevice, withOwnAdapter };
