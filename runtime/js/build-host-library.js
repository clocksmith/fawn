#!/usr/bin/env node
// Build the native library Doe JS needs on this machine. It serves Node, Bun and Deno.
//
//   node build-host-library.js [--backend metal|vulkan|d3d12]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BACKENDS, PACKAGE_DIRECTORY, builtLibraryPath, currentHost, platformBackend } from './host-library.js';

const COMPILER_TIMEOUT_MS = 120_000;
const WARNINGS_ARE_ERRORS = Object.freeze(['-Wall', '-Wextra', '-Werror']);
const C = Object.freeze(['-std=c11', '-O2', '-fPIC', ...WARNINGS_ARE_ERRORS]);
const CXX = Object.freeze(['-std=c++17', '-O2', '-fPIC', '-fvisibility=hidden', ...WARNINGS_ARE_ERRORS]);
const OBJECTIVE_C = Object.freeze(['-fno-objc-arc', '-fblocks', '-O2', '-fPIC', ...WARNINGS_ARE_ERRORS]);
const FRAMEWORKS = Object.freeze(['Metal', 'Foundation', 'QuartzCore'].flatMap(name => ['-framework', name]));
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

/** The folder of Node's C headers. DOE_JS_NODE_SDK names one where Node was installed without them. */
function nodeHeaders(...required) {
  const node = currentHost() === 'node' ? process.execPath : run('node', ['-p', 'process.execPath']).trim();
  const candidates = [
    process.env.DOE_JS_NODE_SDK, resolve(dirname(node), '../include/node'), '/usr/include/node',
  ].filter(Boolean);
  const isComplete = folder => ['node_api.h', ...required].every(name => existsSync(join(folder, name)));
  const found = candidates.find(isComplete);
  if (!found) {
    throw new Error(`${['node_api.h', ...required].join(' and ')} not found in ${candidates.join(' or ')}. ` +
      'Set DOE_JS_NODE_SDK to a folder that has them, of the Node version you run.');
  }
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
const addonFlags = () => (process.platform === 'darwin' ? ['-bundle', '-undefined', 'dynamic_lookup'] : ['-shared']);

function linkAddon({ entry, object, output }, include = [], link = []) {
  run(compilerCxx(), [...CXX, ...addonFlags(), `-I${nodeHeaders()}`, ...include, source(entry), object, ...link, '-o', output]);
}

function buildMetal(job) {
  run(compilerC(), [...OBJECTIVE_C, '-c', source('metal-core-abi.m'), '-o', job.object]);
  linkAddon(job, [], FRAMEWORKS);
}

function buildVulkan(job) {
  const { include, link } = vulkanFlags();
  run(compilerC(), [...C, ...include, '-c', source('vulkan-abi.c'), '-o', job.object]);
  linkAddon(job, include, link);
}

// Run from a Visual Studio developer shell. Node's installer for Windows has neither headers nor node.lib.
const D3D12_C_SOURCES = Object.freeze([
  'd3d12-core-abi.c', 'd3d12-resource-abi.c', 'd3d12-pipeline-abi.c', 'd3d12-stream-abi.c',
]);

function buildD3D12({ entry, output, work }) {
  const sdk = nodeHeaders('node.lib');
  const objects = [];
  for (const name of D3D12_C_SOURCES) {
    const object = join(work, name.replace(/\.c$/, '.obj'));
    run('cl', ['/nologo', '/std:c11', '/O2', '/W4', '/WX', '/D_CRT_SECURE_NO_WARNINGS', '/c', source(name), `/Fo${object}`], { cwd: work });
    objects.push(object);
  }
  const dxcObject = join(work, 'd3d12-dxc-abi.obj');
  run('cl', ['/nologo', '/std:c++17', '/O2', '/W4', '/WX', '/EHs-c-', '/GR-', '/D_CRT_SECURE_NO_WARNINGS', '/c', source('d3d12-dxc-abi.cpp'), `/Fo${dxcObject}`], { cwd: work });
  objects.push(dxcObject);
  run('cl', ['/nologo', '/std:c++17', '/O2', '/W4', '/EHsc', '/LD', '/DNAPI_VERSION=8', `/I${sdk}`, source(entry), ...objects,
    '/link', 'd3d12.lib', 'dxgi.lib', 'dxguid.lib', join(sdk, 'node.lib'), `/OUT:${output}`], { cwd: work });
}

const BUILDERS = Object.freeze({ metal: buildMetal, vulkan: buildVulkan, d3d12: buildD3D12 });

/** Build a backend's library unless the current sources are already built. */
function buildHostLibrary(backend) {
  const path = builtLibraryPath(backend);
  if (existsSync(path)) return { path, built: false };
  mkdirSync(dirname(path), { recursive: true });
  const work = mkdtempSync(join(dirname(path), '.build-'));
  try {
    const output = join(work, 'library.node');
    BUILDERS[backend]({ entry: BACKENDS[backend].entry, object: join(work, 'library.o'), output, work });
    renameSync(output, path);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return { path, built: true };
}

function main([option, backend = platformBackend(), ...rest]) {
  if ((option !== undefined && option !== '--backend') || !Object.hasOwn(BACKENDS, backend) || rest.length > 0) {
    throw new Error(`Usage: build-host-library.js [--backend ${Object.keys(BACKENDS).join('|')}]`);
  }
  const { path, built } = buildHostLibrary(backend);
  console.log(`${built ? 'built' : 'current'} ${backend}: ${path}`);
}

// npm runs the command through a link to this file.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Doe JS library not built: ${error.message}`);
    process.exitCode = 1;
  }
}

export { buildHostLibrary };
