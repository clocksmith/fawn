#!/usr/bin/env node
// Build the thin ABI library Doe JS needs on this machine, for every JavaScript host it can serve.
//
//   node build-host-library.js [--backend metal|vulkan|d3d12] [--host node|bun]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PACKAGE_DIRECTORY, builtLibraryPath, hostLibrary, platformBackend } from './host-library.js';

const BUILD_HOSTS = Object.freeze(['bun', 'node']);
const COMPILER_TIMEOUT_MS = 120_000;
const STRICT = Object.freeze(['-O2', '-fPIC', '-Wall', '-Wextra', '-Werror']);
const METAL_FRAMEWORKS = Object.freeze(['-framework', 'Metal', '-framework', 'Foundation']);
// The Vulkan SDK location wins over the package managers' default prefixes.
const VULKAN_PREFIXES = Object.freeze([process.env.VULKAN_SDK, '/opt/homebrew', '/usr/local'].filter(Boolean));

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: COMPILER_TIMEOUT_MS, ...options });
  if (result.error) throw new Error(`Cannot run ${command}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed\n${result.stdout ?? ''}${result.stderr ?? ''}`.trim());
  }
  return result.stdout;
}

function nodeHeaders() {
  const node = process.versions.bun
    ? run('node', ['-p', 'process.execPath']).trim() : process.execPath;
  const candidates = [resolve(dirname(node), '../include/node'), '/usr/include/node'];
  const found = candidates.find(path => existsSync(join(path, 'node_api.h')));
  if (!found) throw new Error(`Node headers not found; looked in ${candidates.join(' and ')}`);
  return found;
}

function vulkanFlags() {
  if (process.platform !== 'darwin' && !process.env.VULKAN_SDK) return { include: [], link: ['-lvulkan'] };
  const prefix = VULKAN_PREFIXES.find(path => existsSync(join(path, 'include/vulkan/vulkan.h')));
  if (!prefix) throw new Error(`Vulkan headers not found; looked in ${VULKAN_PREFIXES.join(', ')}. Set VULKAN_SDK.`);
  const library = join(prefix, 'lib');
  return { include: [`-I${join(prefix, 'include')}`], link: [`-L${library}`, `-Wl,-rpath,${library}`, '-lvulkan'] };
}

const source = name => join(PACKAGE_DIRECTORY, name);
const compilerC = () => process.env.CC || 'cc';
const compilerCxx = () => process.env.CXX || 'c++';
const sharedFlags = () => (process.platform === 'darwin' ? ['-dynamiclib'] : ['-shared']);
const addonFlags = () => (process.platform === 'darwin' ? ['-bundle', '-undefined', 'dynamic_lookup'] : ['-shared']);

function buildMetal({ library, output, work }) {
  const objectiveC = ['-fno-objc-arc', '-fblocks', ...STRICT];
  if (!library.addon) {
    run(compilerC(), [...objectiveC, ...sharedFlags(), ...METAL_FRAMEWORKS, source(library.entry), '-o', output]);
    return;
  }
  const object = join(work, 'metal-core-abi.o');
  run(compilerC(), [...objectiveC, '-c', source('metal-core-abi.m'), '-o', object]);
  run(compilerCxx(), ['-std=c++17', ...STRICT, '-fvisibility=hidden', ...addonFlags(), `-I${nodeHeaders()}`, source(library.entry),
    object, ...METAL_FRAMEWORKS, '-framework', 'QuartzCore', '-o', output]);
}

function buildVulkan({ library, output, work }) {
  const vulkan = vulkanFlags();
  if (!library.addon) {
    run(compilerC(), ['-std=c11', ...STRICT, ...sharedFlags(), ...vulkan.include, source(library.entry), ...vulkan.link, '-o', output]);
    return;
  }
  const object = join(work, 'vulkan-abi.o');
  run(compilerC(), ['-std=c11', ...STRICT, ...vulkan.include, '-c', source('vulkan-abi.c'), '-o', object]);
  run(compilerCxx(), ['-std=c++17', ...STRICT, ...addonFlags(), `-I${nodeHeaders()}`, ...vulkan.include,
    source(library.entry), object, ...vulkan.link, '-o', output]);
}

// Run from a Visual Studio developer shell. Node's installer for Windows has no headers and no node.lib, so
// DOE_JS_NODE_SDK names a folder with node_api.h and node.lib of the same Node version.
function buildD3D12({ library, output, work }) {
  const sdk = process.env.DOE_JS_NODE_SDK;
  for (const name of ['node_api.h', 'node.lib']) {
    if (!sdk || !existsSync(join(sdk, name))) throw new Error(`${name} not found. Set DOE_JS_NODE_SDK to a folder that has it.`);
  }
  run('cl', ['/nologo', '/std:c++17', '/O2', '/EHsc', '/LD', '/DNAPI_VERSION=8', `/I${sdk}`, source(library.entry),
    '/link', 'd3d12.lib', 'dxgi.lib', 'dxguid.lib', join(sdk, 'node.lib'), `/OUT:${output}`], { cwd: work });
}

const BUILDERS = Object.freeze({ metal: buildMetal, vulkan: buildVulkan, d3d12: buildD3D12 });

/** Build one library unless the current sources are already built. Returns its path. */
function buildHostLibrary({ backend = platformBackend(), host }) {
  const library = hostLibrary(backend, host);
  const path = builtLibraryPath(backend, host);
  if (existsSync(path)) return { path, built: false };
  mkdirSync(dirname(path), { recursive: true });
  const work = mkdtempSync(join(dirname(path), '.build-'));
  try {
    const output = join(work, 'library');
    BUILDERS[backend]({ library, output, work });
    renameSync(output, path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { path, built: true };
}

function parseArguments(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    if (!['--backend', '--host'].includes(name) || args[index + 1] === undefined) {
      throw new Error('Usage: build-host-library.js [--backend metal|vulkan|d3d12] [--host node|bun]');
    }
    options[name.slice(2)] = args[index + 1];
  }
  return options;
}

function main() {
  const { backend = platformBackend(), host } = parseArguments(process.argv.slice(2));
  let available = 0;
  for (const target of host ? [host] : BUILD_HOSTS) {
    try {
      const { path, built } = buildHostLibrary({ backend, host: target });
      available += 1;
      console.log(`${built ? 'built' : 'current'} ${backend} for ${target}: ${path}`);
    } catch (error) {
      // Serving one host is enough unless the caller named the other.
      console.error(`not built ${backend} for ${target}: ${error.message}`);
      if (host) process.exitCode = 1;
    }
  }
  if (available === 0) process.exitCode = 1;
}

// npm runs the command through a link to this file.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();

export { buildHostLibrary };
