# Shared runtime interface inputs

`webgpu-headers/webgpu.h` is the WebGPU C interface for the C runtime, the
package addon and the benchmark tools. The pin and SHA-256 are in
[`config/webgpu-abi-source.json`](../../config/webgpu-abi-source.json). The
upstream BSD license accompanies the header. These are ordinary files on every
platform; builds do not depend on symlinks.

`spirv-headers/LICENSE` is the Khronos notice and `unicode/LICENSE` the Unicode
notice included in C native package archives.
