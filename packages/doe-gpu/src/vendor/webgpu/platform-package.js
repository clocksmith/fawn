import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// npm names the loader accepts for each tuple, in resolution order. npm's spam
// filter refuses the unscoped Windows name, so that package ships under the
// owner's scope; the unscoped name is admitted second should it ever publish.
const PLATFORM_PACKAGE_NAMES = Object.freeze({
  'darwin-arm64': Object.freeze(['doe-gpu-darwin-arm64']),
  'darwin-x64': Object.freeze(['doe-gpu-darwin-x64']),
  'linux-arm64': Object.freeze(['doe-gpu-linux-arm64']),
  'linux-x64': Object.freeze(['doe-gpu-linux-x64']),
  'win32-x64': Object.freeze(['@clocksmith/doe-gpu-win32-x64', 'doe-gpu-win32-x64']),
});

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(__dirname, '..', '..', '..');
const WORKSPACE_ROOT = resolve(PACKAGE_ROOT, '..', '..');
const require = createRequire(import.meta.url);

function platformTag(platform = process.platform, arch = process.arch) {
  return `${platform}-${arch}`;
}

function platformPackageNames(platform = process.platform, arch = process.arch) {
  return PLATFORM_PACKAGE_NAMES[platformTag(platform, arch)] ?? [];
}

function isInstalledPackageRoot(packageRoot = PACKAGE_ROOT) {
  return resolve(packageRoot).split(/[\\/]+/u).includes('node_modules');
}

function resolveInstalledPlatformPackageRoot({
  platform = process.platform,
  arch = process.arch,
  requireFn = require,
  workspaceRoot = WORKSPACE_ROOT,
} = {}) {
  const packageNames = platformPackageNames(platform, arch);
  if (packageNames.length === 0) {
    return null;
  }
  for (const packageName of packageNames) {
    try {
      return dirname(requireFn.resolve(`${packageName}/package.json`));
    } catch {
      // Not installed under this name; try the next admitted name.
    }
  }
  // Workspace packages live in unscoped directories named after the tuple.
  const workspacePackageRoot = resolve(
    workspaceRoot, 'packages', `doe-gpu-${platformTag(platform, arch)}`,
  );
  return existsSync(resolve(workspacePackageRoot, 'package.json')) ? workspacePackageRoot : null;
}

function libraryBasenamesForPlatform(platform = process.platform) {
  if (platform === 'win32') {
    return ['webgpu_doe.dll', 'libwebgpu_doe.dll'];
  }
  if (platform === 'darwin') {
    return ['libwebgpu_doe.dylib'];
  }
  return ['libwebgpu_doe.so'];
}

// Default discovery is C-only. An explicit provider path still admits retained
// legacy packages, but merely finding an old Zig artifact never selects it.
function cRuntimeDirectory(platform = process.platform) {
  return platform === 'win32' ? 'bin' : 'lib';
}

function cLibraryName(platform = process.platform) {
  const names = {
    linux: 'libwebgpu_doe_c.so',
    darwin: 'libwebgpu_doe_c.dylib',
    win32: 'webgpu_doe_c.dll',
  };
  if (!names[platform]) throw new Error(`Unsupported C package platform: ${platform}`);
  return names[platform];
}

function resolveCStageRoot(workspaceRoot, { environment = process.env, required = false } = {}) {
  if (environment.DOE_C_STAGE) return resolve(environment.DOE_C_STAGE);
  const revision = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: workspaceRoot, encoding: 'utf8', timeout: 5000,
  });
  if (revision.status !== 0 || !/^[0-9a-f]{40}$/u.test(revision.stdout.trim())) {
    if (required) throw new Error('Cannot resolve committed C package revision');
    return null;
  }
  return resolve(workspaceRoot, '.cache/doe-c-packages', revision.stdout.trim());
}

function cStageRoot(workspaceRoot, environment = process.env) {
  return resolveCStageRoot(workspaceRoot, { environment, required: true });
}

function cLibraryBasenamesForPlatform(platform = process.platform) {
  return platform === 'win32'
    ? [cLibraryName('win32'), 'libwebgpu_doe_c.dll']
    : platform === 'darwin'
      ? [cLibraryName('darwin')]
      : [cLibraryName('linux')];
}

function packageLibraryBasenamesForPlatform(platform = process.platform) {
  return cLibraryBasenamesForPlatform(platform);
}

function libraryFlavor(libraryPath) {
  if (!libraryPath) return 'missing';
  const basename = libraryPath.split(/[\\/]/u).pop();
  // Exact artifact names emitted by dropin, dropin-full and dropin-compute.
  const zigUnix = /^libwebgpu_doe(?:_(?:full|compute))?\.(?:so|dylib)$/u;
  const zigWindows = /^(?:lib)?webgpu_doe(?:_(?:full|compute))?\.dll$/u;
  if (zigUnix.test(basename) || zigWindows.test(basename)) return 'doe-dropin';
  const cUnix = /^libwebgpu_doe_c\.(?:so|dylib)$/u;
  const cWindows = /^(?:lib)?webgpu_doe_c\.dll$/u;
  if (cUnix.test(basename) || cWindows.test(basename)) return 'doe-c';
  if (/lib(webgpu|webgpu_dawn|wgpu_native)\.(so|dylib|dll)/.test(libraryPath)) return 'delegate';
  return 'unknown';
}

function platformInstallHint(platform = process.platform, arch = process.arch) {
  const manifest = readFileSync(resolve(PACKAGE_ROOT, 'package.json'), 'utf8');
  const { optionalDependencies } = JSON.parse(manifest);
  const name = platformPackageNames(platform, arch).find(candidate => optionalDependencies[candidate]);
  if (!name) return `This release has no optional native package for ${platformTag(platform, arch)}.`;
  return `For ${platformTag(platform, arch)}, run \`npm install ${name}@${optionalDependencies[name]}\` and restart the process.`;
}

function formatUnavailableLibraryMessage(missingOverride) {
  if (missingOverride) {
    return `doe-gpu: the selected provider ${missingOverride} does not exist (DOE_WEBGPU_LIB/DOE_LIB); an explicit override never falls back to another library.`;
  }
  const hint = isInstalledPackageRoot()
    ? platformInstallHint()
    : 'Set DOE_WEBGPU_LIB to the built provider library or DOE_C_STAGE to its C package stage.';
  return `doe-gpu: libwebgpu_doe not found. ${hint}`;
}

function darwinLibraryFilename(manifest, arch) {
  const library = manifest.native_library;
  if (library?.platform !== 'darwin' || library.arch !== arch
      || !/^libwebgpu_[a-z0-9_]+_c\.dylib$/u.test(library.filename)
      || !/^[a-f0-9]{64}$/u.test(library.abi)
      || library.abi !== manifest.artifacts?.['include/webgpu.h']
      || library.abi !== manifest.source_inputs?.['runtime/vendor/webgpu-headers/webgpu.h']) return null;
  return library.filename;
}

function cWorkspaceLibraryCandidates(root, platform = process.platform) {
  const stage = resolveCStageRoot(root, { required: false });
  if (!stage) return [];
  const runtimeDir = cRuntimeDirectory(platform);
  return cLibraryBasenamesForPlatform(platform).map((name) =>
    resolve(stage, runtimeDir, name));
}

// Resolve selection before loading: an explicit override is authoritative even
// when absent. Discovery callbacks keep precedence testable without either FFI.
function resolveDoeLibrarySelection({
  environment = process.env,
  packageRoot = PACKAGE_ROOT,
  workspaceRoot = WORKSPACE_ROOT,
  cwd = process.cwd(),
  platform = process.platform,
  arch = process.arch,
  requireFn = require,
  existsFn = existsSync,
  packageLibrary = resolvePlatformPackageLibraryPath,
  workspaceLibraries = cWorkspaceLibraryCandidates,
} = {}) {
  const configured = environment.DOE_WEBGPU_LIB || environment.DOE_LIB;
  if (configured) {
    const selected = resolve(cwd, configured);
    return existsFn(selected)
      ? { libraryPath: selected, missingOverride: null }
      : { libraryPath: null, missingOverride: selected };
  }
  const packaged = [
    packageLibrary({ platform, arch, requireFn, workspaceRoot }),
    ...cLibraryBasenamesForPlatform(platform).map(name =>
      resolve(packageRoot, 'prebuilds', `${platform}-${arch}`, name)),
  ];
  const workspace = workspaceLibraries(workspaceRoot, platform);
  const candidates = [
    ...(isInstalledPackageRoot(packageRoot)
      ? [...packaged, ...workspace] : [...workspace, ...packaged]),
    ...workspaceLibraries(cwd, platform),
  ];
  return {
    libraryPath: candidates.find(candidate => candidate && existsFn(candidate)) ?? null,
    missingOverride: null,
  };
}

function resolvePlatformPackageAddonPath(options = {}) {
  const packageRoot = resolveInstalledPlatformPackageRoot(options);
  if (!packageRoot) {
    return null;
  }
  const addonPath = resolve(packageRoot, 'bin', 'doe_napi.node');
  return existsSync(addonPath) ? addonPath : null;
}

function resolvePlatformPackageLibraryPath(options = {}) {
  const packageRoot = resolveInstalledPlatformPackageRoot(options);
  if (!packageRoot) {
    return null;
  }
  const platform = options.platform ?? process.platform;
  if (platform === 'darwin') {
    const manifestPath = resolve(packageRoot, 'bin', 'doe-c-manifest.json');
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifest.native_library !== undefined) {
        const filename = darwinLibraryFilename(manifest, options.arch ?? process.arch);
        const candidate = filename && resolve(packageRoot, 'bin', filename);
        return candidate && existsSync(candidate) ? candidate : null;
      }
    }
  }
  for (const basename of packageLibraryBasenamesForPlatform(platform)) {
    const candidate = resolve(packageRoot, 'bin', basename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export {
  PACKAGE_ROOT,
  PLATFORM_PACKAGE_NAMES,
  cRuntimeDirectory,
  cLibraryName,
  cStageRoot,
  resolveCStageRoot,
  darwinLibraryFilename,
  formatUnavailableLibraryMessage,
  libraryFlavor,
  platformPackageNames,
  platformInstallHint,
  WORKSPACE_ROOT,
  libraryBasenamesForPlatform,
  cLibraryBasenamesForPlatform,
  cWorkspaceLibraryCandidates,
  packageLibraryBasenamesForPlatform,
  isInstalledPackageRoot,
  resolveInstalledPlatformPackageRoot,
  resolveDoeLibrarySelection,
  resolvePlatformPackageAddonPath,
  resolvePlatformPackageLibraryPath,
};
