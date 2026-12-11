# Doe process law

This is the normative process contract. Exact commands and platform procedures
live in `docs/operator-runbook.md`, `bench/README.md`, topical runbooks, and
executable `--help`. Checked-in schemas and policy assets remain authoritative
for their fields and values.

## Development verification

- During development, choose checks for the changed behavior: syntax/type checks,
  existing focused tests, or a local visual check. A command list is not a requirement
  to run every suite before each commit, push, or ordinary application deployment.
- Do not automatically run full repository suites, broad browser/device matrices,
  GPU/model campaigns, benchmarks, or full release qualification. Run them when
  explicitly requested or when a named correctness question cannot be answered by
  focused checks; state that reason before starting.
- Config-contract, mirror, drift, and freshness checks run only when the change
  edits what they check. Don't add tests that just restate another file or pin
  config literals. Time-box long processes.
- Once relevant checks pass, continue. Repeat or broaden verification only after
  another relevant change, a failure, or a concrete unresolved concern.
- For documentation-only edits, inspect the diff and changed links. Do not run
  application, GPU, browser, or benchmark suites for prose changes.
- For ordinary deployments, build the changed artifact where needed and check the
  affected route after deployment. Deployment alone does not require a new release
  qualification campaign.
- Keep existing acceptance thresholds and release-qualification requirements.
  Report exactly what was checked; focused development checks do not establish
  numerical qualification, performance, multi-device support, or full acceptance.

## Continuous integration

Ordinary pushes to `main` and pull requests run one focused CPU job in
[CI](../.github/workflows/ci.yml). The compiler job builds the C compiler shared library with the
owner's strict GCC flags, link the existing native consumer against it, and
compile the unchanged residual WGSL kernel. The consumer asserts successful
compilation, SPIR-V header/size, entry point, workgroup size, and all three
bindings' names, access modes and layout. Reproduce it from the repository root:

```sh
make -C runtime/c/compiler -j2 build/native_consumer
runtime/c/compiler/build/native_consumer bench/inference-pipeline/kernels/residual.wgsl
```

This is a host-side shared-library/ABI smoke, not GPU execution, full WGSL
semantics, production promotion or release qualification. There is no matrix,
external SDK download, model call, or service credential in this build job.
The benchmark inventory/view and C proc-surface regression controls, the import
and component ownership checks, and the generated inventory freshness check
(`python3 bench/cli.py inventory --check`) no longer run automatically; a stale
inventory does not fail CI. The [benchmark front door](../bench/README.md)
owns those local commands.

The separate [publication hygiene](../.github/workflows/publication-hygiene.yml)
guard rejects newly added ignored files and newly added private-home-path
lines against the PR base or the actual push-before commit. It fetches complete
history and fails closed if that base cannot be resolved. Initial pushes with
an all-zero base scan the complete tree (and all added filenames). Manual
`workflow_dispatch` runs the existing full private-path scan; pre-existing
historical findings are not waived or rewritten. Reproduce the incremental
privacy lint with `python3 scripts/check-publication-hygiene.py --base-ref <commit>`;
omit the option for the full scan. Existing path patterns and exemptions are
unchanged; this is a private-path lint, not a credential/secret detector.

The existing Zig compiler, Lean proof, JavaScript package surface, Windows
package and upstream quirk-mining workflows are now manually dispatched; their
commands and assertions are retained. They no longer run automatically on
push/PR or the mining schedule. Explicitly run the relevant workflow or focused
owner command when changing that surface. Full compiler/runtime suites,
JavaScript package contracts/packing, Lean verified builds, Windows SDK/package
checks, browser/platform matrices, physical GPUs and performance remain outside
the ordinary build smoke. Existing release, signed passport and physical-runner requirements are
not relaxed. No secret detector or security setting changes. A green smoke is not evidence
that any of those separate checks passed.

## Strategy and comparison clarification

The [acceptance hierarchy](../GOALS.md#acceptance-hierarchy), represented by
`gpuFoundation` in the strategy contract, defines the Chromium GPU foundation
objective. Existing proof campaigns remain separately frozen. Foundation
acceptance requires the [maintainability evidence](../browser/chromium/acceptance.md#maintainability-acceptance)
alongside correctness and performance: patch scope, reproducible builds,
upstream-version rebases, backend deduplication, bounded build/test costs and
reviewed ownership/diagnostics. Collect it during integration. Missing frozen
bounds, executable admission or candidate-bound receipts blocks this acceptance;
schema validation or historical milestone labels cannot supply it. Ordinary
development continues to use focused checks, not repeated full qualification.

[GOALS.md](../GOALS.md) owns the goal, adoption and backend constraints;
[the thesis](thesis.md) owns the technical rationale and the
[three proofs](thesis.md#three-proofs) that select current work. The
[strategy contract](product-strategy-contract.md) documents their
machine-readable form and migrations.
[Comparison classes](performance-strategy.md#comparison-classes) distinguish
unchanged-application replacement from fixed-operation/shader experiments.
Existing gates and frozen contracts retain their meaning. Any future campaign
that permits different internal execution paths must encode its obligations and
validate work elimination before promotion; this clarification cannot override
failed checks or alter historical verdicts. Schema, component, policy, and
link checks validate the documentation/configuration migration. It changes no
runtime ABI, model arithmetic, numerical thresholds, or release evidence.

The [graphics families](thesis.md#graphics-proof-families) require separate
admission: direct WebGPU application graphics under proof 1, then wider Chromium
rendering after measured integration selection. New graphics campaign contracts
and executable gates must freeze and verify correctness, provider ownership,
complete-frame timing, preparation, CPU and GPU memory obligations before
promotion. Existing generation and proof-3 contracts are not amended by this
selection. Page-WebGPU ownership alone cannot qualify Skia, Viz, ANGLE or media
paths, including Graphite's separate use of Dawn.

## ONNX Vulkan campaign migration

The [campaign contract](onnx-vulkan-campaign-contract.md) governs the additive
proc-bridge error query and explicit source-Dawn control, typed campaign evidence,
and preserved historical receipts. Its semantic verifier is required alongside
schema, compiler/runtime, safety, numerical and isolated deployment checks.
Rejected material advantage remains a completed evidence decision, not a release
speed claim. Both native implementations keep their own preparation and
synchronization under equivalent application conditions.

The [CPU investigation contract](onnx-vulkan-cpu-investigation.md) adds bounded
diagnostic sampling and a separate frozen candidate-admission rule. Its semantic
verifier must replay retained raw populations and the stopping decision alongside
schema and recovery controls. Diagnostic admission cannot promote a performance
claim or reopen the completed campaign's decision.

The additive [ONNX Vulkan installation contract](onnx-vulkan-installation.md)
requires deterministic manifests and archive bytes, verified installation,
loader-observed native identities, shader/submission journals, independent
numerical checks, callback/lifecycle fixtures and negative controls against the
exact delivered library. Input acquisition can use a verified previous package;
consumer execution never requires producer directories. Schema admission,
semantic evidence replay and installation integrity regressions are blocking
for this evaluation distribution. Local qualification does not establish an
external reproduction, adoption or application advantage.

## Canonical intent contract

Doe does not add a second free-form run-intent field. Executable intent is the
workload tuple:

```text
immutable inputs + oracle + executor + correctness/claim policy + required evidence
```

An `operationKind` may be derived for routing, but it must not duplicate or
override workload policy. Timing is evidence carried by a workload; it does not
make an unverified workload claim-bearing.

Component intent is recorded in `CATSCAN.md` files; consult the relevant
charter when you need its contract. If work changes a component boundary,
update the affected charter in the same change and regenerate
`docs/component-index.md` when its indexed maps change. The CATSCAN checker
validates retained maps and references, not a pre-edit reading chain. See
[component-map guidance](component-charters.md).

## Stage order

This sequence governs evidence promotion and release. Development, prototypes
and ordinary commits use focused verification and can iterate before the full
promotion sequence is available. Every promoted change follows this order:

```text
Mine -> Normalize -> Verify -> Bind -> Gate -> Benchmark -> Release
```

1. **Mine** records upstream behavior and immutable provenance.
2. **Normalize** converts mined behavior into strict, versioned Doe contracts.
3. **Verify** proves, guards, or rejects the normalized behavior.
4. **Bind** maps accepted contracts to runtime/compiler implementation points.
5. **Gate** checks schema, correctness, trace, verification, and any
   claim-specific obligations.
6. **Benchmark** measures only workloads that passed the required earlier
   stages.
7. **Release** publishes only evidence-bound artifacts that satisfy the
   declared promotion policy.

A later stage never excuses or overrides an earlier-stage failure. Rejected,
guard-only, diagnostic-only, and incomplete artifacts must remain visibly
classified and cannot be promoted by benchmark results.

## Workload and evidence law

- Improvement agents operate offline. Candidates cannot alter frozen oracles,
  workloads, or acceptance thresholds to gain promotion. Independent tests and
  comparisons govern acceptance; ordinary application execution uses selected
  versions without requiring the evaluator or silently rewriting runtime policy.
- Systematic Zig review records file, directory, internal relationship,
  cross-directory, and system passes independently in the
  [review ledger](../runtime/zig/reviews/README.md). Entries are append-only and
  source-bound; completed lower-level reviews never replace examination of a
  higher-level contract. Stale, partial, and blocked coverage remains explicit.
  Review coverage complements the existing blocking gates and does not certify
  correctness or performance.
- Owned Zig formatting is a blocking build/test obligation under the configured
  toolchain. The canonical `fmt-check` step covers the runtime tree while
  excluding vendored sources, caches, and installed outputs. Naming, cohesion,
  and lifetime review remain separate obligations in
  [`../runtime/zig/STYLE.md`](../runtime/zig/STYLE.md); a formatter does not
  establish them. Build refactors preserve generated options and their
  configuration failure boundaries across the supported build variants.
  The canonical test suites apply `-Dtest-filter` consistently; filtered
  verification records the selected test names and executed count and cannot
  substitute for the full suite. Required build-input failures identify the
  path and underlying error.
- A workload declares immutable input identity, oracle, executor, policy,
  required artifacts, and evidence extensions.
- Correctness precedes performance interpretation.
- Package comparison admission checks declared readback modes, observed readback
  scopes and plan identities alongside effective-path and output equivalence.
  Equivalent command-materialization and completion scopes are grouped explicitly;
  optional telemetry and a historical verdict cannot replace current admission.
- Calibration, candidate execution, and evidence replay must bind the same
  explicit experiment and invocation policies. A warmup revision requires fresh
  accepted-package A/A qualification; coherent output under a different policy
  cannot inherit a previous calibration.
- Application evidence retention applies its declared free-space admission and
  lossless sharing at child-process boundaries. Interrupted output remains
  failure evidence. Retention and observer receipt writes must not replace a
  valid receipt with a partial write, and their work stays outside application
  timing.
- Command ingestion derives canonical names from the command contract and
  exhausts command kinds in parsing and payload cleanup. Alias coverage and
  ambiguity fail compilation; allocation failures retain their original cause.
  Core and full dispatchers also reject omitted execution handlers at compilation
  according to that contract's scope. Isolated production builds must reproduce
  missing-handler failures without adding a parallel handler registry.
  Operation accounting is mandatory command metadata, with payload field/type
  checks and a checked owner for dynamic async capabilities. Isolated contract
  mutations must reject missing rules, incompatible count fields, and misplaced
  dynamic policies; independent count and capability regressions preserve the
  existing trace accounting. Generated-code and build-cost observations bound
  the use of compile-time dispatch without claiming application performance.
  These structural checks do not replace allocation and behavioral regressions.
- Retained prepared-operation payloads require a defined cloning rule. Typed
  data pointers, lengthless pointers, and untagged unions cannot silently cross
  that boundary; opaque handles preserve their external ownership obligations.
  Slice alignment and sentinels survive copying. The generated test inventory
  registers snapshot lifetime and allocation-failure coverage, and isolated
  compile checks reject unsafe fields added to the actual operation contract.
- Native callback dispatch transfers pending records before invoking foreign
  code, and synchronizes shared registration and future identity. Reentrant
  registration and concurrent producers require behavioral regressions; a
  locked producer alone does not establish safe callback delivery. The callback
  module is registered in the generated test inventory; filtered acceptance
  records the executed-test summary.
- Quirk selector changes preserve scope membership, profile filtering, ranking,
  first-input ties, match counts, and proof/action decisions. Characterize both
  builders against retained decisions and exercise allocation failure before
  measuring preparation. A selector microbenchmark does not establish GPU or
  application latency, and compile-time specialization must also account for
  generated code and build cost.
- Toggle registry generation validates the versioned configuration during the
  build and emits immutable runtime entries. Build-parser allocation failures,
  decoded strings, invalid classifications, and generated-value parity remain
  blocking regressions. Runtime lookup preserves case-insensitive first-match
  behavior and explicit unknown results without initialization or fallback
  state. Device matching is still evaluated against the actual runtime profile.
- Declared reusable-program evaluations freeze numerical oracles before tuning,
  measure preparation separately, include persistent/batched incumbent controls,
  and test reset, source/shape updates, cancellation, and recovery. Package
  receipts describe submitted work; native journals and independent output
  oracles must substantiate execution. Host command recording does not establish
  reusable GPU command buffers, external adoption, or a performance advantage.
- GPU-recorded program evidence must bind a native preparation event to every
  replay submission, preserve source/backend identities, and validate output
  independently. Interleaved programs, ordinary execution, updates, and device
  destruction exercise retained resource ownership. Evaluation policy selects
  the percentile estimator; changing it cannot reinterpret historical results.
- Native pipeline reuse requires exact identity checks and a device-owned
  lifetime. Regression evidence checks actual handles and GPU output across
  independent bindings, creator teardown, shader/layout changes, allocation
  failure, and device isolation. Public resource counters alone do not establish
  native pipeline reuse or reduced useful-operation latency.
- Pipeline and layout hashes only locate candidates. Active, hot, and spilled
  compute cache hits must check complete shader, entry-point, layout, and
  effective subgroup identity. Collision regressions record distinct shaders
  together, replay their exact output, and exercise policy changes and invalid
  entry points without discarding previously owned state.
- Browser claim admission and readiness reporting consume the same receipt
  validators under `bench/browser/release/`; path/hash checks and execution,
  comparison, proof-page, and gallery responsibilities remain separate.
  The Python import boundary protects this package from path mutation while
  preserving the existing directly executed browser gate commands.
- Readiness accepts CTS receipt version 2 only after reconstructing its
  published subset with the canonical receipt builder. Published artifact bytes,
  identity, source hash, and selected query coverage must agree. Version 1 keeps
  its legacy complete-ledger comparison; stale historical receipts cannot
  inherit corrected status. This correction changes no receipt fields or
  release eligibility rules.
- Buffer registry publication must be reserved before initialization can queue
  GPU commands. Replacement drains prior work and preserves the old allocation
  until creation succeeds. Allocation-failure regressions verify that failed
  publication cannot leave unowned initialization work and that retry/readback
  still succeeds.
- External declared-program fixtures retain pinned shader and oracle source,
  toolchain, input bytes, and expected outputs before provider audits. The gate
  checks every reference, declared input extent, and complete oracle coverage.
  Exact observables and independent absolute/relative tolerances cannot be
  weakened to a generic numerical comparison. Batched ordinary controls execute
  every adaptation pass used by the prepared program. Fixture execution alone
  does not promote an external application or establish adoption.
- Queue-ordering repairs require a regression with a separate asynchronous
  producer submission and readback submission, plus the original external
  reproduction. Host-visible memory does not waive GPU execution dependencies.
- Shader reflection must publish complete metadata or preserve a typed failure.
  Allocation-failure and capacity regressions distinguish errors from valid empty
  interfaces and verify subsequent valid compilation. Owned compiler diagnostics
  must survive concurrent failed and successful requests. Legacy last-error
  adapters have a per-thread boundary lifetime. Device-owned Metal library
  caching requires independent shader leases, exact source/configuration checks,
  rollback, and teardown tests; physical Metal qualification remains separate
  from allocator and reference-accounting tests.
- Rendering ownership regressions record work, release caller references, write
  inputs after recording, and submit later. Direct and bundled draws must produce
  the accepted pixels through native readback. Releasing a reference is distinct
  from explicit resource destruction. Vertex-format ABI values must match the
  pinned WebGPU header; backend conversion remains local. Render shader-code
  retention must roll back each failed allocation before publishing the pipeline.
  Vulkan buffer allocation must include the vertex/index usages consumed by
  native rendering, including after storage promotion. Retained-package direct,
  indexed, bundled, and depth/load regressions must also pass synchronization
  validation when that layer is enabled. Package qualification rejects native
  Vulkan validation errors in either captured stream even when the process
  returns success. This tightens admission behind the existing report schema;
  it does not assert that runs without the layer received Vulkan validation.
  These regressions do not qualify untested attachment, query, or driver-loss
  behavior.
- Strict resident-state updates require an instance- and revision-bound reset
  assessment before replacement allocation. Regressions must cover declined,
  approved, stale and forged approvals, identical-size format changes, version
  downgrade, and failed preparation with the original state still executable.
  Earlier descriptor versions retain their documented update behavior.
- Live-edit applications preflight candidates against frozen independent tests
  outside the process owning active state. Candidate authors supply WGSL, not
  replacement acceptance code. Obsolete candidates, numerical rejection, exact
  reset decisions, activation failure, cancellation, and reopening require
  regressions across the actual package boundary. Continued simulation during
  preflight does not imply asynchronous pipeline creation during activation.
  Bounded submissions and process deadlines do not imply GPU kernel preemption.
- Shader compilation failures preserve the responsible compiler stage, cause,
  and available WGSL source location through native wrappers and
  `getCompilationInfo()`. Regression coverage checks that subsequent compilations
  cannot overwrite a failed module's diagnostic. Graphics translation ownership
  is checked with allocation accounting when a module has multiple entry points
  for the same stage; stage output is emitted once and transferred to the native
  shader module without leaking the original allocation.
  A declared module initializer must produce an evaluated constant or a typed
  compilation failure. Missing initializers retain their permitted zero/default
  semantics; an unsupported expression cannot be mistaken for an omitted one.
  Constant bit-count builtins must preserve scalar and vector values, and failed
  composite folding must release every partially evaluated operand. Canonical
  allocation-failure tests and retained-package dispatch/readback regressions
  cover this distinction. This corrects compilation behind existing WGSL and
  WebGPU interfaces; descriptor and receipt schemas are unchanged.
  Compute loop-control changes require unchanged model checkpoints and logits,
  independent kernel reference checks, and tests that unaffected loops and
  shader stages retain their controls. Numerical experiments must be separated
  from retained-package qualification and performance evidence.
- Native addon pass descriptors are checked against the runtime's pinned WebGPU
  header by `packages/doe-gpu/scripts/build-addon.js`; an ABI layout mismatch
  fails the build. Retained-package qualification exercises timestamp pass
  boundaries, repeated query reset/readback, and exact shader output on each
  selected host. Ordered timestamps alone do not establish calibrated GPU time
  or a prepared-program performance claim.
- Retained-package qualification runs the installed first-kernel examples as
  well as governed candidate and lifecycle fixtures. Examples must validate
  their output and release the device; their library identity must match the
  lifecycle run. The qualifier source and host outputs are retained with the
  package archives.
- Vulkan query results must use the versioned nanosecond contract before any
  GPU consumer or readback. The production conversion shader is compared with
  an independent integer oracle, and physical query intervals are bounded by
  an independent host clock. Receipt version 3 distinguishes normalized Doe
  results from historical native-tick receipts; old evidence keeps its units.
- Vulkan deferred submission bookkeeping must discard a reservation only when
  native submission explicitly rejects it without submitting work. Host/device
  allocation rejection must preserve earlier obligations and allow retry;
  device loss and unknown results retain potentially submitted obligations.
  Timeline creation errors propagate instead of silently selecting fences.
  Host elapsed-query conversion masks counter wrap to the queue's valid bits
  and rejects invalid calibration or overflow. Shader-file reads preserve I/O
  and allocation errors; sibling SPIR-V lookup changes only the filename suffix.
  Surface capability queries require a native surface. Callers must preserve
  typed failures across these boundaries. Executed checks and unresolved lifecycle
  findings are routed through [architecture status](status/runtime-architecture-audit.md).
- Compute descriptor version 2 adds explicit invocation/program buffer lifetimes;
  native contract version 2 also accepts historical version 1 declarations.
  Receipt version 4 records GPU state provenance separately from known byte
  hashes. The physical program regression must cover omitted-input initialization,
  persistent state, writable inputs, same-device output leases, stale references,
  transactional updates, cancellation, and no-output-readback execution. A
  cancelled submitted resident computation cannot silently continue. These are
  correctness checks; transfer and timing advantages require matched application
  controls and separate evidence admission.
- Resident application comparisons require a separately frozen sequence oracle.
  Fixture version 2 declares initialize-once inputs and program-lifetime buffers;
  every provider uses the same schedule. Evaluation version 4 retains warmup and
  lifecycle invocations so their state generations and numerical results can be
  checked before admitting later samples. Reuploading, clearing, resetting state,
  skipping a generation, or replacing a sequence oracle with its initial result
  fails the evidence gate. Failed numerical outputs and receipts remain retained.
- Vulkan compute and descriptor cache transitions retain the active owner if a
  cache allocation fails. An allocation-fault regression must preserve the old
  handles and allow a later successful insertion and activation. Hashes only
  locate cache candidates: descriptor reuse must also match complete bindings
  and native allocation generations. Physical regressions cover collisions,
  spill, buffer aliases, resource replacement, and orphaned image views.
  Prepared programs reject changed resources before native submission. These
  internal identities preserve the public descriptor and receipt contracts.
- Vulkan upload-pool reuse requires both the requested byte size and a native
  usage mask containing every requested usage bit. Native allocation, binding,
  and mapping failures must release partial acquisitions, including a staging
  source removed from a pool. Fast-buffer growth prepares the replacement before
  retiring the working allocation. Retained native fault sweeps and physical
  copy/readback regressions cover these transitions; see the
  [upload audit](../bench/out/maintenance/20260923-vulkan-upload-audit/README.md).
  Usage metadata is backend-private; public policy and serialized schemas retain
  their existing versions. Completion-failure retirement remains separately
  governed by the resource-lifetime requirements. Failed Vulkan flush/wait must
  retain the owning runtime and every referenced allocation until completion is
  established. Device-idle success or confirmed device loss permits teardown;
  timeout and other unresolved results do not permit pooling or direct release.
  Physical failure injection covers delayed completion, repeated shutdown, and
  device-loss cleanup; reported device loss is not successful execution. See
  [shutdown evidence](../reports/benchmarks/amd-vulkan/20260926-shutdown-reuse/README.md).
- Program close must release native bindings and pipelines as well as buffers.
  Resource-retention regressions keep closed program objects reachable, repeat
  preparation and execution on the same device, and distinguish driver-reported
  allocation totals from residency and peak memory. Destroyed-buffer descriptor
  retirement must preserve unrelated bindings and compatible pipelines. Tests
  also close each recording mode after explicit device destruction; native
  resource references must keep required backend cleanup valid.
  Linux retained-package qualification executes the DRM regression in every
  controlled host, covering timestamp scratch allocations and labeled queues.
- Async pipeline requests own all deferred descriptor data and native resources.
  Allocation and worker-start failures must unwind without losing joined callbacks.
  Hash collisions require exact descriptor comparison; callback results receive
  independent leases. The public C async fixture checks validation, release during
  callbacks, caller teardown, and eventual device cleanup against the retained
  library. Linux package qualification also checks isolated Node workers through
  ordinary, recorded, and native-direct execution, including environment recreation
  while a parent device remains usable. Native symbols stay bound to one loaded
  library per addon; JavaScript references and callback lists belong to their N-API
  environment. These repairs preserve existing public fields and receipt schemas.
- Native command lifetime tests release caller-owned compute state and copy
  resources before deferred use. Recording must preserve those references
  through finish and submission, release abandoned state, and unwind failed
  fused construction. Compute passes and command buffers retain the encoder or
  device needed for cleanup. Explicit destruction remains a separate invalidation
  boundary; this does not admit automatic garbage collection of other objects.
  Fused compute constructors reserve command/reference storage before retaining
  dependencies and publish only after successful construction. Allocation-fault
  tests cover the command-buffer object, list growth after earlier commands,
  aliased copy buffers, abandoned builders, and allocator ownership after finish.
  Native error scopes preserve allocation versus validation failures. These are
  repairs to existing native entrypoints; no public fields or trace schemas change.
  Direct C execution in `runtime/zig/tests/native_recorded_compute.c` must check
  single and batched constructor outputs after caller release. Its library hash
  must match the retained package. The addon's ordinary encoding helper is a
  different path and cannot stand in for this native-constructor check.
  Ordinary buffer copies validate objects, device identity, source/destination
  usage, aligned ranges, and distinct buffers before allocation or reference
  retention. Whole-size requests resolve from the source offset. Empty ordinary
  copies still validate but record no work. Failures poison the encoder and map
  to WebGPU validation scopes. Native fused constructors share range/device/usage
  admission while preserving their explicit disjoint-alias and omitted-copy
  contract. Public signatures and report schemas are unchanged. Regression
  fixtures must declare valid devices/usages instead of bypassing admission.
  Queue submission preflights the entire command-buffer batch before backend
  execution. Typed resource leases expose mapped/destroyed buffers, destroyed
  textures through views and bind groups, expired external textures, and destroyed
  query sets, including dependencies inside render bundles. Query commands retain
  their query through the same lease list used for cleanup and validation.
  Explicit texture destruction invalidates future execution and writes; backing
  storage stays owned until retained views/commands release it. Creating a view
  does not restore a destroyed texture's availability. Unmapping before submission
  permits valid work; caller release does not imply destruction. C-boundary tests
  must verify whole-batch rejection without earlier command side effects and
  successful subsequent work. This migrates internal lease metadata and failure
  handling behind existing signatures; public schemas and receipts are unchanged.
  Ordinary encoder, bundle, and query recording failures must poison recording
  instead of aborting or publishing usable partial work. Fault-injection tests
  cover recording and finish allocations, retained references, invalid bundle
  replay, rejected queue submission, and a subsequent valid encoder. Error
  command buffers cannot enter prepared execution. This changes failure handling
  behind existing WebGPU signatures and error categories; no public descriptor,
  config, trace, or receipt fields are added. Vulkan buffer/image copies in both
  directions execute at submission with prior GPU writes visible at the recorded
  position. Texture-to-buffer copies use the destination GPU resource, including
  unmapped resident storage; they cannot substitute CPU staging or ignore layers.
  Shared layout validation checks the last accessed byte without writing padding.
  Copy-only textures and WebGPU views retain metadata without allocating Vulkan
  image views. Physical transfer acceptance also checks Vulkan synchronization
  validation, including explicit view creation and release.
  Standard WebGPU buffer/image copy descriptors preserve origin and aspect through
  recording and backend execution. One neutral layout contract owns range,
  format footprint, selected plane, stride, and last-accessed-byte decisions.
  The C bridge enforces WebGPU row alignment and omitted-stride rules; the existing
  flattened native entrypoints retain their compact-layout contract. Invalid
  device identity, usage, region, or aspect poisons the encoder before allocation
  or resource retention. Empty copies still undergo descriptor validation.
  Buffer/image recording on unsupported backends fails explicitly. This migrates
  internal command metadata and private Metal bridge arguments; public C exports,
  descriptors, config schemas, traces, and receipts keep their existing shape.
  Regression acceptance covers nonzero origins in array and volume mips, padded
  strides, copyable depth/stencil planes, invalid descriptors, allocation failure,
  and successful work after rejection. Backend plumbing alone is not physical
  platform qualification.
  Native regressions must reject an abandoned-copy side effect, check layered
  readback and resident restore followed by a dependent dispatch, and release
  caller references before submission. Copy completion remains part of the
  recorded submission journal; no separate CPU-readback completion is fabricated.
  A command encoder owns exactly one active pass identity. Pass operations must
  match it; end returns the encoder to open recording, while caller release does
  not end a pass. Nested passes, finish during a pass, encoder commands inside a
  pass, and stale or repeated pass operations invalidate the recording. Canonical
  and native C-boundary tests must check rejected recording and submission, then
  execute valid work on the same device. Debug and immediate-data entrypoints
  must validate pass lifetime before reading its retained state.
  Native shader-visible immediate data is unsupported. Non-empty payloads must
  report `ImmediateDataUnsupported` through validation scopes and invalidate
  command/bundle recording; non-zero `immediateSize` layouts fail before
  allocation or binding retention. Empty calls at offset zero perform no work.
  This replaces validation-only acceptance that never delivered bytes to
  shaders. Signatures and field schemas remain stable, and source capability
  records plus generated reports must distinguish proc wiring from execution.
  Native-direct package tests also reject duplicate and consumed submissions,
  verify writable mapping copy-back and read-only mapping isolation, and require
  mapped-range detachment on unmap. Run the same test in every qualified host.
- Program receipt version 5 overlaps queue completion with readback mapping and
  waits for both. Failure and cancellation tests must preserve ownership until
  both settle, including either callback order and a rejected mapping. Mapping
  belongs to `submitWait`; `readback` covers host copy, decoding, and unmap.
  Earlier receipt versions retain sequential completion semantics. Evaluation
  rejects mixed schedules before computing comparison rows; all providers use
  the same completion treatment.
- Program GPU timing is an explicit evaluation policy. Timestamp pass markers
  must bracket equivalent completion stages, and counter precision must be
  disclosed. The gate recomputes calibrated durations, percentile statistics,
  query readback bytes, and requested allocations. Useful-operation timing
  includes instrumentation; GPU-only intervals cannot replace it.
  Vulkan clock calibration must agree with an independently captured physical
  profile, including adapter identity and compute-queue counter width. The
  policy bounds decimal rounding; an uninitialized nanosecond assumption is
  never a fallback. Pinned incumbent implementation sources must substantiate
  raw-tick versus nanosecond interpretation.
- Buffer allocation policy is versioned in
  `config/vulkan-buffer-memory-policy.json`. Cached memory is a preference;
  coherence and supported memory-type requirements remain mandatory. Validate
  the selection regression and physical ordinary/prepared application controls
  before interpreting an allocation-policy change as an improvement.
  Host-visible compute-buffer allocations prefer device-local memory without weakening host
  visibility or coherence. Eliding storage promotion requires the recorded actual
  device-local property or an explicitly device-local allocation kind; unknown
  properties preserve promotion. Verify mapping, initialization, contents,
  allocation failure, resource identity and final cleanup. The policy migration
  is documented in `docs/upgrade-policy.md`.
  Completed compute-buffer retention uses the policy's fixed byte bound and
  existing per-size pool capacity. Reuse requires known host-visible, coherent,
  device-local properties, matching size and usage, and no pending queue work;
  it renews resource generation and initializes returned bytes. Verify cache
  allocation failure and capacity cleanup independently of application timing.
  Both writable and readable mappings must wait for earlier Vulkan queue use.
  Successful-completion tests do not qualify destruction after a failed flush.
- Backend artifact telemetry snapshots perform no collection. The command
  execution boundary explicitly collects after measuring execution, preserves
  capture/output errors, and retains actual execution counts on collection
  failure. Validate copied-input lifetimes, allocation failure, retry, deduplication,
  and side-effect-free reads. Artifact manifest version 3 distinguishes content
  digests from derived identities and observed source from module labels;
  unobserved stage implementations cannot establish a compiler invocation.
  Historical manifests retain their original meaning. Migration and reproducible
  evidence are in the [common-backend audit](../bench/out/maintenance/20260919-zig-common-audit/README.md).
- Backend selection defaults are generated during the Zig build from
  `config/backend-runtime-policy.json`. Every canonical lane must resolve before
  consumers compile. Validate config admission, compiled/file-loaded parity,
  allocation failure cleanup, and affected native builds. Explicit file loads
  use the same parser and retain their owned policy identity. This source repair
  does not promote newly built binaries or establish a performance improvement;
  see the [policy migration and evidence](../bench/out/maintenance/20260915-zig-file-reviews/backend-policy/README.md).
- Native host command storage uses `config/native-command-storage-policy.json`.
  Validate exclusive loans, allocator identity, idle byte bounds, reference release,
  concurrent access, and final device cleanup. Retain the policy with application
  evidence; compare ordinary operation latency and process memory against the
  previous qualified binary before interpreting removed allocations as a gain.
  Build-selected observations derive their identity and units from the typed
  storage contract and export only after device storage cleanup. Validate actual
  reuse, growth, allocator failures, exclusive loans, and unavailable clocks;
  inspect ordinary builds for removed observation code. The additive policies
  and journal migration are in [command storage development](command-storage-development.md).
  New command-storage candidate decisions require a passing A/A calibration
  gate under the frozen evaluation procedure. Versioned uncertainty checks use
  actual fresh child identities, paired process observations, separate orders,
  and a correction for the complete metric family. A/A null consistency and
  resolution of the regression bands are separate results. Consistent but
  imprecise calibration permits rejection or an inconclusive experiment, never
  promotion. Original raw guards remain necessary. A potential accepted proposal
  must also pass a separate complete confirmation series and the physical replay
  gate. Final review through `bench.gates.command_storage_review_gate` also
  rejects child identities reused between series and overlapping or reversed
  execution boundaries. Evidence replay and execution independence are both
  required; an identity-only check cannot assert acceptance. Previous candidates
  and limits retain their historical meaning.
- Application tail experiments preserve the original comparison and freeze
  thresholds before tuning. Diagnose complete, identified invocations; keep
  allocation growth separate from reuse misses and contended lock waits.
  Optional bounded diagnostics write after measurement and cannot establish a
  performance benefit. Confirm corrections with diagnostics disabled, alternate
  exact packages across fresh processes, and test transfer without retuning.
  Cost acceptance applies the frozen `maximumCostRegression` to invocation CPU
  p50 and p95 as well as startup, preparation, teardown, cold invocation, and
  memory observations. Reporting CPU cost without enforcing that limit cannot
  admit a polling or allocation tradeoff. Preserve prior verdicts when repairing
  an admission gap; record the stricter assessment separately.
  A failed acceptance decision permits no runtime change. Bundle reproducibility
  and an independent operator's reproduction are separate evidence states.
  [Resolution diagnosis](compute-program-resolution.md) compares original and
  extended warmup on the accepted package, then runs separate host and V8
  profiles. Preserve ordered invocations, exact numerical outputs, process
  identity, and the cost of verification between processes. The diagnostic
  gate recomputes projections and rejects changed workload semantics or missing
  treatments. Warmup effects and profiler samples cannot grant promotion;
  procedure changes require fresh calibration before candidate evaluation.
- Vulkan submission diagnosis uses the existing submit breakdown and temporary
  native boundary measurements. Immutable SPIR-V facts may be retained by the
  existing shader owner; effective subgroup policy remains a selection input
  and exact words authorize metadata reuse. The repository-only
  [submission evaluation policy](../config/vulkan-submission-evaluation.json)
  preserves the separately recorded experiment limits and alternating cohort
  order. Record complete operation, fresh-process latency, and memory with
  diagnostics disabled. Zero unavailable counters are not measured zero cost.
  Scoped inspection savings cannot promote a complete application or Dawn
  advantage, and these diagnostic checks do not replace release gates.
- Startup experiments use `config/compute-program-startup-experiment.json`, an
  additive repository-only contract validated through the schema target registry.
  It inherits frozen workload and regression limits while testing provider import
  through device readiness. Require complete alternating cohorts and independent
  cold, warm, preparation, cleanup, invocation CPU, and memory checks. Preserve
  historical tail acceptance. A startup pass cannot promote a Dawn comparison or
  bypass schema, correctness, trace, or verification release gates.
- Native coverage matrix version 2 requires artifact hashes and real execution
  provenance. Schema examples, renamed examples without an execution chain,
  wrong backends, failed/skipped native work, changed binaries, and missing or
  inconsistent traces cannot establish coverage. The matrix gate validates
  native trace replay and execution counts; it does not confer performance or
  package release admission. Regenerate version 1 sample-based rows from
  physical receipts before marking them covered.
- Claim-bearing workloads must emit every evidence extension declared by their
  policy. Missing evidence fails closed.
- Focused module tests are valid executor mechanisms when they provide a
  smaller first-failure boundary or unique oracle sensitivity. Remove one only
  after the workload duplicate-removal gate proves equivalent sensitivity.
- Public claims bind to receipts, source/config identities, execution boundary,
  toolchain identity, and comparability status.
- Dawn execution in a Dawn-vs-Doe comparison is `dawn_delegate`,
  `dawn-perf-tests`, a `dawn_direct*` backend, or a Dawn-role provider in
  [the runtime provider registry](../config/doe-runtime-providers.json)
  (`dawn_direct_vulkan`, the C runtime CLI over Dawn). A Dawn-role trace is never
  Doe execution. When both sides are the C runtime CLI (`doe_c_vulkan` and
  `dawn_direct_vulkan`), both compile the same WGSL through their providers, so
  strict comparison requires equal `shaderSourceReceiptsHash` instead of the
  native SPIR-V artifact match; a Zig Doe trace against either Dawn lane keeps
  the SPIR-V artifact match.
- A claim-bearing external-project report must reference a passing preparation
  receipt that binds the same actor, harness, upstream commit, clean checkout,
  physical support target, toolchain, and Doe/provider artifacts. The release
  gate opens and verifies that receipt; a manifest declaration alone is not
  evidence.
- A Chromium runtime-integration release candidate must bind a complete archive
  manifest and a passing clean-install check. The check extracts the published archive into a
  fresh temporary directory, borrows no package members, runs the packaged
  browser, and verifies forced Dawn and forced Doe WebGPU execution against the
  packaged artifact hashes. A declared launch receipt without that observation
  cannot enter Release.

## Gate policy and failure precedence

- Schema, correctness, trace, and required verification gates are blocking.
- Mixed report globs use the registered explicit kind-to-schema mapping;
  unknown kinds fail before body validation. See
  [schema registry migration](config-schema-enforcement.md#schema-target-registry-migration).
- Claim runs additionally require comparability coherence, structural
  equivalence, timing/sample policy, claimability, and indexed evidence gates
  selected by the claim contract.
- Advisory performance evidence cannot override a blocking failure.
- Fawn workspace behavioral gates are the frozen
  [case set](../config/fawn-workspace-qualification.json). A step's assessment
  may become established only from a full result admitted by
  [the semantic validator](https://github.com/clocksmith/gamma/blob/main/projects/workspace/qualification/validate.js) for
  committed source. That result must have persisted owner generations, identical
  stale-command rejection in every adapter, and completed, failed or unknown
  outcomes retained across restart, consistently across the research,
  form-submission and export workflows.
  [Policy tests](../bench/tests/test_fawn_workspace_strategy.py) require every
  requirement of an established step to be established in the bound verdict.
  Policy projections, development tests, hosted artwork, Chromium receipts and
  GPU results cannot satisfy this gate; native runtime results are not a
  prerequisite for it. Product advantage needs a full run of the frozen
  differentiation suite on committed source that passes its frozen rule, with no
  material regression in the scripted comparison. Workspace completion and
  release claims stay blocked.
- Chromium hooks and browser-runtime integration enter a stage only after
  measured benefits justify their compatibility and maintenance costs under
  [GOALS.md](../GOALS.md#strategic-constraints).
- Unsupported behavior, stale generated artifacts, missing provenance, unknown
  fields, placeholder semantics, and absent proof metadata fail closed.
- Platform-specific lanes may be skipped only when their checked-in policy
  permits that classification; a skip is never positive evidence.
- The first failing obligation is the primary failure. Later failures may add
  diagnostics but must not conceal it.

## Verification precedence

Use the strongest required mechanism declared by the contract:

1. `lean_required` must have current hash-bound Lean evidence. Lean evidence
   covers the retained Zig reference and comparability tooling only; it neither
   qualifies nor blocks the shipped C build
   ([coverage](../pipeline/lean/README.md#what-the-proofs-cover)).
2. `lean_preferred` uses current Lean evidence when available and otherwise the
   explicit governed guard/rejection path.
3. `guard_only` retains the runtime guard and its tests.

Proofs may eliminate runtime branches only when the extracted registry binds
the theorem, classification, mirrored runtime symbol, and source hash. A proof
artifact with missing or stale metadata is invalid.

## Compiler completeness

A lowering step emits either a valid typed semantic value or a typed rejection
with source/node location and reason. Semantic placeholders are forbidden.
Artifacts containing rejections are diagnostic-only and cannot enter code
generation, parity promotion, or claim-bearing workloads.

Compute arithmetic changes follow the build policy in
`config/spirv-compute-arithmetic-policy.json`. Validate its registered schema,
typed IR, allocation failures, operand evaluation order, and original frozen
application oracles on physical hardware. Retain source, library, and target
artifact identities. A passing compiler suite or a numerically failing incumbent
does not qualify an application comparison. Policy migration and target scope
are documented in [`shader-compiler-architecture.md`](shader-compiler-architecture.md).
Independent-element loop unrolling additionally requires negative coverage for
array recurrences, overlapping indices, out-of-range bounds, and effectful calls.
Confirm any measured benefit with diagnostic instrumentation disabled.

Retained-package application evaluation binds the installed package to a passed
Node/Bun/Electron qualification. Archive hashes, installed files, loaded native
library identity, and common executor source are blocking checks. A workspace
library run cannot substitute for that installation evidence. Evaluation
artifact migration is documented in
[`reusable-compute-programs.md`](reusable-compute-programs.md). Device startup
ends at the resolved device request; identity hashing and binary retention are
reported separately. Comparisons reject changed startup timing scopes and
legacy provider-specific evidence costs. Moving evidence outside that interval
cannot be presented as a runtime improvement.
Electron model qualification also checks the libraries actually loaded by both
providers. Source-built controls require explicit selection and retained patch,
binary, and source provenance; their identity cannot inherit unmodified npm
control claims. The versioned result and migration are documented in
[`external project harnesses`](../bench/external-projects/README.md).
Portable qualification records resolve archive and evidence filenames against
their own retained directory. Relocation preserves hashes; it cannot rewrite
provenance or accept escaping paths. Verification checks every recorded input.

Application policies explicitly select host GPU activity observation. When
`gpuActivity=reject-observed-linux-drm`, measured runs require hash-bound raw
DRM observations and fail admission on observed foreign activity or lost counter
continuity. The matrix gate recomputes this check and enforces common policy
identity. New sidecars retain boot-scoped process attribution at observation
time; missing or changed attribution never suppresses raw counter checks.
Boundary observations do not establish exclusive device access;
isolated-host qualification remains necessary. Numerical audits and historical
policies retain their existing contracts. Migration and observation limits are
documented in [`reusable-compute-programs.md`](reusable-compute-programs.md).

Color-attachment preservation uses the native-addon ownership regression with
adjacent direct/bundled draws, an empty load pass, deferred submission, and
released caller references. The WebGPU input contract and trace schema are
unchanged; the correction carries the existing load semantics through the
internal render command. Native architecture checks, Zig regressions, and
same-package controlled-host qualification remain required. This evidence does
not qualify depth/stencil, store/discard, resolve, or render-query behavior.

Ordinary Vulkan attachment admission validates the native view and declared
pipeline layout before publishing draw commands. Incompatible format, extent,
sample count, device, usage or unavailable resources poison the encoder and retain
the original validation cause. Regressions include earlier valid work that must
not submit, selected mip/layer views, caller release, explicit destruction and
subsequent valid rendering. Unsupported attachment topologies fail explicitly.
Internal pipeline metadata and typed errors change behind existing public
descriptors; ABI and serialized schemas remain unchanged. See the
[attachment checkpoint](../reports/maintenance/20260928-attachment-admission/README.md)
for the executed boundary and remaining rendering obligations.

Depth ownership extends the same native-addon regression with near/far geometry,
later load passes, read-only depth, empty depth clears, depth readback, and
released caller references. Vulkan uses the caller's retained attachment and the same parent
allocation identity check used by descriptors. Existing WebGPU fields flow
through internal command snapshots; public descriptor and trace schemas do not
change. Stencil operations, depth-only passes, store/discard, multisampling,
and physical non-Vulkan execution remain separately qualified behavior.

Bounded WGSL candidate jobs use `bench/cli.py program candidate`. Admission
requires the independently pinned acceptance job, unchanged reference/input
hashes, valid declared resource budgets, exact qualified package bytes, every
numerical oracle, native execution identities, and completed cleanup. Timings
cannot rescue a failed oracle. Candidate acceptance applies only to the frozen
job's criteria and remains diagnostic; promotion still follows the normal
blocking gates and physical backend requirements. An environment change forces
fresh execution; unchanged identity also reruns acceptance. Current Linux runs
require namespace isolation and verified cgroup limits before loading candidate
code. Frozen inputs stay read-only; only declared evidence directories/files and
private temporary storage permit writes. Program CLI dispatch replaces its own
process so cancellation reaches the executor that owns cleanup and evidence.
Missing isolation, cancelled work, resource exhaustion, and missing native
sidecars remain rejection evidence.
Versioned job and receipt contracts and migration are documented in
[`reusable-compute-programs.md`](reusable-compute-programs.md#bounded-candidate-jobs).

Ordinary Vulkan surface admission uses the selected adapter and native window's
capabilities. Verify the pinned ABI's present/alpha translations, exact format and
usage identities, rejection before retiring valid configuration, public error
delivery and independently owned capability arrays. Exercise public windowed
recording and GPU pixel readback alongside native configuration and completion
observation. Preserve unsupported-property and allocation-failure recovery.
Physical Xwayland evidence does not qualify other window systems, compositor
output, HDR or pacing. See the
[surface admission checkpoint](../reports/maintenance/20260928-surface-admission/README.md).

## Refactor law

Implementation quality is an active workstream alongside execution quality.
Performance-neutral ownership and interface improvements may be accepted with
preserved behavior and scoped regression observations. The existing Zig review
ledger records examination, repairs, tests, and remaining lifecycle obligations;
neither a structural gate nor a benchmark win substitutes for that review.

Before deleting an implementation, trace static and dynamic consumers,
public exports, build roots, generators, tests, and receipt dependencies.
Remove dead callers, tests, wrappers, docs and generated inventory entries in
the same change, regenerating inventories through their owner. Lack of a text
match alone does not establish dead code. Keep independently meaningful
implementations separate when sharing would obscure policy or lifetime.

Keep one authoritative rule source. Remove proven-dead compatibility paths and
duplicate receipt machinery only after tracing their consumers. Tests that only
repeat implementation details may be removed with that evidence; preserve tests
that detect semantic, ownership, callback, recovery, and physical-execution
defects. Shorter verification must not be purchased by dropping safety coverage.

Verify a refactor at the behavior it changes. Characterize important existing
behavior, trace consumers, make the substantive change and exercise those
consumers. Use semantic digests, traces, oracles or receipts when they answer the
actual correctness question; no fixed sequence of scaffolds or compatibility
facades is required. Keep a compatibility facade only while a real consumer
needs it, and remove it after migration.

If a refactor intentionally changes a public contract, document the delta and
verify both the new behavior and affected consumers. Preserve frozen acceptance
contracts for comparisons; a deliberate product change does not retroactively
qualify historical evidence.

### Language and cleanup evaluation

When evaluating cleanup or language choices, use the evidence relevant to the
question: removed duplicate decisions, added indirection, preserved outputs and
failure boundaries, or focused fault checks. Report meaningful behavior changes
and verification; ordinary cleanup does not require a metrics dossier. Share
mechanics within the owning repository only where trust,
ownership, and failure semantics match; keep caller policy at its owner.

When evaluating a language or abstraction choice, use representative changes
under the same frozen behavioral contracts. Record the task, revisions,
toolchain, host, check scope, and observation window alongside:

- Time to locate the responsible owner, time to the first relevant test,
  and median elapsed time from task start to a passing patch; distinguish
  build/test and blocked time. Include time to the decisive test, debugging effort,
  and counts of files and guidance documents inspected, not only files touched.
- Regressions caught by local checks and accepted changes per iteration, with
  attempted changes and the actual acceptance decision as denominators. Report
  regressions escaping those checks over a declared observation window and
  accepted-change count; unobserved escapes are not a measured zero rate.
- Clean/incremental build and focused-test latency, regressions, and ownership
  or cleanup defects, with sample counts and exposure denominators.
- Upstream integration and rebase work, binary size, allocation behavior,
  submission/synchronization costs, and runtime overhead on the affected path.
- Confirmed review findings caught mechanically before review divided by all
  confirmed findings, with unmeasured categories left explicit.
- Reviewed code clarity, failure handling, and integration friction, with concrete
  reproductions and ownership decisions rather than language preference scores.

Every campaign must improve or preserve these friction measures while keeping
safety coverage. Record regressions and tradeoffs explicitly; incomplete
measurement cannot establish an improvement. Cleanup runs throughout the work.

Use existing review records and build-measurement artifacts; do not create a
parallel score registry or turn these observations into automatic promotion.
A [bounded native-language comparison](architecture.md#language-evaluation-by-layer--proposed-investigation)
may justify reconsidering Zig only when measured gains repay migration risk
without weakening contracts. This is an evaluation rule, not a
new rewrite or benchmark campaign. Ordinary cleanup runs only the focused
checks its changed behavior requires; uncollected measurements stay unclaimed.

## Debug and trace law

- Diagnostics observe execution; they do not silently select different
  semantics.
- Ordinary package shader execution follows the native ownership requirement in
  `config/package-execution-policy.json`. Adversarial source tests must exercise
  native dispatch/draw and mapped readback; host-generated output cannot stand in
  for execution. Preserve original failing receipts when removing such a path.
- Traces use stable operation codes, monotonic ordering, hash chaining, and
  explicit artifact identity.
- Diagnostic and claim-bearing outputs remain partitioned.
- Replay validates metadata and the complete trace chain before interpreting
  results.

## Policy values and generated guidance

- Domain thresholds, ABI values, retry counts, sizes, and timing policy live in
  named constants or versioned config, with one source of truth.
- Generated guides and views are checked against their canonical registries.
- Doe runtime CLI identity (Zig or C implementation, binary name, the
  `executionBackend` values each writes and whether it selects backends through
  lane policy) comes from `config/doe-runtime-providers.json`; bench gates read
  it rather than listing backends, and never relabel one runtime's trace as
  the other's.
- Implementation peer identities and native provider membership come from
  `config/implementation-peers.json`. The schema gate checks its references and
  generated documentation; comparison profiles and evidence retain their own
  authority over runnable coverage and qualification.
- Current commands belong in the operator runbook or generated help, not in
  this process law.
- Toolchain upgrades follow `docs/upgrade-policy.md` and must regenerate and
  revalidate affected provenance-bound artifacts.

## Bounded native callback qualification

The [native callback contract](native-callback-contract.md) requires a source-bound
pre-correction reproduction and pinned Dawn control before promotion of the named
Vulkan paths. Retain callback phase, status, unique identity, exact readback, resource
cleanup, independent processes and unchanged application/recovery controls. A successful
foreign callback does not establish GPU completion, abandonment cleanup or device-loss
conformance. Final processes require immutable native bytes; intermediate cohorts
overlapping a rebuild remain diagnostic. Historical reports retain their original
source base and verdicts. The [semantic verifier](../bench/external-projects/onnx-vulkan-callbacks/verify.py)
replays the retained qualification; the schema gate registers its manifest. No
performance campaign or backend expansion is implied by this correctness evidence.

## Bounded native device lifecycle qualification

The [device lifecycle contract](native-device-lifecycle-contract.md) requires a
preceding-native reproduction and pinned Dawn control for logical destruction,
external/internal leases, descriptor loss and issued futures. Preserve callback
reentry restrictions, loss reason and borrowed-handle semantics, submitted-work
completion and inert async pipeline objects. Native submission must reject error
objects. Requalify existing callbacks, unchanged application output and recoverable
initialization against immutable final bytes before publication. Semantic replay,
source/binary custody, schema, architecture and ownership regressions are blocking.
Intermediate failures remain diagnostics; prior reports keep their original
source bases and verdicts. This correctness campaign selects no performance patch,
compiler campaign, browser route or additional backend.
