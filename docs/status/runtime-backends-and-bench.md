# Doe status: runtime backends and benchmarks

Benchmark discovery and current coverage route to the generated
[family overview](../../reports/benchmarks/CURRENT.md). The
[inventory owner](../../bench/inventory/README.md#storage-migration) defines compact
storage, expanded-reader compatibility and receipt provenance; historical evidence
keeps its original scope.

## Trace timing audit, 2026-11-27

At `cfd8a4e0b1102f9489fc2d19efa09f570539abfd`, the compare and single-runtime
selectors accepted three row indices (`0`, `1`, `2`) as nanosecond timestamps.
Both returned `0.000002 ms` when the recorded process wall interval was
`125 ms`. The regression uses that input in both entry points.

The retained-report check searched tracked text under `bench/out/`, `reports/`,
and `docs/` for either legacy source label, `doe-trace-window` or
`trace-window`, and the corresponding window fields. The check also read
1,844 gzip or tar-gzip blobs, including 7,009 archived text entries, and the one
XZ archive. It found no retained report selecting the fallback in that scope.
Reports outside these tracked paths require their own provenance check.

Use measured execution durations for operation comparisons. Process wall
duration has its own label and requires the same measurement scope on both
arms. Row indices establish order. Any receipt selecting either legacy
window label needs a matching measured-duration receipt or a rerun before
it supports a performance claim.

## macOS C package consumer check

At `cfd8a4e0b1102f9489fc2d19efa09f570539abfd` the Darwin public export named
`libwebgpu_doe.dylib`, while the C builder produced `libwebgpu_doe_c.dylib`.
At `ac95c498b851bcc5e5e70f1671193439c9532cd5`, the C stage manifest supplies the
Darwin platform and architecture, library filename and pinned `webgpu.h`
SHA-256 to staging and resolution.

A fresh Apple Silicon build at that revision packed the wrapper and platform
tarballs and installed both into empty projects. Node v22.20.0 and Bun 1.3.10
resolved the package's public export to the installed `doe-c` provider and each
returned `[2, 4, 6, 8, 10, 12, 14, 16]` from the first kernel. Both installations
used the same tarball SHA-256 values.

| Tarball | SHA-256 |
| --- | --- |
| `doe-gpu@0.5.2` | `4277f338e4568066e21f695d76ae5020068bace81a5b3ca50efcc29e7de3ed03` |
| `doe-gpu-darwin-arm64@0.5.2` | `74d8a52fada94a2be4a2a86f4d77b169b75c3e9855387ec808581ca8c6b2b3e2` |

The public Node and Bun package entry points also ran two nondefault
specializations of one WGSL shader on that same C library. Both matched
the 18-word oracle and reported provider `doe-c`.

## Windows native correctness boundary

The C D3D12 initialization audit was pinned to `cfd8a4e0b1`. The Windows SDK
frontend fixtures exercised initialization staging, recording and queue rejection
with controlled outcomes after the repair in `f250c414e3`. The public CPU WARP
workflow failed the same atomic-result assertion at word 110 on both revisions.
At `8268234408`, the Windows Node addon, first kernel, and override checks
passed on CPU WARP. The public C atomic assertion still failed, and physical
D3D12 release qualification is open.
[Pinned baseline run](https://github.com/clocksmith/fawn/actions/runs/46056656323)
[Repair revision run](https://github.com/clocksmith/fawn/actions/runs/46056082216)
[Latest CPU WARP run](https://github.com/clocksmith/fawn/actions/runs/46058677324)

The native Windows lane exercises the bounded D3D12 copy and scalar-storage
compute subset, including ordered buffer clears, described in the [runtime contract](../../runtime/zig/README.md#windows-d3d12-recorded-compute-subset).
The [copy fixture](../../runtime/zig/tests/d3d12_buffer_readback.c),
[fixed-array fixture](../../runtime/zig/tests/d3d12_compute_readback.c),
[runtime-array fixture](../../runtime/zig/tests/d3d12_runtime_array_readback.c),
[automatic-layout fixture](../../runtime/zig/tests/d3d12_auto_layout_readback.c), and
[buffer-clear fixture](../../runtime/zig/tests/d3d12_clear_readback.c)
check independent readback oracles, ordering, ownership and rejected operations.
The [command-consumption fixture](../../runtime/zig/tests/d3d12_command_consumption.c)
checks duplicate/reused command-buffer rejection, unchanged readback and queue
recovery with a fresh command buffer. Shared native admission consumes failed
batches too; physical qualification of this lifecycle fix is D3D12-specific.
The [parity boundary](../../runtime/zig/README.md#windows-buffer-clear-parity-boundary)
separates exercised contracts from retained unsupported and unverified surfaces.
This is a local native correctness boundary; it does not qualify the complete
WebGPU surface, package integration, browser execution or performance.

The `doe-gpu` Node addon builds on Windows with the pinned Zig C compiler and
runs ordinary buffer upload, compute and readback through this subset. Package
integration on D3D12 is not qualified: texture, timestamp, render, aggregate
storage-type, wider binding-shape and multi-entry paths, and Windows provider
identification, still fail the package integration suite. A
source-matched Windows Dawn control and qualified package bindings remain
prerequisites for a paired application comparison. Windows Chromium source,
build prerequisites and provider-ownership acceptance remain separate blockers
for the [browser lane](../../browser/chromium/acceptance.md). No Dawn speed win
or Fawn browser qualification follows from these native fixtures.

The [indexed workgroup atomic boundary](../../runtime/zig/README.md#windows-indexed-workgroup-atomics)
adds native signed/unsigned load/store and captured-index correctness. The CLI
fixture additionally checks indexed shared-array arithmetic, bitwise and exchange
RMW operations with independent old/new outputs and a contention oracle.
Indexed shared-array compare-exchange additionally checks semantic result fields,
failed comparisons, operand evaluation and contention through D3D12's strong
primitive. Storage atomics, wider pointer shapes and full compute parity remain
unverified; CLI acceptance does not widen the public-ABI fixture claim.

## Windows benchmark parity boundary

The [backend catalog](../../bench/workloads/metadata/backend-workload-catalog.json)
owns generated Windows, Vulkan and Metal workload views. Windows extended rows
include directional scaffolding; their presence is neither native feature
acceptance nor a measured comparison. The Windows smoke view shares atomic
compute and buffer upload with the Vulkan/Metal smoke views, substitutes pipeline
stress for their render row, and does not establish coverage of either extended
catalog. The [shared evidence runner](../../bench/runners/run_recomposition_backend_evidence.py)
selects only the atomic-compute row. Public-ABI correctness fixtures above and
these native CLI workloads exercise different consumers.

| Gap | Required evidence before comparison |
| --- | --- |
| Native executor readiness | [Windows preflight](../../bench/runners/preflight_d3d12_host.py), built Doe CLI and source-matched Dawn control, physical adapter and fallback identity |
| Atomic compute and pipeline stress | Existing command files and independent output hashes; the bounded public-ABI scalar kernel cannot substitute for workgroup atomics or the multi-binding matrix shader |
| Upload/readback | Exact output and completion checks; an upload-only command without an output oracle cannot qualify a complete application transfer |
| Texture, render, indirect dispatch and mapping coverage | Preserve each existing workload contract, admit required features and output checks, then add the Windows catalog mapping through its generator |
| CPU, memory and performance | Matched BEE adapter/driver, inputs, validation, cache, warmup and timing scopes; collect full operation wall, selected timing, process CPU/RAM and GPU memory with measurement overhead disclosed |

The [bounded native CLI storage path](../../runtime/zig/README.md#windows-native-cli-storage-boundary)
executes the unchanged atomic workload with its independent exact-output oracle.
The [CLI fixture](../../runtime/zig/tests/d3d12_cli_storage.py) also checks handle
rebinding, dependent repeats, pipeline reuse, nonzero input, partial and chunked
buffer writes, and rejection recovery. The unchanged three-binding matrix stress
workload and independent nonzero identity/dense inputs now exercise read-only and
writable storage together, including layout switching and rejected access/alias
recovery. Sparse group-0 slots within 0 through 7 retain exact register/table
identity, mixed access, binding-order independence and dense/sparse layout reuse.
Invalid slots, missing shader bindings and aliases retain separate status and
submission recovery checks. Broader catalog coverage remains outside the accepted boundary. Process exit or a successful
dispatch without explicit output-oracle validation is insufficient. Bounded HLSL
control-flow checks also retain for-loop increments and the correct continuing
break target across nested loops and switches. Explicit block and case scopes
preserve local shadowing while loop-body declarations remain visible to their
continuing clause. Stable names for colliding locals prevent a shadowing
`continue` site from capturing the continuing clause's original variables.
Cross-backend confirmation remains separate from these physical D3D12 outputs.

A source-matched Windows Dawn control remains absent. The
[bootstrap](../../bench/tools/bootstrap_dawn.py) needs an explicit compatible
revision and both `dawn_perf_tests` and `webgpu_dawn_shared` targets on Windows:
the performance binary alone does not provide the delegated runtime DLL.
The [comparison lane](../../bench/native-compare/compare.config.local.d3d12.smoke.json)
must also establish actual Dawn provider ownership without fallback. Qualify
that provider under matched conditions before paired timing; new build-tool or
dependency installation requires the user's scoped approval. Native correctness does not
establish a measured performance win or complete backend parity.

The current smoke configuration disables resource sampling and claimability;
its receipts alone cannot support CPU/memory or release-speed claims. Freeze
cold preparation separately from resident operation, retain raw samples and
failed attempts, and apply the [performance contract](../performance-strategy.md)
before interpreting any speed ratio. Missing coverage, unsupported features and
unverified behavior are separate from a measured performance loss. Physical
Metal confirmation belongs on an authorized Mac; cross-machine raw timings
cannot establish Windows parity. Browser/Fawn acceptance remains a separate lane.

## Qwen Metal correctness

Native Metal limits now use the actual device, and WGSL lowering preserves
lexical blocks, helper declarations, unsigned constants, helper workgroup
captures, and abstract-integer expressions. Regressions live in
[buffer limits](../../packages/doe-gpu/test/integration/test-integration-metal-buffer-limits.js)
and [shader semantics](../../packages/doe-gpu/test/integration/test-integration-nested-blocks.js).
[Doppler's retained investigation](https://github.com/clocksmith/doppler/tree/main/artifacts/qwen08-perf-20261015)
contains complete generation, cancellation/reuse, failed attempts, and binary
identity. This establishes scoped native correctness; it does not establish a
performance win, Chromium acceptance, or another platform's qualification.

## Chromium foundation acceptance

The [hierarchy](../../GOALS.md#acceptance-hierarchy) and `gpuFoundation` in the
[strategy contract](../../config/doe-product-strategy.json) define the objective;
its assessments remain unestablished. The
[maintainability contract](../../browser/chromium/acceptance.md#maintainability-acceptance)
now requires explicit patch, build, rebase, backend duplication, build/test cost
and ownership/diagnostic evidence. A frozen qualification contract with numeric
bounds and a version sequence, executable admission and candidate-bound receipts
are still required. Strategy/schema checks provide no physical qualification.
Existing proof campaigns and browser milestone receipts retain their meaning;
none is promoted by this intent change.

The [local Mac comparison disposition](../../browser/chromium/artifacts/20261016-m3-current/disposition.json)
retains earlier provider diagnostics, and the newer
[Fawn 158 comparison](../../reports/benchmarks/fawn-vs-chromium/20261102/README.md)
measures the built macOS browser (`158.0.8108.0`) across Stock Chromium,
`Fawn + Dawn` and `Fawn + Doe`. With an app-staged C runtime closure
(`stage-app-runtime.mjs` at `22c6d4113`), `Fawn 158` passes `--sandbox true --strict`
`dawn` and `doe` smoke (compute, render, render bundle, indirect draw, timestamp
query, external-image copy, external-texture import, canvas context presentation,
prismatic lifecycle and clean browser close), governed `auto` fallback to `dawn`
under `DOE_BROWSER_DISABLE_DOE_RUNTIME=1` or missing-library controls, and
fail-closed rejection (`requestAdapter() === null`) when `--use-webgpu-runtime=doe`
is forced with an unavailable provider or `--disable-webgpu-doe`. The [bridge](../../browser/chromium/patches/README.md) retains Dawn's outer
wire and validation wrappers. Direct Doe wire ownership and a complete
application performance win remain open. The November comparison predates the
zero-size buffer mapping fix. Four of five Doe cases passed on that binary;
the [regression](../../browser/chromium/tests/zero-size-buffer.mjs) checks the
patched browser, including unmap followed by render submission.

A [three-arm Metal shared-weight comparison](../../artifacts/metal-shared-weights/README.md#both-sites-generating-at-once)
records concurrent generation on two public WebLLM sites. The sampled
whole-browser memory peak was lower with upload sharing than in either
control on the tested Mac. The report details output differences, starting
swap usage and memory sampling limits. Broader performance and direct wire
ownership require their own evidence.

## Roadmap proofs

[Three proofs](../thesis.md#three-proofs) select current work; all are
unestablished. Doe has promising execution evidence, not the final objective.
- **Proof 1, current Doe against Dawn on the initial qualification target:**
  the native and package rows in `reports/claim-index.json` predate current code
  and need re-running and auditing; complete Doppler generation waits for an
  uncontended GPU window (see the complete-generation campaign below).
  The [drop-in phase attribution](../../reports/benchmarks/amd-vulkan/20261029-dropin-phase/README.md)
  compares Doe C with source-built Dawn on three Node5 workloads, with phase
  splits, balanced pairs and an A/A control. Power-sized reruns (`M7R-2`,
  `M2R-2`) and a combined candidate ran across nine valid post-reboot windows
  under a measured contamination gate: `M7R-2` passed its rule, `M2R-2` passed
  its primary complete-operation rule while missing its separate upload-latency
  rule, and the combined candidate beat Dawn on warm and complete operation
  across all three workloads while missing its image teardown allowance (`1.107`
  against `1.05`) and vector upload rule (`1.114`). On `2026-10-31`, commit
  `fccbd09f5` integrated `doe_vk_resource_profile_select` in
  [`device_selection.c`](../../runtime/c/backends/vulkan/src/device_selection.c)
  (`DESCRIPTOR_BLOCKS` for `vendorID == 0x1002`; `DEVICE_LOCAL_HOST_WRITES` only
  when the first `DEVICE_LOCAL | HOST_VISIBLE | HOST_COHERENT` heap is `>= 4 GiB`),
  and commit `952ad3321` verified the `256 MiB` discrete-BAR split on
  [`windows-amd-host`](../../reports/benchmarks/windows-amd-vulkan/20261030-dropin-phase/README.md).
  Opt-in candidate controls (`DOE_VK_RESOURCE_AMD_CANDIDATE` in
  [`doe_vk.h`](../../runtime/c/backends/vulkan/include/doe_vk.h), exposed through
  `VK_PROFILE_ADD` / `VK_PROFILE_CLEAR` in
  [`runtime/c/native/Makefile`](../../runtime/c/native/Makefile) while keeping
  `doe_vk_resource_profile_select` defaults unchanged) and the matched-Dawn
  drop-in, Doppler-generation, and graphics sequence in the
  [AMD Vulkan rerun runbook](../amd-vulkan-rerun-runbook.md) are prepared for
  physical proof once `amd-host` is free: as checked on `2026-11-10`, two active
  foreign `amdgpu` DRM processes hold GPU contexts at `8.42%` host CPU, above the
  `3.0%` quiet-start gate, `5.0%` window-validity ceiling and
  zero-foreign-DRM-client requirement. Retained Zig is unsupported there. Native
  phase evidence remains diagnostic, not the unchanged-application win.
- **Proof 2, current Metal confirmation:** the local Mac is reachable and the
  comparison disposition above records current browser diagnostics. Historical
  upload rows still need fairness audits, and the Node ONNX Runtime tail loss
  remains unresolved. The new browser measurements do not discharge native,
  package, application or sandboxed-browser acceptance.
- **Proof 3, integrated comparison:** see [the Fawn status](fawn-workspace.md).

## Graphics proof readiness

The [D4DA world harness](../../bench/external-projects/d4da-world/README.md)
now exercises the existing Three.js application unchanged through a visible
Chromium window. Local runs under `bench/out/graphics/20261015-d4da-dawn-verified/`
retain its independent planar-terrain pixel oracle, live canvas screenshots,
frame cadence, CPU work, queue completion, preparation, process/DRM memory
observations and explicit device destruction. This is a Dawn diagnostic baseline;
whole-scene correctness, deterministic cross-provider inputs, observer calibration
and forced-Doe ownership are not admitted. Headless captures omitted the terrain
despite completed GPU work, so the executable runner requires a graphical display.
Captured application shaders exposed the scalar-factor `mix` lowering failure
tracked in [compiler status](compiler-and-webgpu.md#d4da-graphics-compatibility).

The [selected WebGPU graphics family](../thesis.md#graphics-proof-families)
requires new frozen campaign contracts and executable admission checks. The
existing [Three.js screen](../../bench/external-projects/three-webgpu-screen/README.md)
supplies pinned application inputs and observation tooling; its failed
attribution remains closed. Proof 3 separately freezes a Three.js workload in
the [integrated contract](../../config/fawn-doe-integrated-comparison.json),
whose build gate and campaign are unchanged.

The [image lab](../../bench/browser/fixtures/fawn/fawn-image-lab.html),
[particles](../../bench/browser/fixtures/fawn/fawn-heavy-particles.html) and
[fluids](../../bench/browser/fixtures/fawn/fawn-prismatic-fluids.html) contain
WebGPU paths. These are reusable application inputs, not qualified provider
comparisons. The [render oracle runner](../../bench/tools/run_browser_render_oracle.py)
provides a separate correctness harness. Missing acceptance work includes
freezing the selected cases and oracles, binding real Doe/Dawn providers,
excluding fallback, measuring texture upload through actual presentation, and
admitting frame tails, preparation, CPU and GPU memory under matched controls.
Wider Chromium rendering has no selected Doe integration in this family and
remains later work; page-WebGPU receipts cannot qualify it.

## Doppler-driven Vulkan engineering

The [benchmark guide](../../bench/README.md#choose-the-benchmark) routes
application confirmation, independent transfer and focused attribution through
existing owners. CLI dispatches preserve their frozen policies; available
profiles do not establish executed or accepted results. The installed generation
memory policy remains distinct from a new complete-generation latency campaign.

The [AMD projection cost diagnostic](../../reports/maintenance/20261012-amd-projection-cost/README.md)
preserves the historical executor and adds a separate resident-transfer
boundary with mandatory status validation, complete-output controls and host/GPU
attribution. Retained Tint and Doe programs execute exactly through the selected
AMD Doe runtime. Instrumentation perturbation, A/A variation and foreign GPU
clients prevent selecting a performance correction or promoting a speed claim.
Reserved-hardware calibration precedes unchanged Node generation and ONNX
transfer; the supplied W8A8 model remains quality-rejected.

The [Intel projection interchange and acceleration experiment](../../reports/maintenance/20261011-intel-vulkan-projection/README.md)
records the user-selected Intel Vulkan hardware scope, exact native projection
output and actual imported shader custody. The acceleration candidate is rejected
and removed. The supplied model's failed quality gate and absent measured
application advantage leave complete-generation and unrelated-workload transfer
unqualified. The matrix timings are diagnostic; no compiler or runtime speed
claim is promoted.

The [current Doppler compiler compatibility repair](../../reports/maintenance/20261011-native-doppler-compiler/README.md)
corrects integer-search instruction emission and returning/nested switch lowering.
The [installed Node memory campaign](../../reports/maintenance/20261011-doppler-generation-memory/README.md)
passes unchanged output, cancellation, subsequent generation and teardown through
explicit Doe and Dawn providers on the tested AMD Vulkan host. Doppler's sampled
logits consumer now releases its owned buffer, including sampling failures;
resident active capacity stops growing without changing weights or context.

The frozen primary process-RAM improvement is not established. Foreign Chrome
GPU activity makes the measured timings ineligible, and the retained comparison
also fails a Doe load-latency regression bound. The resource-ownership correction
does not promote a RAM or speed claim. Browser contribution and unrelated
application memory transfer remain gated on local advantage. No new optimization
is selected from these results; Vulkan remains active.

The [current-source mapping repair](../../reports/maintenance/20261010-doppler-map-callbacks/README.md)
restores synchronous host readback after deferred callback delivery. Frozen Doppler
generation cases, cancellation/reuse and native rendering/command lifetime checks
pass on the tested Vulkan host. The subsequent [queue-completion correction](../../reports/maintenance/20261010-queue-completion/README.md)
fixes a host rejection during Doppler's device-loss cleanup. Unchanged generation
and cancellation/reuse pass without the prior deferred-destruction warning;
arbitrary driver loss and full application leak qualification remain separate.

Doppler is the first engineering consumer. The [descriptor-retirement candidate](../../reports/benchmarks/amd-vulkan/20261010-doppler-descriptor-retirement/README.md)
is rejected: baseline stability and material complete-generation admission failed.
Its patch is archived and the prior descriptor-retirement mechanism remains active.
API destruction cost did not translate into an accepted algorithmic gain. The
separate memory campaign above preserves this rejected decision. External
recruitment is separate adoption work, not an engineering gate. Closed reuse
experiments stay closed and Vulkan remains the active backend.

## ONNX Vulkan evaluation delivery

The [evaluation release](../../reports/releases/20261009-onnx-vulkan-evaluation/README.md)
packages the qualified native library and existing ONNX provider integration.
Deterministic archive reconstruction and an isolated fresh installation pass
initialization, callbacks, lifecycle, unchanged application output and negative
controls. Loaded native libraries and shader/submission journals bind actual Doe
execution. The [installation contract](../onnx-vulkan-installation.md) owns the
public evaluation boundary; npm and browser surfaces are separate.

The exact archive now has [public repository distribution](../../reports/releases/20261009-onnx-vulkan-evaluation/publication/README.md)
and [anonymous download verification](../../reports/releases/20261009-onnx-vulkan-evaluation/publication-download-verification.txt).
This adds public byte custody without rebuilding binaries or changing the original
local qualification. External operator reproduction, additional hosts and voluntary
retention remain open. No application advantage is promoted; prior campaign
verdicts remain preserved. The operator handoff is ready for any eligible external
consumer. The Doppler engineering work above is selected independently; no new
ONNX optimization campaign is selected.

## Bounded ONNX Vulkan device lifecycle qualification

The [device lifecycle campaign](../../reports/benchmarks/amd-vulkan/20261008-onnx-vulkan-device-lifecycle/README.md)
extends the callback evidence with descriptor-based destruction notifications,
issued loss futures, external-reference teardown and release-safe error pipelines.
Native resource leases retain backend cleanup while logical destruction blocks
new work. Pinned Dawn controls, canonical runtime checks, callback regressions and
unchanged SqueezeNet/MatMul/Add pass against the same immutable Vulkan build.

The [contract migration](../native-device-lifecycle-contract.md) preserves earlier
reports and unfavorable experiments. No material application advantage or general
conformance is promoted. Failed-creation WaitAnyOnly delivery, instance abandonment,
real driver loss, submitted-work interruption and other backends remain open.
Metal, D3D12, browser switching and closed browser transformations stay deferred.

## Bounded ONNX Vulkan callback qualification

The [callback campaign](../../reports/benchmarks/amd-vulkan/20261008-onnx-vulkan-callbacks/README.md)
qualifies the named adapter/device, compute-pipeline, mapping, error-scope, queue
and compilation-information delivery paths on the tested AMD host. Instance-owned
future routing, requested callback modes, error recovery and callback resource
cleanup pass pinned Dawn controls and unchanged SqueezeNet/MatMul/Add with CPU
fallback disabled. Native disabling and oracle controls remain sensitive.

The [contract migration](../native-callback-contract.md) preserves earlier reports
and their rejected/no-candidate performance decisions. No speed claim is promoted.
The successor above qualifies its bounded descriptor-loss and destruction paths.
General callback conformance, instance abandonment and submitted-work interruption
remain open.
Metal, D3D12, browser switching and closed browser transformations remain deferred.
No successor performance or compiler campaign is automatically selected.

## Completed ONNX CPU attribution

The [bounded CPU investigation](../../reports/benchmarks/amd-vulkan/20261008-onnx-vulkan-cpu-attribution/README.md)
qualifies diagnostic sampling of the existing source-matched SqueezeNet consumer
on the tested Vulkan host. Independent original-process controls, instrumentation
overhead, recovery, actual native work and disabling/oracle controls pass.
Binding creation, compute recording, retirement and common driver work contribute
to CPU cost. No general correction demonstrates the frozen predicted application
advantage; the investigation stops without a runtime patch or speed claim.

The [diagnostic contract](../onnx-vulkan-cpu-investigation.md) distinguishes accepted
call-site sampling from rejected intrusive timing controls and exploratory source
custody gaps. Timer overruns, candidate-frame uncertainty and stripped symbol
limitations remain explicit. General callback conformance and submitted-work
interruption remain open. The completed campaign below retains its original
negative decision. No successor campaign is active.

## Independent ONNX integration

The [completed Vulkan campaign](../../reports/benchmarks/amd-vulkan/20261005-onnx-vulkan-campaign/README.md)
qualifies the pinned procedure-table integration and the existing upstream
SqueezeNet application on the tested AMD host. Recoverable descriptor and failed
initialization controls, successful reuse, complete WebGPU operator placement,
native disabling controls, the independent numerical oracle, and isolated
application replay pass. Doppler's retirement repair retains ownership through
its own completion boundary or confirmed loss and releases buffers exactly once;
installed generation and reopening no longer emit the reproduced warning.

The matched source-built Dawn comparison completes with rejected material advantage.
The primary gain and CPU regression fail the frozen acceptance rule. Raw warm and
cold processes, A/A controls and unfavorable results are retained. The corrected
cache-scoped cohort drives the decision; the earlier HOME-cache mismatch remains
retained diagnostic evidence. Operator-inclusive
profiles do not justify a general performance correction. The subsequent CPU
investigation uses permission-preserving user-space sampling; kernel profiling
remains unavailable under the host policy. No performance patch or speed claim is promoted.

The application supplied a new concrete unchanged-WGSL integer-dot reproduction.
The general SPIR-V lowering correction passes compiler/runtime and physical
checks before measurement. Browser transformations remain closed. Callback/future
conformance beyond the tested paths, submitted-work interruption, other hosts,
registry delivery and upstream adoption remain unqualified. Metal, D3D12 and
browser switching stay deferred; no successor campaign is automatically selected.

The [original proc-table report](../../reports/benchmarks/amd-vulkan/20261005-onnx-proc-adapter/README.md)
retains its exact source/native hashes and historical verdict. Its original
verifier passes against the retained source snapshot and custody; current source
changes do not rewrite that evidence. See the [campaign contract](../onnx-vulkan-campaign-contract.md)
for the additive diagnostic/status migration and the published-core versus
source-built-provider boundary.

## Retained stock Chrome native investigation

The [native-boundary investigation](../../reports/browser-runtime/20261005-stock-chrome/README.md)
establishes launcher-assisted loading and correct independent Doe Vulkan
computation inside Chrome's GPU process in the tested configuration. The page's
request still uses Dawn; webpage-originated native replacement remains
unimplemented. Earlier wire-client attribution and failed loader, sandbox, driver
and table controls remain retained. Unchanged sandbox protections, live switching
and preservation of existing devices were not established.

Webpage-and-WASM-only constrains the installation-free compiler route. The
authorized native-loader investigation permits additional local software; that
route is not invalidated by the compiler route's delivery restriction. Browser
WASM can own shader processing through exposed WebGPU while the browser owns
native execution. No supported page API for installing a native provider was found.

Browser replacement stays retained groundwork until explicitly reopened. Its
[first acceptance test](../browser-lane.md#native-replacement-acceptance) must trace
an ordinary webpage's device creation, compilation, submission, mapped readback
and destruction through Doe, with a disabling control that fails the page's
operation. Compatibility and acceleration require separate evidence.

## Independent installation

The [standalone generation installation](../../reports/benchmarks/amd-vulkan/20261005-installed-generation/README.md)
uses the accepted retained Vulkan library, independently installed packages,
verified local Gemma assets, and the unchanged CPU output/stopping oracle.
Its isolated consumer performs offline dependency reconstruction, fresh generation,
cancellation/reuse, actual native-loading observation, and named installation
failure checks. Checkouts and external networking are inaccessible during
execution. This qualifies the retained Linux snapshot on the tested host; registry
release, another operator's reproduction, performance superiority, and leak-free
native teardown remain separate. The previous generation experiment remains
closed and unchanged. The completed ONNX Vulkan campaign's disposition is recorded above; no
replacement optimization campaign is active.

## Application selection after submission attribution

The [native full-generation campaign](../../reports/benchmarks/amd-vulkan/20261004-doppler-generation/README.md)
now closes with a rejected completed-small-buffer reuse candidate. Public Doppler
generation matches the independent CPU token, complete-stream and stopping oracle
on Doe and pinned Dawn; cancellation settles and subsequent generation succeeds.
The candidate reduces observed buffer-creation overhead but fails frozen
first-token gain, initial tail and control requirements. Experimental production
policy and ownership metadata are restored. Complete-generation control instability
prevents attribution of lower completion samples. No new runtime superiority is
established. Raw cohorts, the patch, failed checks and passing UMAP/rendering
correctness regressions remain retained. Vulkan was the permitted backend for
this pass. D3D12 is selected for qualification but not qualified
([strategic constraints](../../GOALS.md#strategic-constraints)). Browser discovery
remains closed.

The [binding-cache pass](../../reports/benchmarks/amd-vulkan/20261004-binding-attribution/README.md)
closes the UMAP binding-optimization line without a production candidate.
Lower-level owned descriptors already reuse unchanged resources across public
submissions. Changed-binding controls exercise necessary preparation and retained
state restoration on Doe and pinned Dawn. UMAP remains a regression workload.
The [addon experiment](../../reports/benchmarks/amd-vulkan/20261004-operation-timeline/README.md)
stays rejected. No new application-performance advantage is established.

The frozen full-generation contract is distinct from retired comparisons and
earlier Electron qualification. The existing review plan closes its bounded batch
after the recorded candidate rejection; complete Vulkan review remains unfinished.
Doppler's product work remains independent of Doe. The earlier compiler timing
discrepancy remains open; identifier admission and hoisting/subgroup rejections
are preserved.

## Current boundary

The [initial qualification target](../../reports/benchmarks/amd-vulkan/20261014-initial-qualification-target/README.md)
freezes this AMD Strix Halo workstation as an unqualified engineering target. Its
qualified Node baseline (Doppler with the pinned Dawn control) is the next
DoeRuntime step and is not established. When the target was frozen, foreign GPU
clients were active (desktop compositor, Chrome, a model-serving Node process,
another Doppler check), so baseline timings would be ineligible.

The baseline stays blocked until a coordinated reserved-GPU window; no
contaminated run is forced. For that window:
- owners finish their tests
- the Reploid participant drains its admitted work before contribution stops
- browser and desktop GPU activity is closed only with explicit approval
- a console session alone does not establish exclusivity

Within the window, in order:
1. Qualify exact Doe and Dawn outputs, cancellation, reuse and cleanup.
2. Establish identical-build stability.
3. Run the balanced, uninstrumented generation comparison with its predeclared
   cases.

The tooling for steps 2 and 3 is connected but has not run. The [complete-generation
v2 campaign](../../bench/external-projects/doppler-generation/README.md#complete-generation-campaign)
schedules identical-byte A/A labels and both providers in the frozen balanced
order. It refuses to start while foreign GPU clients are active. Its analyzer
admits a valid baseline only with qualified providers, bound receipts, no foreign
GPU activity and A/A intervals inside the frozen band for every case. If any A/A
case fails, it withholds every Doe-versus-Dawn statistic. It makes no
performance claim. It still needs an explicitly reserved GPU window: Reploid
native participants and long-running Chrome GPU processes hold the device, and
they are not stopped until their owners settle their work.

One quiet invocation is not a reproducible baseline. The frozen hardware
identity and existing acceptance thresholds apply unchanged, and current evidence
establishes no application advantage. The complete-system alternative (Chromium
plus pinned llama.cpp, N0) has not run.

The [strategy contract](../../config/doe-product-strategy.json) separates compiler
and runtime adoption and records the comparison classes; current work follows the
[three proofs](../thesis.md#three-proofs) and the
[backend focus](../../GOALS.md#strategic-constraints). Initial ONNX execution and local isolated
installation are established by the reports above. External reproduction,
material application advantage, retained adoption, and complete transfer remain
unestablished. No successor performance campaign is automatically selected.

Retain the combined Vulkan memory policy, bounded completed-allocation reuse,
writable-mapping repair, and failed-flush shutdown correction. The larger
compute-pool allowance remains rejected under the frozen UMAP regression bound;
the synchronization candidate also remains rejected. Dawn parity and UMAP
equivalence are unestablished. Latency bands require the predeclared summary
convention; neither allocation reductions nor selected local improvements prove
a general application advantage.

[Memory-policy evidence](../../reports/benchmarks/amd-vulkan/20260926-memory-policy/README.md)
and [shutdown/reuse evidence](../../reports/benchmarks/amd-vulkan/20260926-shutdown-reuse/README.md)
own those dispositions and raw observations. Unknown completion retains
synchronous ownership; a driver that never establishes completion or device loss
can block destruction. Confirmed device loss permits terminal cleanup, not
successful execution. Injection is distinct from physical hardware loss.

## Evidence boundaries

- [Program qualification](reusable-compute-programs.md) separates ordinary WebGPU,
  declared programs, installed packages, and browser integration. Electron main
  execution grants no renderer or browser credit. Node reranker qualification
  does not qualify the browser-only embedding Capsule or complete document search.
- The broader shader-semantics suite now passes render readback through the
  current package, native and Vulkan path. The earlier failure and its correction
  are retained in the [pointer/public-path follow-up](../../reports/maintenance/20260928-pointer-public/README.md).
  The same report records two unchanged UMAP comparisons with pinned Dawn.
  Selected-operation latency changed rank between runs; Doe's clean-process
  latency and peak process-tree RSS were higher in both. No material application
  advantage is established. The [Vulkan preparation investigation](../../reports/benchmarks/amd-vulkan/20261002-preparation/README.md)
  corrected asymmetric provider loading and retained entry-point reflection.
  The [adapter selection follow-up](../../reports/benchmarks/amd-vulkan/20261002-device-selection/README.md)
  removes repeated instance creation and physical-device selection on device
  request; alternating unchanged UMAP cohorts support a scoped process-median
  gain while tail and material advantage remain unestablished. The
  [submission investigation](../../reports/benchmarks/amd-vulkan/20261004-submission/README.md)
  retains shader-owner metadata reuse and native phase observations. Its
  alternating application cohorts preserve correctness but do not establish a
  repeatable application gain or Dawn superiority. The
  [generated-execution investigation](../../reports/benchmarks/amd-vulkan/20261004-generated/README.md)
  rejects loop-invariant hoisting after repeated complete-operation regression,
  while retaining the independently reproduced private-zero initialization repair.
  Fewer final instructions did not establish a GPU execution gain. The next
  transformation requires a recoverable execution cost with a measured application
  contribution. The [identifier and subgroup follow-up](../../reports/benchmarks/amd-vulkan/20261004-identifiers-subgroups/README.md)
  repairs declaration admission. Normalizing subgroup width removes the retained
  register-count gap, but the width experiment establishes no repeatable ordinary
  application benefit. The existing production subgroup policy remains selected;
  identifying a justified generated-execution improvement remains open.
  ONNX Runtime substitution remains an independent
  integration investigation.
- Native coverage requires retained executable hashes, successful physical work,
  backend/driver identity, and replay. Sample-based rows remain diagnostic until
  they satisfy [coverage policy](../../config/native-backend-coverage-matrix.json).
- Native/package candidates require retained archives and source-bound hashes.
  Historical reports lacking that custody cannot qualify a new candidate.
  Physical Windows execution and the Apple runner's candidate artifact remain
  separate dependencies. Deno/wgpu driver identity remains an admission gap for
  strict AMD package comparison.
- [External-project evidence](../../reports/ecosystem/) retains terminal ownership
  decisions and negative controls. Compatibility does not reopen adoption claims.
  DoeProof permission and workspace-sealing diagnostics do not establish complete
  operating-system isolation. Doppler's retired performance family and unresolved
  diagnostic transcript localization remain separate from non-Doppler evidence.

## Admission blockers

- No external application has completed material-outcome, accepted execution
  ownership, independent repeat use, and release admission together. The
  declared program matrix does not inherit credit from compatibility receipts.
- Application latency, peak GPU memory, concurrency, crash/hang behavior,
  physical device loss, and leak evidence must satisfy the promoted workload's
  release requirements. Explicit device destruction is a bounded lifecycle test.
- Clean installation must be qualified on each supported host/backend tuple.
  Local tarball qualification does not establish registry publication, npm
  authentication, or independent customer reproduction.
- The production signer registry remains a separate admission requirement.
  Self-consistent unsigned or untrusted signed receipts cannot establish trust.
- CTS coverage must complete the policy-defined required query scope before
  supporting conformance language. Subset runs remain diagnostic.
- Chromium runtime integration remains experimental distribution work. Browser
  smoke and local builds
  do not establish a release-class archive or replace native/package evidence.
  Current browser obligations are routed through [`../browser-lane.md`](../browser-lane.md).
- Recomposition evidence must bind the frozen candidate, matching native ABI,
  backend-local physical host, and approved source digest. The current owner is
  [`runtime-architecture-audit.md`](runtime-architecture-audit.md).
- Performance remains advisory under `config/gates.json`; claim-bearing rows
  still require same-work, timing-scope, reliability, and suspicious-win checks.

## Ground truth

- [Claim index](../../reports/claim-index.json) and its referenced sidecars own
  public verdicts; narrow backend results do not establish broad superiority.
- [Replacement frontier](../../config/dawn-replacement-frontier.json) routes native,
  package, CTS, browser, and drop-in evidence.
- [Support matrix](../doe-support-matrix.md), [workload admission](../workload-system.md),
  and [performance strategy](../performance-strategy.md) own qualification rules.
- [Implementation peers](../implementation-peers.md) is generated from the peer
  registry; inventory does not imply runnable or qualified coverage.

## History

The [previous backend status snapshot](https://github.com/doerun/doe/blob/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/docs/status/archive/2026-09-27-runtime-backends-and-bench.md)
retains prior cohorts, branch dispositions, package checkpoints, and earlier
archive navigation. This cleanup reruns no GPU comparison and promotes no claim.
