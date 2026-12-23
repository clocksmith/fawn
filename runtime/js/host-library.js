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
// in the library and `entry` the one compiled last. Without its entry source a
// library cannot be built; without its module a backend cannot run on the host.
// `contract` marks a module that exports openAdapter() of DRIVER.md, and
// `sharedWith` names the host whose library this one loads.
const HOST_LIBRARIES = Object.freeze({
  // One Metal addon serves every host. The sources left out are of the older library that bun-metal.js opens.
  metal: Object.freeze({
    bun: Object.freeze({ module: 'node-metal.js', contract: true, sharedWith: 'node' }),
    deno: Object.freeze({ module: 'node-metal.js', contract: true, sharedWith: 'node' }),
    node: Object.freeze({ module: 'node-metal.js', contract: true, variable: 'DOE_JS_METAL_NODE_ABI', addon: true, entry: /^node-metal-abi\.cpp$/,
      sources: /^(?!metal-(?:compute-|texture-)?abi\.m$)(?:node-transport-abi\.h|(?:node-)?metal-.*abi\.(?:cpp|h|m))$/ }),
  }),
  // One Vulkan addon serves every host.
  vulkan: Object.freeze({
    bun: Object.freeze({ module: 'node-vulkan.js', contract: true, sharedWith: 'node' }),
    deno: Object.freeze({ module: 'node-vulkan.js', contract: true, sharedWith: 'node' }),
    node: Object.freeze({ module: 'node-vulkan.js', contract: true, variable: 'DOE_JS_VULKAN_NODE_ABI', addon: true,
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

function unsupportedHost(backend, host, hosts, detail, isSupported) {
  return hostError('DOE_JS_UNSUPPORTED_HOST',
    `Doe JS cannot run ${backend} on ${host} yet: ${detail}. ${backend} runs on ${hosts.filter(isSupported).join(', ')}.`);
}

/** The library of one backend and host, with its source files resolved. */
function hostLibrary(backend, host) {
  const hosts = HOST_LIBRARIES[backend];
  if (!hosts) {
    throw hostError('DOE_JS_UNSUPPORTED_HOST',
      `Unknown Doe JS backend ${JSON.stringify(backend)}; select ${Object.keys(HOST_LIBRARIES).join(', ')}`);
  }
  const names = readdirSync(PACKAGE_DIRECTORY);
  const libraryOf = name => hosts[hosts[name]?.sharedWith ?? name];
  const entryOf = name => names.find(file => libraryOf(name)?.entry.test(file));
  if (!entryOf(host)) throw unsupportedHost(backend, host, Object.keys(hosts), 'it has no native binding there', entryOf);
  const library = libraryOf(host);
  return { ...library, ...hosts[host], entry: entryOf(host), sources: names.filter(name => library.sources.test(name)).sort() };
}

/** The file name of the module that opens `backend` on `host`; throws while there is none. */
function hostModule(backend, host = currentHost()) {
  const { module } = hostLibrary(backend, host);
  const hosts = HOST_LIBRARIES[backend];
  const isPresent = name => existsSync(join(PACKAGE_DIRECTORY, hosts[name].module));
  if (!isPresent(host)) {
    throw unsupportedHost(backend, host, Object.keys(hosts), `its driver, ${module}, does not exist`, isPresent);
  }
  return module;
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
  hostModule,
  platformBackend,
  resolveHostLibrary,
};
