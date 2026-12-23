// The host module and thin native ABI library for each backend and JavaScript host.
//
// A build is named by the digest of the sources it was compiled from, so a
// library left over from older sources is never loaded: it is simply not found.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const BUILD_COMMAND = `node ${join(PACKAGE_DIRECTORY, 'build-host-library.js')}`;
const DIGEST_LENGTH = 16;
const PLATFORM_BACKENDS = Object.freeze({ darwin: 'metal', linux: 'vulkan', win32: 'd3d12' });
const SHARED_EXTENSION = Object.freeze({ darwin: 'dylib', linux: 'so', win32: 'dll' });

// `module` is the JavaScript side of the binding, `variable` names an explicit
// path that replaces the package's own build, `sources` selects every ABI file
// in the library and `entry` the one compiled last. A binding whose module or
// entry source is absent does not exist on that host yet.
const HOST_LIBRARIES = Object.freeze({
  metal: Object.freeze({
    bun: Object.freeze({ module: 'bun-metal.js', variable: 'DOE_JS_METAL_ABI', sources: /^metal-.*abi\.(m|h)$/, entry: /^metal-abi\.m$/ }),
    node: Object.freeze({ module: 'node-metal.js', variable: 'DOE_JS_METAL_NODE_ABI', addon: true,
      sources: /^(node-)?metal-.*abi\.(c|cpp|h|m|mm)$/, entry: /^node-metal-abi\.(cpp|m|mm)$/ }),
  }),
  vulkan: Object.freeze({
    bun: Object.freeze({ module: 'bun-vulkan.js', variable: 'DOE_JS_VULKAN_ABI', sources: /^vulkan-.*abi\.(c|h)$/, entry: /^vulkan-abi\.c$/ }),
    deno: Object.freeze({ module: 'deno-vulkan.js', variable: 'DOE_JS_VULKAN_ABI', sources: /^vulkan-.*abi\.(c|h)$/, entry: /^vulkan-abi\.c$/,
      sharedWith: 'bun' }),
    node: Object.freeze({ module: 'node-vulkan.js', variable: 'DOE_JS_VULKAN_NODE_ABI', addon: true,
      sources: /^(node-)?vulkan-.*abi\.(c|cpp|h)$/, entry: /^node-vulkan-abi\.cpp$/ }),
  }),
  d3d12: Object.freeze({
    bun: Object.freeze({ module: 'bun-d3d12.js', variable: 'DOE_JS_D3D12_ABI', sources: /^d3d12-.*abi\.(cpp|h)$/, entry: /^d3d12-abi\.cpp$/ }),
    node: Object.freeze({ module: 'node-d3d12.js', variable: 'DOE_JS_D3D12_NODE_ABI', addon: true,
      sources: /^(node-)?d3d12-.*abi\.(cpp|h)$/, entry: /^node-d3d12-abi\.cpp$/ }),
  }),
});

function hostError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** The JavaScript host running this process: "bun", "deno" or "node". */
function currentHost() {
  if (typeof Bun !== 'undefined') return 'bun';
  if (typeof Deno !== 'undefined' && Deno.version?.deno) return 'deno';
  return 'node';
}

/** The backend this platform's GPUs are normally driven through. */
function platformBackend(platform = process.platform) {
  const backend = PLATFORM_BACKENDS[platform];
  if (!backend) throw hostError('DOE_JS_UNSUPPORTED_HOST', `Doe JS has no backend for ${platform}`);
  return backend;
}

function hostLibrary(backend, host) {
  const hosts = HOST_LIBRARIES[backend];
  if (!hosts) {
    throw hostError('DOE_JS_UNSUPPORTED_HOST',
      `Unknown Doe JS backend ${JSON.stringify(backend)}; select ${Object.keys(HOST_LIBRARIES).join(', ')}`);
  }
  const names = readdirSync(PACKAGE_DIRECTORY);
  const entryOf = name => names.includes(hosts[name]?.module) && names.find(file => hosts[name].entry.test(file));
  if (!entryOf(host)) {
    throw hostError('DOE_JS_UNSUPPORTED_HOST',
      `Doe JS has no ${backend} binding for ${host} yet; ${backend} runs on ${Object.keys(hosts).filter(entryOf).join(', ')}`);
  }
  return { ...hosts[host], entry: entryOf(host), sources: names.filter(name => hosts[host].sources.test(name)).sort() };
}

/** Where the build of the current sources belongs, whether or not it exists. */
function builtLibraryPath(backend, host) {
  const library = hostLibrary(backend, host);
  const digest = createHash('sha256');
  for (const name of library.sources) {
    digest.update(name).update('\0').update(readFileSync(join(PACKAGE_DIRECTORY, name))).update('\0');
  }
  const extension = library.addon ? 'node' : SHARED_EXTENSION[process.platform];
  const file = `doe-js-${backend}-${library.sharedWith ?? host}-${digest.digest('hex').slice(0, DIGEST_LENGTH)}.${extension}`;
  return join(PACKAGE_DIRECTORY, 'build', `${process.platform}-${process.arch}`, file);
}

/**
 * The absolute path of the ABI library for one backend and host. An explicit
 * path (the argument, then the environment) is used or refused, never replaced.
 */
function resolveHostLibrary({ backend = platformBackend(), host = currentHost(), abiPath } = {}) {
  const library = hostLibrary(backend, host);
  const explicit = abiPath ?? process.env[library.variable];
  if (explicit) {
    if (!isAbsolute(explicit) || !existsSync(explicit)) {
      throw hostError('DOE_JS_LIBRARY_MISSING',
        `The selected Doe JS ${backend} library must be an existing absolute path: ${explicit}`);
    }
    return explicit;
  }
  const path = builtLibraryPath(backend, host);
  if (!existsSync(path)) {
    throw hostError('DOE_JS_LIBRARY_MISSING',
      `The Doe JS ${backend} library for ${host} is not built for these sources. Build it with: ${BUILD_COMMAND}`);
  }
  return path;
}

export {
  HOST_LIBRARIES,
  PACKAGE_DIRECTORY,
  builtLibraryPath,
  currentHost,
  hostLibrary,
  platformBackend,
  resolveHostLibrary,
};
