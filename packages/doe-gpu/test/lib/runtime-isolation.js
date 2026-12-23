// Run one WebGPU runtime with the other made unusable, so that no result can
// come from the wrong implementation.
import { spawnSync } from 'node:child_process';

const RUNTIMES = Object.freeze(['c', 'js']);
const DISABLED_PATH = '/runtime-disabled-for-comparison';
const DISABLED = Object.freeze({
  c: { DOE_JS_METAL_ABI: DISABLED_PATH, DOE_JS_METAL_NODE_ABI: DISABLED_PATH, DOE_JS_VULKAN_ABI: DISABLED_PATH,
    DOE_JS_VULKAN_NODE_ABI: DISABLED_PATH, DOE_JS_D3D12_ABI: DISABLED_PATH, DOE_JS_D3D12_NODE_ABI: DISABLED_PATH },
  js: { DOE_WEBGPU_LIB: DISABLED_PATH, DOE_LIB: DISABLED_PATH },
});
const NATIVE_ENTRY = new URL('../../src/native.js', import.meta.url).href;

/** The environment that runs `runtime` and cannot load the other one. */
function environmentFor(runtime) {
  return { ...process.env, ...DISABLED[runtime], DOE_WEBGPU_RUNTIME: runtime };
}

/** The executable of `host`: this process's own when it is that host. */
function hostCommand(host) {
  const current = typeof Bun === 'undefined' ? 'node' : 'bun';
  return host === current ? process.execPath : host;
}

/** Start `runtime` in a process of its own and report what it opened. Throws `describe(child)` when it cannot. */
function requireRuntime(host, runtime, describe) {
  const source = `const doe = await import(${JSON.stringify(NATIVE_ENTRY)});
    const adapter = await doe.create().requestAdapter();
    if (!adapter) throw new Error('no GPU adapter; set DOE_JS_ADAPTER_TYPE=software where only a CPU device exists');
    const { runtime, doeLibraryPath } = doe.providerInfo();
    console.log(JSON.stringify({ runtime, doeLibraryPath, adapter: adapter.info.description || adapter.info.device }));`;
  const args = host === 'bun' ? ['-e', source] : ['--input-type=module', '-e', source];
  const child = spawnSync(hostCommand(host), args, { env: environmentFor(runtime), encoding: 'utf8' });
  if (child.status !== 0) throw new Error(`the ${runtime} runtime does not start on ${host}: ${describe(child)}`);
  return JSON.parse(child.stdout.trim().split('\n').at(-1));
}

export { RUNTIMES, environmentFor, hostCommand, requireRuntime };
