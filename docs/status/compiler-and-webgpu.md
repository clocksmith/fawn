# Doe status: compiler and WebGPU

The default [C WGSL compiler](../../runtime/c/compiler/README.md) validates and
emits through its typed pipeline. The [compiler migration map](../c-migration/COMPILER_ROADMAP.md)
distinguishes implemented features from remaining acceptance obligations.
The checkpoints below concern their recorded implementations, including the
retained Zig compiler. Each compiler and backend needs its own evidence.

## Source-emitter loop control

The retained Zig MSL and HLSL emitters preserve nearest-loop continuing execution,
including `continue` through switches, nested loops, `break if`, and shadowed
local identity. The [compiler regressions](../../runtime/zig/tests/wgsl/coverage_expr_stmt_test.zig)
and [scalar control-flow fixture](../../runtime/zig/tests/shader_loop_control_flow.py)
check the declared cases against independent expected values. The latter executes
unchanged emitted bodies through a CPU syntax adapter; it does not compile Metal
shaders or exercise GPU behavior. The [D3D12 fixture](../../runtime/zig/tests/d3d12_cli_storage.py)
checks physical readback separately. Physical Metal acceptance requires a usable
Metal Toolchain and source-matched shader/runtime execution; it remains unverified.

## D4DA graphics compatibility

The [existing-world workload](../../bench/external-projects/d4da-world/README.md)
captures unchanged Three.js WGSL from D4DA. Its fragment shaders exposed invalid
SPIR-V `FMix` operands: WGSL permits a scalar blend factor for vector endpoints,
while the emitted instruction requires matching vector types. The
[SPIR-V builtin emitter](../../runtime/zig/src/compiler/wgsl/emit/spirv/emit_spirv_builtins.zig)
now broadcasts that factor after evaluating it once. Focused
[regressions](../../runtime/zig/tests/wgsl/emit_spirv_mixed_binary_test.zig)
cover floating widths, vector lengths, side effects and unchanged same-shape
overloads. Original validation failures and corrected shader validation remain
under `bench/out/graphics/`. The focused
[native fragment check](../../bench/external-projects/d4da-world/check-mix-readback.mjs)
also preserves CPU-expected pixels and single factor evaluation on AMD Vulkan;
the preceding runtime already passed that numerical fixture despite the separate
SPIR-V validation failure. Neither check qualifies the whole scene, native
runtime performance or forced-Doe Chromium ownership.

## GLSL instruction mappings

The [mapping repair](../../reports/maintenance/20261012-glsl-instruction-mappings/README.md)
passes compiler/runtime suites and SPIR-V validation. It corrects `ldexp`, angular
conversions and floating saturation using pinned Khronos definitions. Physical
AMD readback remains blocked on a reserved GPU window; no performance advantage
or broader WGSL conformance is established by these checks.

## Intel projection interchange

The [Intel projection checkpoint](../../reports/maintenance/20261011-intel-vulkan-projection/README.md)
qualifies the frozen projection's exact outputs through ordinary native Node
providers and direct compiler-product custody through Doe. Dawn recompiles imports
through Tint; its integer-dot reader leaves one matrix sequence unsupported.
Portable lowering remains retained after the accelerated candidate failed its
frozen complete-operation requirement. Arbitrary SPIR-V conformance, a qualified
W8A8 model and a whole-application advantage remain open. Vulkan stays active.

## Packed integer correctness

The [packed-integer checkpoint](../../reports/maintenance/20261011-wgsl-packed-integers/README.md)
implements the packed signed/unsigned byte family through shared typed lowering
and constant evaluation, and exposes its native language feature. It repairs
normalized packing instruction selection and floor-based rounding. Independent
CPU references and ordinary AMD/Vulkan submission, completion, and mapped readback
qualify the retained fixtures. MSL/HLSL translation is covered separately;
physical Metal/D3D12, accelerated integer-dot lowering, and inference advantages
remain unqualified. Retained Dawn normalized-packing failures are control outcomes,
not a performance comparison or full-provider conformance verdict.

## Independent graphics screen closed

The [Three.js fog-scattering screen](../../reports/browser-compiler/20261004/three-screen/README.md)
retains generated WGSL and matching Gaussian-family native captures. It identifies
no worthwhile automatic transformation; Doe emits the blur fragments unchanged.
Cached/incomplete engine timestamps limit pass attribution, and independent A/A
frame differences reverse. No image oracle or application advantage is qualified.
The browser delivery prototype is preserved. This compiler experiment stays
closed. The separately selected
[WebGPU application graphics proof](../thesis.md#graphics-proof-families) requires
new campaign contracts and provider evidence; it inherits no qualification here.
The new screen plan and derived summary are schema-backed repo-only diagnostics.

## Browser shader attribution

The [paired direct-WGSL control](../../reports/browser-compiler/20261004/paired-output/README.md)
uses independent browser processes, balanced label/phase order, declared warmup
and process-clustered paired uncertainty. Numerical checks pass; A/A stability
and shader acceleration remain unestablished. The unsigned strength-reduction
candidate stays closed without promotion. Package delivery is unchanged.

## Browser compiler prototype

The [Doe-assisted WebGPU experiment](../../reports/browser-compiler/20261004/README.md)
shares a compiler-owned WGSL rewrite between a native emitter and bounded Worker
WASM. An explicitly injected package adapter prepares shaders; the browser owns
execution. Numerical, cache, switching and failure evidence is retained alongside
slower cohorts. A material application advantage remains unestablished. This
prototype neither replaces `navigator.gpu` nor qualifies native Vulkan or Metal.

## Identifier eligibility

The [operation follow-up](../../reports/benchmarks/amd-vulkan/20261004-operation-timeline/README.md)
preserves identifier admission while separately measuring compilation and
execution. New alternating compiler samples do not consistently reproduce the
earlier apply-forces slowdown; the earlier observations remain unresolved.
No compiler nonregression or generated-program improvement is established.

The [identifier and subgroup checkpoint](../../reports/benchmarks/amd-vulkan/20261004-identifiers-subgroups/README.md)
repairs declaration and parameter admission, with exact parser spans and owned
public diagnostics. Language keywords, reserved words and prohibited underscore
spellings reject; contextual names and valid aliases remain admitted. Existing
fixtures that incorrectly used `alias`, `shared` or `target` now use legal names
while retaining their pointer, barrier and atomic checks. Physical computation
and rendering pass on Doe and pinned Dawn. This does not qualify all identifiers,
name resolution, directives, or WGSL conformance.

## Vulkan preparation

The [entry-point reflection investigation](../../reports/benchmarks/amd-vulkan/20261002-preparation/README.md)
retains compact binding metadata with owned translation results, and derives
specialized bindings from specialized IR. The [adapter selection follow-up](../../reports/benchmarks/amd-vulkan/20261002-device-selection/README.md)
removes duplicate Vulkan instance and physical-device selection from device
request. The unchanged application comparison supports a local process-median
preparation gain; complete WebGPU conformance, tail improvement, compiler
allocation counts, and generated-SPIR-V execution improvement remain open.

## Function emission and ordinary Vulkan queries

[Typed render recording](../../reports/maintenance/20260928-render-recording/README.md)
now consumes prepared index bindings through ordinary native submission, fixing
direct indexed draws that ignored the adapter's buffer handle. The recorder
borrows explicit inputs while the existing owner retains allocation and completion.

The [SPIR-V ownership checkpoint](../../reports/maintenance/20260928-spirv-ownership/README.md)
places instruction storage and cleanup in a typed owner while preserving distinct
invalidation rules and IR reference semantics. Selected artifacts retain byte
parity; allocation failures and physical mutation/branch/loop output are checked.
The named pointer-alias failure in that checkpoint is corrected in the
[pointer and public-path follow-up](../../reports/maintenance/20260928-pointer-public/README.md).
WGSL address-of and dereference now retain distinct IR meaning through SPIR-V,
HLSL and MSL emission. Direct and named pointer mutation, member/index access,
branches and prohibited scalar arguments have focused checks; the ordinary
package path also verifies physical output. This does not qualify every WGSL
pointer program or target device.

The [public query checkpoint](../../reports/maintenance/20260928-production-query/README.md)
exercises ordinary WebGPU recording, native submission, logical visibility across
draws, resolve and pixel readback. These local checks do not qualify the full
query validation surface or establish application performance.

## Ordinary Node shader semantics

The Node provider no longer substitutes host-generated clear, fill, or texture
dimension results, and native bytes own buffer readback. Vulkan automatic-layout
dispatch retains bind-group layout metadata; failed construction releases partial
references. The public regression exercises adversarial sources, submission paths,
mapped writes, rendering, and caller layout release. SPIR-V storage structs with
runtime-sized arrays now form direct blocks; independent artifact validation
caught the invalid nesting despite correct results on the observed driver.

Current diagnosis, acceptance commands, original failures, and native identities:
[`shader semantics evidence`](../../bench/out/maintenance/20260919-shader-semantics/README.md).
The current [follow-up](../../reports/maintenance/20260928-pointer-public/README.md)
reran that public suite and resolved its render-output failure. The package
adapter now normalizes sequence-form clear colors and applies the default color
write mask; Vulkan records integer clear values with the target format's
component kind. Clear-only and fragment output passed physical readback.
This repair does not replace accepted package binaries, establish performance,
qualify non-Vulkan hardware, or complete the architecture review queue. Current
batch selection belongs to the
[bounded Zig review plan](../../config/zig-review-plan.json), not this checkpoint.
Native object state separation, artifact output ownership, and strict installed
resolution remain separate architecture obligations.

## Immediate-data admission

Native immediate-data calls now reject unsupported shader-visible payloads
through device validation scopes and invalidate their command or bundle
recording. Non-zero immediate-data layouts fail before allocation or binding
retention. Zero-byte calls at the empty layout's origin remain harmless.
Payload execution is unsupported; former proc-surface diagnostics did not
establish shader-visible behavior. The capability inventory, spec index, and
generated reports reflect that distinction.

Acceptance: `bench/out/compute-program/20260906-immediate-admission/README.md`.
No backend gains immediate-data execution through this correction.

## Active pass ownership

The encoder's recording state now identifies its active pass. End unlocks the
encoder; nested passes, encoder copy/query commands inside a pass, finish with
an open pass, repeated end, and calls through an earlier ended pass invalidate
recording. Releasing the caller's pass reference does not imply end. Draw state,
bundles, pass queries, immediate-data entrypoints, and debug-marker entrypoints
check the same owner before accessing retained pass state.

Canonical regressions, the failing pre-fix C-boundary reproduction, corrected
physical execution, and exact-package qualification are indexed at
`bench/out/compute-program/20260906-pass-lifecycle/README.md`.
This is pass-lifecycle acceptance, not complete WebGPU validation: debug-group
nesting, query semantics, descriptor validation, and capability coverage still
need their respective tests and implementation.

## Recording failures and submission ordering

Ordinary recording preserves allocation failures and owned dependencies. Buffer
copies validate device, usage, aligned ranges and aliasing before allocation;
empty and whole-size requests share that admission. Native fused constructors
retain their disjoint-alias and omitted-copy contract. Queue submission checks
all retained resources before executing any buffer in the batch, including bind
groups and bundles. Query commands share the typed lease list. Texture destruction
invalidates execution/writes while retained owners preserve backing allocation;
caller release and unmapping before submission preserve valid work. Acceptance:
`bench/out/compute-program/20260907-submit-availability/README.md`.
Earlier copy admission: `bench/out/compute-program/20260907-buffer-copy-admission/README.md`.

Vulkan buffer/image copies execute at their recorded queue position without CPU
staging. Both directions share mip-relative extent, block, layer, stride, and
last-accessed-byte validation. Texture copies can feed resident storage and a
dependent dispatch; mapped readback receives explicit transfer visibility.
Abandoned recordings do not execute, and padding remains untouched. Copy-only
textures and their WebGPU views allocate no Vulkan image views; the physical
fixture also runs with synchronization validation enabled.
The WebGPU C bridge preserves origins and aspects; shared admission rejects
invalid descriptors before retention. Array, volume, and depth/stencil evidence:
`bench/out/compute-program/20260907-texture-copy-regions/README.md`.
This does not establish full conformance, concurrent queue safety, physical
Metal/D3D12 behavior, or a performance advantage.

## Transactional fused command construction

The native fused compute entrypoints now use a typed recording builder that
reserves storage before taking resource references. Failed construction releases
all earlier commands and dependencies; only a completed command buffer is
published. Its allocator remains attached through final cleanup. The C boundary
reports the original failure through the device's existing error scopes.

Allocation-fault tests exercise object allocation, command/reference list growth,
aliased copy buffers, ownership transfer, and abandoned construction. Native
scope tests check failed-copy diagnostics and cleanup. A direct C regression
executes the single and batched native constructors after rejected construction,
releases caller state before submission, and checks independent integer outputs.
It uses the same library bytes as retained-package qualification; the addon's
similarly named helper uses ordinary encoding and is separate evidence.
Fused-constructor acceptance: `bench/out/compute-program/20260906-recorded-allocation/README.md`.
Ordinary recording is covered by the checkpoint above.

## Depth attachment ownership

Native Vulkan execution binds the application's retained depth texture and view
instead of allocating an unrelated target for each draw. Internal commands
carry attachment identity, load operations, and clear values. Draws, later
passes, and read-only depth use preserve the existing state; an empty clear
pass resets it explicitly. Borrowed attachments remain owned by the native
command-buffer leases, and temporary backend targets retain separate cleanup.

Descriptor snapshots and render attachments use the same texture-parent
allocation identity rule. Recycled generations, changed images, and another
parent cannot satisfy a retained view's binding. The regression checks depth
occlusion across draws/passes, read-only depth, empty clears, caller release,
and readback from the application's depth texture.
Source, native traces, tests, and retained packages are indexed at
`bench/out/compute-program/20260906-depth-ownership/README.md`.
The physical image regression covers depth; stencil operations, depth-only
passes, store/discard initialization, multisampling/resolve, broad view-range
validation, and other backends still require their own acceptance evidence.

## Color attachment preservation

Native Vulkan recording now distinguishes the first recorded attachment use
from API draw-count accounting. The initial draw honors the declared color load;
later direct and bundled draws preserve previous color writes. Empty passes
also preserve existing color when `load` is requested. Render-pass dependencies
derive their source scope from the existing texture-layout owner.

The native-addon regression draws adjacent regions, loads them through an empty
pass, releases caller references, and checks the submitted pixels. The failing
reproduction, source correction, native checks, and exact-package qualification
are indexed at `bench/out/compute-program/20260906-render-load/README.md`.
This checkpoint concerns existing color attachments. Broader depth/stencil
behavior, store/discard initialization, resolve behavior, render queries, and
broader render-pass conformance remain separate correctness work.

## Deferred rendering and native ownership

Vulkan draws are recorded as owned command snapshots and executed during queue
submission. Render passes and bundles retain pipelines, bindings, attachments,
vertex/index/indirect buffers, and their encoder/device dependencies. Caller
reference release is distinct from explicit destruction. The native-addon
regression writes vertex data after recording, releases caller references, and
checks the submitted image for direct and bundled draws.

Vertex-format ABI interpretation has one typed owner checked against the pinned
header. Vulkan buffers include native vertex/index usage, and rendering receives
physical synchronization validation. Qualification rejects native validation
errors even on successful process exit. The failing and corrected runs are at
`bench/out/compute-program/20260907-render-validation/README.md`.
Render shader copies publish transactionally. Metal preserves its retained layout
and prepared vertex layouts. Atomic reference leases do not establish concurrent
queue safety.

Earlier ownership evidence: `bench/out/shader-ownership/20260906-owned-diagnostics/README.md`
and `bench/out/compute-program/20260906-render-ownership-qualified/summary.json`.
This targeted image test does not establish full render-pass conformance,
attachment load/store and resolve behavior across multiple draws, render query
coverage, or physical Metal/D3D12 execution.

## Explicit shader failures and owned diagnostics

Reflection, required WGSL retention, and compiler diagnostics are repaired
through their native and compiler owners. Focused regressions exercise valid
empty interfaces, allocation failures, extraction capacity, source-context
retention, and concurrent compiler requests. The migration contract lives in
[shader compiler architecture](../shader-compiler-architecture.md).

Declared module initializers now evaluate or report a typed failure; unsupported
expressions cannot silently become zero. Scalar/vector constant bit counts and
partial-fold cleanup are covered by
`bench/out/compute-program/20260907-constant-initializers/README.md`.

Metal libraries have device owners and independent shader leases. CPU reference
accounting and Vulkan qualification do not establish physical Metal behavior:
`bench/out/shader-ownership/20260906-owned-diagnostics/README.md`.

## Compute arithmetic and model acceptance

The versioned SPIR-V policy preserves operand order, scalar fusion, and
innermost loops containing multiple dot products. Retained Doe packages pass
the frozen model numerical checks against the source-built Electron Dawn
control through canonical qualification and loaded-library checks. Its existing
mapping correction transfers from HoloScript; the
unmodified npm control still fails at Electron's external-buffer boundary.
Reproductions, independent kernel references, package checks, and control
identities: `bench/out/external-projects/doppler/20260907-multi-dot-p0-qualified/README.md`.
This does not establish a model performance advantage or universal conformance.
Earlier allocation/fusion corrections and unchanged resident simulation oracles
remain at `bench/out/compute-program/20260905-resident-fusion-correction/`.

## Current boundary

- Doe has source-preserving WGSL lowering and backend emit paths for Metal,
  Vulkan, and D3D12/DXIL.
- Browser-corpus and CTS-subset evidence exists, but it does not establish full
  WebGPU conformance or a general Doe-over-Tint claim.
- The retained model path passes its frozen oracle against explicitly selected
  P0; this does not promote its shared-contract or performance release lanes.
- TSIR status lives in [`tsir.md`](tsir.md).

## Active blockers

- Extend accepted downstream shader coverage beyond the retained corpus;
  universal shader support is not established by its passing result.
- Publish broader CTS evidence before using conformance or replacement
  language.
- Make compiler and runtime failure diagnostics preserve the original typed
  cause throughout package and native boundaries.

## Ground truth

- C compiler checks: [owner-specific targets](../../runtime/c/compiler/README.md)
- Retained Zig compiler checks: `zig build test-wgsl` from `runtime/zig`
- CTS ledger: `config/webgpu-cts-evidence.json`
- Compiler evidence: schema-registered artifacts under `examples/` and
  `bench/out/`
- Historical entries:
  [`archive/2026-04-to-2026-07-compiler-and-webgpu.md`](https://github.com/doerun/doe/blob/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/docs/status/archive/2026-04-to-2026-07-compiler-and-webgpu.md)
