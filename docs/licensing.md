# Doe licensing and third-party usage

## Doe (this project)

Doe is an independent WebGPU implementation. No Dawn or wgpu source code is copied
into Doe runtime paths. Doe calls native graphics APIs (Metal, Vulkan, D3D12) directly.

## Dawn (BSD 3-Clause)

Dawn is vendored at `bench/vendor/dawn/` as a benchmark oracle and comparison baseline.
The BSD 3-Clause license (`bench/vendor/dawn/LICENSE`) governs all Dawn source in this tree.

### What BSD 3-Clause permits

1. **Mining Gerrit and public issue metadata**
   (`pipeline/upstream_intelligence/`; archived predecessor
   `pipeline/dawn-research/`): Public commit and issue metadata are used as factual
   evidence. Review packets retain source URLs and do not copy upstream code
   into Doe runtime paths.

2. **Vendoring Dawn as benchmark oracle** (`bench/vendor/dawn/`): Permitted. Attribution
   is satisfied by the vendored LICENSE file retained in the source tree.

3. **Building Doe as a competing implementation**: BSD 3-Clause places no restriction
   on competing implementations, studying public source code, or reimplementing APIs.
   There is no copyleft (GPL), no patent retaliation (Apache 2.0), and no non-compete
   clause.

4. **Calling Dawn via dawn_delegate/dawn_oracle**: Permitted as dynamic linking against
   a BSD-licensed library.

5. **Mining Dawn source for driver quirk patterns** (`pipeline/agent/mine_upstream_quirks.py`):
   Extracting toggle names, vendor guard patterns, and workaround descriptions from
   BSD-licensed source is permitted. The miner reads Dawn source to identify behavioral
   patterns; no Dawn code is copied into Doe runtime paths.

### BSD 3-Clause obligations

1. **Retain copyright notice**: Done. `bench/vendor/dawn/LICENSE` is present and
   unmodified in the source tree.

2. **Reproduce notice in binary distributions**: If shipping a binary that includes
   Dawn code (e.g. the dawn_delegate benchmark binary), the BSD notice must appear
   in accompanying documentation.

3. **No endorsement**: Do not use "Dawn", "Tint", or "Google" names to endorse or
   promote Doe.

### What to watch

If any verbatim Dawn source code were copied into Doe runtime paths (`runtime/zig/src/`),
that code would carry the BSD 3-Clause attribution requirement. As of this writing,
no Dawn source has been copied -- Doe calls native APIs directly, and the
dawn_delegate paths link against Dawn as a separate binary.

## GPU architecture family table

`runtime/c/native/src/gpu_architecture.c` maps a few dozen exact PCI
vendor/device IDs to architecture family names for `WGPUAdapterInfo.architecture`
on Vulkan and D3D12. It is Doe-authored from public facts: chip codenames from the
PCI ID Repository (`pci.ids`, GPL-2.0-or-later or BSD-3-Clause; individual IDs and
names are used as facts, the database itself is not vendored), product names from
libdrm `amdgpu.ids`, and families from AMD and Intel product documentation. The
file cites those sources. No Dawn source or Dawn device table was copied or consulted.

## wgpu

wgpu is referenced as a baseline comparison target. No wgpu source is vendored or
linked. If wgpu source is vendored in the future, its license (MIT/Apache 2.0) must
be retained and the same attribution discipline applied.

## WebGPU native headers (BSD 3-Clause)

Doe vendors the public WebGPU C header at
`runtime/vendor/webgpu-headers/webgpu.h` as the deterministic live source for
generated runtime ABI aliases and loader metadata. Its exact upstream commit
and content hash are declared in `config/webgpu-abi-source.json`; the upstream
license is retained at `runtime/vendor/webgpu-headers/LICENSE`. The earlier
header (webgpu-headers `01addc4ba8`) and its license under
`runtime/zig/vendor/webgpu-headers/` remain frozen inputs for sealed independent
tests and historical receipts.

This header is an interface definition only. It is intentionally independent
of the mutable Dawn benchmark checkout under `bench/vendor/dawn/`.

## Khronos GLSL extended instructions (MIT)

`runtime/zig/vendor/spirv-headers/` retains the pinned Khronos
`GLSL.std.450.h`, its license, and source identity. The authenticated header
generates `glsl_std450.zig`; it supplies instruction definitions, not compiler
implementation. Preserve its notice and license in distributions containing
these definitions. C native package archives take the same notice bytes from
the shared `runtime/vendor/spirv-headers/LICENSE` distribution input.

## ONNX Runtime plugin EP headers (MIT)

Doe vendors ONNX Runtime public plugin-EP headers under:

- `runtime/bridge/onnxruntime-ep/vendor/onnxruntime/include/onnxruntime_c_api.h`
- `runtime/bridge/onnxruntime-ep/vendor/onnxruntime/include/onnxruntime_ep_c_api.h`

The upstream ONNX Runtime license is retained at:

- `runtime/bridge/onnxruntime-ep/vendor/onnxruntime/LICENSE`

These headers are used only for the repo-only ONNX Runtime plugin EP bridge
surface. They do not make ONNX Runtime a Doe runtime dependency, and they do
not change the public `doe-gpu` package contract.

## Cerebras SDK

Doe may reference public Cerebras SDK API names and documentation when
describing CSL compilation and runtime orchestration. Doe-owned source,
schemas, gates, generated CSL source, and redacted JSON receipts may be tracked
when they do not copy SDK-distributed source or bundle SDK artifacts.

Do not track Cerebras SDK packages, EULA PDFs, `csl-extras` contents, SDK
container images, compiled ELF products, raw simulator logs, core dumps,
simfabric traces, SDK GUI dumps, disassembly, or hardware endpoint secrets.
Those files are local evidence only unless the applicable Cerebras license or
written permission explicitly allows redistribution.

The blocking guard is:

`python3 bench/gates/cerebras_artifact_gate.py`

## TSIR retained numeric compatibility

`runtime/c/compiler/src/tsir/tsir_transcendental.c` adapts the f32 algorithms
from Zig 0.15.2 `lib/compiler_rt/exp.zig` and `lib/std/math/{expm1,tanh}.zig`,
derived from musl/fdlibm. The file preserves MIT permission and warranty text,
Zig/musl attribution, and the Sun Microsystems fdlibm permission notice.
This narrow compatibility port does not vendor the Zig compiler or SDK.

## Microsoft redistributables in the Windows package

`@clocksmith/doe-gpu-win32-x64` ships Microsoft DLLs beside
`webgpu_doe_c.dll`, because the D3D12 backend loads its shader compilers only
from the provider's directory.
They are not covered by Doe's Apache-2.0 license; each travels with its terms
under `bin/licenses/`, indexed by `WINDOWS-REDISTRIBUTABLES.txt`:

- `dxcompiler.dll` and `dxil.dll` come from the official DirectX Shader
  Compiler release package. Its `LICENSE-MS.txt` and `LICENSE-LLVM.txt` are
  copied to `licenses/DXC/`.
- `d3dcompiler_47.dll` (FXC) comes from the selected Windows SDK's
  `Redist/D3D/x64` directory, the copy named on Microsoft's
  [Windows SDK REDIST list](https://learn.microsoft.com/en-us/legal/windows-sdk/redist).
  The tool copy under `bin/<version>/x64` is not on that list and is not
  packaged. That SDK version's `sdk_license.rtf` and
  `sdk_third_party_notices.rtf` are copied to `licenses/Windows-SDK/`.

`runtime/c/runtime-cli/tools/sdk_fxc.py` owns both selections, and package
staging refuses a Windows C stage that lacks either license directory.
