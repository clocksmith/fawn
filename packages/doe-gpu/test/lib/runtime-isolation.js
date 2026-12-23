// Run one WebGPU runtime with the other made unusable, so that no result can
// come from the wrong implementation.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUNTIMES = Object.freeze(['c', 'js']);
const DISABLED_PATH = '/runtime-disabled-for-comparison';
const DISABLED = Object.freeze({
  c: { DOE_JS_METAL_ABI: DISABLED_PATH, DOE_JS_METAL_NODE_ABI: DISABLED_PATH, DOE_JS_VULKAN_ABI: DISABLED_PATH,
    DOE_JS_VULKAN_NODE_ABI: DISABLED_PATH, DOE_JS_D3D12_ABI: DISABLED_PATH, DOE_JS_D3D12_NODE_ABI: DISABLED_PATH },
  js: { DOE_WEBGPU_LIB: DISABLED_PATH, DOE_LIB: DISABLED_PATH },
});
const DIGEST_LENGTH = 12;
const NATIVE_ENTRY = new URL('../../src/native.js', import.meta.url).href;

/** The environment that runs `runtime` and cannot load the other one. */
function environmentFor(runtime) {
  // Deno colours its errors even in a pipe, which hides them from the patterns that read them.
  return { ...process.env, ...DISABLED[runtime], DOE_WEBGPU_RUNTIME: runtime, NO_COLOR: '1' };
}

// How each host runs a module given as text.
const EVALUATE = Object.freeze({
  node: ['--input-type=module', '-e'], bun: ['-e'], deno: ['eval'],
});

/** The executable of `host`: this process's own when it is that host. */
function hostCommand(host) {
  const current = typeof Bun === 'undefined' ? 'node' : 'bun';
  return host === current ? process.execPath : host;
}

/** The commit a staged C library records beside itself, or null. */
function stagedCommit(libraryPath) {
  const manifest = join(dirname(realpathSync(libraryPath)), '..', 'MANIFEST.json');
  return existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).source_commit ?? null : null;
}

/** The commit of this checkout, "+" when it has changes, or null outside one. A copy names it in DOE_SOURCE_COMMIT. */
function checkoutCommit() {
  if (process.env.DOE_SOURCE_COMMIT) return process.env.DOE_SOURCE_COMMIT;
  const cwd = dirname(fileURLToPath(import.meta.url));
  const git = (...args) => spawnSync('git', args, { cwd, encoding: 'utf8' });
  const head = git('rev-parse', 'HEAD');
  if (head.status !== 0) return null;
  const changed = git('status', '--porcelain', '--untracked-files=no').stdout.trim();
  return `${head.stdout.trim()}${changed ? '+' : ''}`;
}

/** What ran: results are shared, so a library is named by its content and commit, never by its local path. */
function describeRuntime({ runtime, adapter, doeLibraryPath }) {
  const digest = createHash('sha256').update(readFileSync(doeLibraryPath)).digest('hex').slice(0, DIGEST_LENGTH);
  const commit = runtime === 'c' ? stagedCommit(doeLibraryPath) : checkoutCommit();
  return { runtime, adapter, library: basename(doeLibraryPath), digest, commit };
}

/** One heading line for a result. */
function runtimeHeading({ runtime, adapter, library, digest, commit }) {
  return `${runtime}: ${adapter}; ${library}, sha256 ${digest}, source commit ${commit ?? 'not recorded'}`;
}

/** Start `runtime` in a process of its own and report what it opened. Throws `describe(child)` when it cannot. */
function requireRuntime(host, runtime, describe) {
  const source = `const doe = await import(${JSON.stringify(NATIVE_ENTRY)});
    const adapter = await doe.create().requestAdapter();
    if (!adapter) throw new Error('no GPU adapter; set DOE_JS_ADAPTER_TYPE=software where only a CPU device exists');
    const { runtime, doeLibraryPath } = doe.providerInfo();
    console.log(JSON.stringify({ runtime, doeLibraryPath, adapter: adapter.info.description || adapter.info.device }));`;
  const child = spawnSync(hostCommand(host), [...EVALUATE[host], source], { env: environmentFor(runtime), encoding: 'utf8' });
  if (child.status !== 0) throw new Error(`the ${runtime} runtime does not start on ${host}: ${describe(child)}`);
  return describeRuntime(JSON.parse(child.stdout.trim().split('\n').at(-1)));
}

export { RUNTIMES, environmentFor, hostCommand, requireRuntime, runtimeHeading };
