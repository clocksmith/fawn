// The native library and driver module of each backend.
//
// One Node-API addon per backend serves every JavaScript host. Its file name has the digest of the sources it was
// compiled from, so a library left over from older sources is never loaded: it is simply not found.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const BUILD_COMMAND = `node ${join(PACKAGE_DIRECTORY, 'build-host-library.js')}`;
const DIGEST_LENGTH = 16;
const PLATFORM_BACKENDS = Object.freeze({ darwin: 'metal', linux: 'vulkan', win32: 'd3d12' });

// `module` exports openAdapter() of DRIVER.md, `entry` is the source compiled
// last, `variable` names an explicit path that replaces the package's own
// build, and `hosts` are the ones the backend was made for.
const BACKENDS = Object.freeze({
  metal: Object.freeze({
    module: 'node-metal.js', entry: 'node-metal-abi.cpp',
    variable: 'DOE_JS_METAL_NODE_ABI', hosts: Object.freeze(['node', 'bun', 'deno']),
  }),
  vulkan: Object.freeze({
    module: 'node-vulkan.js', entry: 'node-vulkan-abi.cpp',
    variable: 'DOE_JS_VULKAN_NODE_ABI', hosts: Object.freeze(['node', 'bun', 'deno']),
  }),
  d3d12: Object.freeze({
    module: 'd3d12-adapter.js', entry: 'node-d3d12-transport-abi.cpp',
    variable: 'DOE_JS_D3D12_NODE_ABI', hosts: Object.freeze(['node', 'bun']),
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

/** The driver module and entry source of a backend. Throws when it cannot run on `host`. */
function hostBackend(backend, host = currentHost()) {
  const { hosts } = BACKENDS[backend];
  if (!hosts.includes(host)) {
    throw hostError('DOE_JS_UNSUPPORTED_HOST', `Doe JS cannot run ${backend} on ${host} yet; it runs on ${hosts.join(', ')}`);
  }
  return BACKENDS[backend];
}

/** Every native source file of a backend's library. */
function librarySources(backend) {
  const pattern = new RegExp(`^(?:node-(?:calls|ranges|transport|workers)-abi\\.h|(?:node-)?${backend}-(?:.+-)?abi\\.(?:c|cpp|h|m))$`);
  return readdirSync(PACKAGE_DIRECTORY).filter(name => pattern.test(name)).sort();
}

/** Where the build of the current sources belongs, whether or not it exists. */
function builtLibraryPath(backend) {
  const digest = createHash('sha256');
  for (const name of librarySources(backend)) {
    digest.update(name).update('\0').update(readFileSync(join(PACKAGE_DIRECTORY, name))).update('\0');
  }
  const file = `doe-js-${backend}-${digest.digest('hex').slice(0, DIGEST_LENGTH)}.node`;
  return join(PACKAGE_DIRECTORY, 'build', `${process.platform}-${process.arch}`, file);
}

/**
 * The absolute path of a backend's library. An explicit path (the argument,
 * then the environment) is used or refused, never replaced.
 */
function resolveHostLibrary(backend, abiPath) {
  const explicit = abiPath ?? process.env[BACKENDS[backend].variable];
  if (explicit) {
    if (!isAbsolute(explicit) || !existsSync(explicit)) {
      throw hostError('DOE_JS_LIBRARY_MISSING',
        `The selected Doe JS ${backend} library must be an existing absolute path: ${explicit}`);
    }
    return explicit;
  }
  const path = builtLibraryPath(backend);
  if (!existsSync(path)) {
    throw hostError('DOE_JS_LIBRARY_MISSING',
      `The Doe JS ${backend} library is not built for these sources. Build it with: ${BUILD_COMMAND}`);
  }
  return path;
}

export { BACKENDS, PACKAGE_DIRECTORY, builtLibraryPath, currentHost, hostBackend, platformBackend, resolveHostLibrary };
