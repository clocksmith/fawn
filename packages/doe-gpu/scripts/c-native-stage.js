// Canonical C package owner supplies source and artifact hashes; do not invent
// Zig compiler provenance or treat a sidecar alone as proof of library identity.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import {
  cStageRoot,
  cLibraryName,
  cRuntimeDirectory,
} from '../src/vendor/webgpu/platform-package.js';

function fileHash(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}
function cStageFiles(libraryPath, workspaceRoot) {
  const directory = dirname(libraryPath);
  const stage = resolve(directory, '..');
  const manifestPath = resolve(stage, 'MANIFEST.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.source_inputs || !Object.keys(manifest.source_inputs).length || !manifest.artifacts || !manifest.source_commit) {
    throw new Error(`Missing C source/artifact provenance: ${manifestPath}`);
  }
  const inventory = spawnSync('git', ['ls-files', '-z', '--', 'runtime/c'], { cwd: workspaceRoot, encoding: 'utf8' });
  if (inventory.status !== 0) throw new Error('Cannot verify current C source inventory');
  for (const name of inventory.stdout.split('\0').filter(Boolean)) {
    if (!(name in manifest.source_inputs)) throw new Error(`C package omits current source: ${name}`);
  }
  for (const [name, hash] of Object.entries(manifest.source_inputs)) {
    const source = resolve(workspaceRoot, name);
    if (!source.startsWith(resolve(workspaceRoot) + sep) || !existsSync(source) || fileHash(source) !== hash) {
      throw new Error(`C package predates or differs from source: ${name}; rebuild the committed C package`);
    }
  }
  const extension = libraryPath.slice(libraryPath.lastIndexOf('.'));
  const compiler = ['libdoe_compiler', 'doe_compiler'].map((name) => resolve(directory, name + extension))
    .find((path) => existsSync(path));
  if (!compiler) throw new Error(`Missing sibling C compiler library: ${directory}`);
  const windows = extension === '.dll';
  const runtimeDirectory = cRuntimeDirectory(windows ? 'win32' : 'linux');
  const runtimePaths = [libraryPath, compiler,
    // The D3D12 backend loads DXC and FXC (d3dcompiler_47.dll) beside the provider only.
    ...(windows ? ['dxcompiler.dll', 'dxil.dll', 'd3dcompiler_47.dll'].map((name) => resolve(directory, name)) : [])];
  const files = runtimePaths.map((path) => ({ source: path, target: basename(path), key: `${runtimeDirectory}/${basename(path)}` }));
  for (const key of Object.keys(manifest.artifacts)) {
    if (key.startsWith('licenses/') || key === 'NATIVE_BUILD.json') files.push({ source: resolve(stage, key), target: key, key });
  }
  // Microsoft redistributables travel with their terms (DXC, Windows SDK FXC).
  const windowsLicenses = ['licenses/DXC/', 'licenses/Windows-SDK/', 'licenses/WINDOWS-REDISTRIBUTABLES.txt'];
  if (windows && (!windowsLicenses.every((prefix) => files.some((file) => file.key.startsWith(prefix)))
      || !manifest.artifacts['NATIVE_BUILD.json'])) {
    throw new Error(`Missing Windows DXC/SDK license or build provenance: ${manifestPath}`);
  }
  for (const file of files) {
    if (!file.source.startsWith(stage + sep) || !existsSync(file.source) || manifest.artifacts[file.key] !== fileHash(file.source)) {
      throw new Error(`C package artifact digest mismatch: ${file.source}`);
    }
  }
  return { libraryPath, compilerPath: compiler, manifestPath, manifest, files };

}
export { cStageRoot, cLibraryName, cRuntimeDirectory, cStageFiles };
