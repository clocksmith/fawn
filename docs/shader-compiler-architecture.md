# Shader compiler architecture

The Doe compiler turns WGSL into SPIR-V, MSL or HLSL. It is a C library in
[`runtime/c/compiler`](../runtime/c/compiler/README.md), used by the native
runtime, the package's compiler worker and the command line tools. This page
describes its shape. File-level ownership is in the
[storage and owner map](../runtime/c/compiler/README.md#storage-and-owner-map),
and current coverage is in
[`docs/status/compiler-and-webgpu.md`](./status/compiler-and-webgpu.md).

## Pipeline

```mermaid
flowchart TB
    W["WGSL source"] --> P["Lexer and parser<br/>lex.c, parse.c"]
    P --> S["Semantic analysis and typed IR<br/>sema_*.c, types.c, constants.c"]
    S --> V["Validation<br/>validate.c, uniformity.c"]
    V --> R["Reflection<br/>reflection.c"]
    V --> SP["SPIR-V words<br/>spirv*.c"]
    V --> M["MSL text<br/>targets/metal"]
    V --> H["HLSL text<br/>targets/hlsl"]
    SP --> VK["Vulkan driver"]
    M --> MT["Metal compiler"]
    H --> D["DXC, then the D3D12 driver"]
```

- Every target starts from the same validated IR. No target reads the syntax
  tree, and none has its own reading of WGSL.
- Unsupported syntax, types or targets are rejected. There is no fallback to
  another compiler.
- A failed compilation publishes no code and no metadata.
- The core keeps no pointers after a call and allocates nothing: the caller
  supplies the workspace. The [host companion](../runtime/c/compiler/host/README.md)
  allocates on behalf of callers that want that.
- Diagnostics carry the source location and belong to the caller's result.
- Pipeline overrides are resolved when a pipeline supplies values; see
  [specialization](../runtime/c/compiler/SPECIALIZATION.md).
- Every target clamps storage and uniform buffer indices. On Vulkan devices with
  `robustBufferAccess2` the driver bounds runtime arrays instead.

## WebGPU integration

`wgpuDeviceCreateShaderModule` checks the module and keeps its reflection.
Creating a pipeline selects the entry point, applies overrides and asks the
compiler for the backend's target. The backend then hands the result to its
driver. Applications never see the IR or the target code, except through the
explicit reflection and offline tools.

The browser wrapper, `packages/doe-gpu/src/browser.js`, does not use this
compiler. It passes `createShaderModule` to the browser's own WebGPU.

## Corpus routing

The Chromium acceptance contract routes browser-facing compiler coverage through
the schema-backed WGSL corpus manifest at
[`config/wgsl-browser-corpus.json`](../config/wgsl-browser-corpus.json). The
manifest rows bind source path, normalized source hash, expected validity,
expected backend targets, shader stages, and provenance before they can feed
Doe-vs-Tint evidence. The materializer
[`bench/tools/materialize_wgsl_corpus_manifest.py`](../bench/tools/materialize_wgsl_corpus_manifest.py)
requires repo-relative source paths, validates those hashes, and emits
normalized WGSL files plus a `wgsl_corpus_materialization` receipt. Receipt
verification keeps materialized and minimized candidate files under the supplied
`--verify-files-root` before hashing them.

## TSIR path for spatial backends

The pipeline above serves Metal, Vulkan and D3D12. The route from WGSL to a
spatial machine adds a Tiled Spatial IR (TSIR), so residency, tiling, collectives
and exactness are declared once instead of being derived again by each kernel
emitter. The [TSIR contract](./tsir-contract.md) describes it,
[`docs/status/tsir.md`](./status/tsir.md) has its live status, and the C code is in
`runtime/c/compiler/src/tsir/`. TSIR is not the executable path for WebGPU.

## Comparison with Dawn/Tint

Dawn is Google's WebGPU implementation and Tint is its shader compiler. The
Chromium acceptance in
[`../browser/chromium/acceptance.md`](./../browser/chromium/acceptance.md) requires
compiler evidence against Tint before any Chromium WebGPU replacement claim can
promote. Both compilers go from WGSL through a typed IR to one writer per backend.

| Dimension | Dawn/Tint | Doe |
|-----------|-----------|-----|
| Language | C++ | C |
| Metal target | MSL text | MSL text |
| Vulkan target | SPIR-V writer | SPIR-V writer |
| D3D12 target | HLSL text, then DXC | HLSL text, then DXC |
| GLSL | Writer for compatibility mode | Not a target |
| Missing features | Emulated per driver | Rejected with an explicit error |

Doe-vs-Tint compiler claims use an explicit evidence contract:

- report schema:
  [`config/tint-compiler-evidence.schema.json`](../config/tint-compiler-evidence.schema.json)
- gate:
  `python3 bench/gates/tint_compiler_evidence_gate.py --report bench/out/tint-compiler-evidence.json`
- browser-corpus linkage config:
  [`bench/native-compare/compare_doe_vs_tint.browser-corpus.config.json`](../bench/native-compare/compare_doe_vs_tint.browser-corpus.config.json)
- benchmark-corpus SPIR-V config:
  [`bench/native-compare/compare_doe_vs_tint.benchmark-corpus.spirv.config.json`](../bench/native-compare/compare_doe_vs_tint.benchmark-corpus.spirv.config.json)

Build the Doe side with `make -C runtime/c/compiler compiler-core` and
`make -C runtime/c/shader bench-bin`. The C compiler reports one total time, but no
phase times or IR hash. New reports are therefore diagnostic: they cannot support a
claim or a lowering-link receipt.

The gate requires toolchain identity, source and output hashes, validation
status, per-phase timing symmetry, and row-level comparability before a report
can be marked claimable. Diagnostic reports remain useful for compiler bring-up
but cannot support a Doe-over-Tint claim. The browser-corpus config reads
`config/wgsl-browser-corpus.json` directly, so compiler evidence rows carry the
same shader IDs, source paths, expected backend targets, source hashes, and
shader-stage metadata as the WGSL corpus manifest.
The Tint benchmark-corpus loader is target-aware, so MSL and SPIR-V compiler
evidence can use the same Dawn benchmark input list while preserving the
configured backend target in evidence rows.

Compiler result rows also carry `outputPath` next to `outputSha256`. The
target-backend validation checker,
`bench/tools/check_tint_compiler_target_validation.py`, reads a stored
`tint-compiler-evidence` report, requires the requested backend target rows,
checks Doe and Tint validation status/tool identity, verifies safe
repo-relative backend output and receipt paths, and can hash-check the emitted
backend files under `--verify-files-root`. Its receipt schema is
[`config/tint-compiler-target-validation.schema.json`](../config/tint-compiler-target-validation.schema.json).
The blocking-gates runner can invoke the same check through
`--with-tint-compiler-target-validation-gate` plus explicit
`--tint-compiler-target-validation-required-target` values.

Tint benchmark-corpus runs can also collect `phaseBenchmarkTimingsNs` from
Dawn's `tint_benchmark` scopes (`ParseWGSL`, `ValidateIR`, and the selected
backend generator). These values are benchmark-scope diagnostics only; they do
not satisfy the stricter `phaseTimingsNs` claimability contract, which still
requires exact named compiler phases.
Browser WGSL corpus rows use the same warm benchmark path after
`bench/tools/materialize_tint_warm_corpus.py` materializes the selected
`wgslCorpusManifest` row into Dawn's benchmark input list and rebuilds
`tint_benchmark`. The materialization receipt records the source manifest,
benchmark name, Dawn benchmark path, and rebuilt benchmark binary hash.
The diagnostic coverage checker,
`bench/tools/check_tint_phase_benchmark_evidence.py`, verifies that successful
Tint rows for the requested backend target carry those benchmark scopes and
emits a `tint_phase_benchmark_evidence` receipt. Its schema is
[`config/tint-phase-benchmark-evidence.schema.json`](../config/tint-phase-benchmark-evidence.schema.json).
The blocking-gates runner can invoke the same check through
`--with-tint-phase-benchmark-evidence-gate` plus explicit
`--tint-phase-benchmark-required-target` values. This receipt reports missing
exact phases as diagnostic row data, not as a substitute for exact
`phaseTimingsNs`.

The composed compiler frontier checker,
`bench/tools/check_tint_compiler_frontier_bundle.py`, binds the current
compiler evidence reports to their lowering-link, target-validation, and
phase-benchmark receipts. It allows the browser-corpus linkage/validation
receipt and benchmark-corpus phase receipt to remain separate evidence paths
while still producing one `tint_compiler_frontier_bundle` artifact for the
SPIR-V compiler frontier. The bundle passes when component receipts are
gate-clean and reports exact Tint phase gaps as `claimBlockers`; `--require-claimable`
promotes those blockers to hard failures for claim lanes. Its schema is
[`config/tint-compiler-frontier-bundle.schema.json`](../config/tint-compiler-frontier-bundle.schema.json).
The bundle also emits `phaseTimingCoverage`, a row-counted summary of Doe
exact-phase coverage, Tint exact-phase coverage, and Tint benchmark-scope
coverage across every supplied compiler-evidence path. Readiness copies and
validates that summary so the Tint blocker remains measurable instead of only
appearing as repeated claim-blocker strings.

Lowering-link claim bundles are generated from the same compiler evidence with
`bench/tools/build_wgsl_lowering_link_receipt.py`. The receipt binds each
evidence row back to the WGSL corpus manifest, then records the source hash,
Doe IR hash, Doe backend output hash, Tint backend output hash, both validation
statuses, both receipt paths, and the target backend identity. Linked rows are
therefore source-to-IR-to-backend receipts for the Doe side and comparator
artifact receipts for the Tint side.

Execution linkage is a separate contract. The repo-only
`bench/tools/program_execution_identity_receipt.py` composes one Doe shader
manifest with the exact runtime binary, command file, WGSL bytes, trace and
trace metadata, no-fallback backend identity, dispatch count, and independent
output oracle. The self-checking receipt prevents a valid compiler artifact
from being mistaken for evidence that the same artifact participated in a
successful execution. It does not claim driver-binary or operating-system
dependency identity.

## Why its own IR

SPIR-V as the shared IR was considered and rejected:

1. MSL and HLSL output would need a SPIR-V reader next to the SPIR-V writer.
2. SPIR-V carries Vulkan's interface variables, storage-class rules and
   structured merge blocks, which the other targets would have to undo.
3. A small IR with known invariants is easier to check.

LLVM IR was rejected because it describes C-like programs, not shader semantics,
and using Tint for D3D12 alone because it would add a second compiler with its own
behavior.

## D3D12 route

The D3D12 driver takes DXIL, not HLSL. Doe emits HLSL and compiles it with the
official DXC library through the
[D3D12 shader adapter](../runtime/c/backends/d3d12/README.md#official-dxc-sdk-adapter).
A native [DXIL writer](../runtime/c/compiler/DXIL_COMPLETE.md) exists in
`runtime/c/compiler/src/dxil`; the D3D12 runtime does not use it.

## Related docs

- [`docs/architecture.md`](./architecture.md) for the whole project
- [`docs/csl-architecture.md`](./csl-architecture.md) for the Cerebras CSL lane
- [`docs/tsir-contract.md`](./tsir-contract.md) for TSIR and its parity oracle
