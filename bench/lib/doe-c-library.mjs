// The packaged C library a checkout runs: DOE_C_STAGE, else the stage that
// `make -C runtime/c package` writes for HEAD. The JavaScript twin of doe_c_package.py.
import { resolve } from 'node:path';
import {
  cLibraryName,
  cRuntimeDirectory,
  cStageRoot,
} from '../../packages/doe-gpu/src/vendor/webgpu/platform-package.js';

export function packagedCLibrary(root) {
  return resolve(cStageRoot(root), cRuntimeDirectory(), cLibraryName());
}

/** The package's record of source and artifact hashes. */
export function packagedCManifest(root) {
  return resolve(cStageRoot(root), 'MANIFEST.json');
}
