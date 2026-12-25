// DXC. It is loaded for the first shader whose code the shader cache does not have, which may be never.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';

// Where a DLL has the place of its PE header, and the header its time stamp, the size of the image and its checksum.
const HEADER_BYTES = 4096, HEADER_AT = 0x3c, BUILD_AT = Object.freeze([8, 80, 88]);
const encoder = new TextEncoder();

/** Tells one file from another that takes its place, or null. Installers set every date but `ctime`. */
function fileIdentity(path) {
  try {
    const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, { bigint: true });
    return [dev, ino, size, mtimeNs, ctimeNs].join();
  } catch {
    return null;
  }
}

/** What the linker wrote about a DLL. Two builds differ in it, and loading does not change it. */
function buildOfFile(path) {
  const header = new Uint8Array(HEADER_BYTES), view = new DataView(header.buffer), file = openSync(path, 'r');
  try {
    readSync(file, header, 0, HEADER_BYTES, 0);
  } finally {
    closeSync(file);
  }
  const start = view.getUint32(HEADER_AT, true);
  return BUILD_AT.map((at) => view.getUint32(start + at, true)).join();
}

class D3D12Compiler {
  constructor(native, path) {
    this.native = native;
    this.path = path;
    this.identity = fileIdentity(path);
    this.isLoaded = false;
    this.isIdentified = false; // whether the loaded one is the one that `identity` names
  }

  load() {
    if (this.isLoaded) return;
    const path = encoder.encode(this.path);
    if (this.native.dxc(path, path.length)) throw new DriverError(DRIVER_ERROR.INTERNAL, `${this.native.error()} (${this.path})`);
    this.isLoaded = true;
    this.isIdentified = this.identity !== null && this.isOfFile();
  }

  /** Windows gives a process the DLL that it loaded before under this name, also when the file is another one since. */
  isOfFile() {
    const build = new Uint32Array(BUILD_AT.length);
    try {
      return this.native.dxc_build(build) === 0 && build.join() === buildOfFile(this.path) && fileIdentity(this.path) === this.identity;
    } catch {
      return false; // no longer there, or no DLL
    }
  }
}

export { BUILD_AT, D3D12Compiler, HEADER_AT, HEADER_BYTES };
