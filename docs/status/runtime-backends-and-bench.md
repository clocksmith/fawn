# Doe status: runtime backends and benchmarks

Benchmark discovery and current coverage route to the generated
[family overview](../../reports/benchmarks/CURRENT.md). The
[inventory owner](../../bench/inventory/README.md#storage-migration) defines compact
storage, expanded-reader compatibility and receipt provenance; historical evidence
keeps its original scope.


Use measured execution durations to compare operations. Process wall time has its own
label and needs the same scope on both sides; trace row indices give order, not time.

## Windows native correctness boundary

The [C D3D12 backend](../../runtime/c/backends/d3d12/README.md) owns the list of what the
Windows runtime implements. Its public C fixtures, workgroup atomics included,
[passed on Microsoft's software adapter](https://github.com/clocksmith/fawn/actions/runs/51855709280)
on 2026-12-25 at `928e91813a`. That workflow is started by hand, so later changes to the
D3D12 code need a new run.
[Seven unchanged applications](../../reports/benchmarks/windows-d3d12/20261225-applications/README.md)
give the same output as Dawn's Node package on one Windows computer with an AMD GPU.
Release qualification on physical hardware, the full package suite on D3D12 and
[browser acceptance](../../browser/chromium/acceptance.md) remain open.

## Windows benchmark parity boundary

The [backend catalog](../../bench/workloads/metadata/backend-workload-catalog.json) owns the
generated Windows, Vulkan and Metal workload views; a row in it is neither an accepted
feature nor a measurement. The application runs above are the matched comparison with
Dawn on Windows, with their own rule and limits, and the
[phase diagnostic](../../reports/benchmarks/windows-d3d12/20261102-phase-diagnostic/README.md)
is a narrower one with an older build, in which Doe was slower in all three workloads.
Neither changes a verdict in the
[claim index](../../reports/claim-index.json), and timings from different machines cannot
establish parity between platforms.

## Qwen Metal correctness

Regressions live in
[buffer limits](../../packages/doe-gpu/test/integration/test-integration-metal-buffer-limits.js)
and [shader semantics](../../packages/doe-gpu/test/integration/test-integration-nested-blocks.js).
[Doppler's retained investigation](https://github.com/clocksmith/doppler/tree/main/artifacts/qwen08-perf-20261015)
establishes native correctness for that case only, not a performance win, Chromium
acceptance or another platform's qualification.

## Chromium foundation acceptance

The [hierarchy](../../GOALS.md#acceptance-hierarchy) and `gpuFoundation` in the
[strategy contract](../../config/doe-product-strategy.json) define the objective;
its assessments remain unestablished. The
[maintainability contract](../../browser/chromium/acceptance.md#maintainability-acceptance)
requires explicit patch, build, rebase, backend duplication, build/test cost
and ownership/diagnostic evidence. A frozen qualification contract with numeric
bounds and a version sequence, executable admission and candidate-bound receipts
are still required. Strategy/schema checks provide no physical qualification.

The bridge keeps Dawn's outer wire and validation wrappers, so direct ownership of the wire
by Doe and a complete application win in the browser remain open. Current evidence: the
[Fawn comparison](../../reports/benchmarks/fawn-vs-chromium/20261102/README.md) with stock
Chromium, a diagnostic that does not meet the all-tests win target and predates the [zero-size buffer](../../browser/chromium/tests/zero-size-buffer.mjs)
fix; the [bridge](../../browser/chromium/patches/README.md); and the
[shared-weight comparison](../../artifacts/metal-shared-weights/README.md#both-sites-generating-at-once)
on one Mac, with its limits.

## Roadmap proofs

[Three proofs](../thesis.md#three-proofs) select current work; none is established.

- **Proof 1, current Doe against Dawn on the initial qualification target:** the native and
  package rows in the claim index predate current code and need re-running and auditing.
  The [drop-in phase attribution](../../reports/benchmarks/amd-vulkan/20261029-dropin-phase/README.md)
  is diagnostic. The [rerun runbook](../amd-vulkan-rerun-runbook.md) is prepared and needs
  a quiet, reserved GPU.
- **Proof 2, current Metal confirmation:** the
  [application runs on Metal](../../reports/benchmarks/apple-metal/20261224-applications-2/README.md)
  are the newest matched comparison. Older upload rows still need a fairness audit, and
  the Node ONNX Runtime tail loss is unresolved.
- **Proof 3, integrated comparison:** see [the Fawn status](fawn-workspace.md).

## Graphics proof readiness

No graphics comparison between Doe and Dawn is qualified. The
[selected family](../thesis.md#graphics-proof-families) still needs frozen cases and
oracles, real Doe and Dawn providers with fallback excluded, measurement from texture
upload through presentation, and frame tails, preparation, CPU and GPU memory under
matched controls. Wider Chromium rendering is later work.

These inputs can be reused, but none is a qualified comparison:

- the [D4DA world](../../bench/external-projects/d4da-world/README.md), which needs a
  graphical display because headless captures omitted the terrain;
- the [Three.js screen](../../bench/external-projects/three-webgpu-screen/README.md), whose
  failed attribution stays closed;
- the [image lab](../../bench/browser/fixtures/fawn/fawn-image-lab.html),
  [particles](../../bench/browser/fixtures/fawn/fawn-heavy-particles.html) and
  [fluids](../../bench/browser/fixtures/fawn/fawn-prismatic-fluids.html).

The [render oracle runner](../../bench/tools/run_browser_render_oracle.py) checks correctness
separately. Proof 3 freezes its own Three.js workload in the
[integrated contract](../../config/fawn-doe-integrated-comparison.json).

## ONNX Vulkan evaluation delivery

The [evaluation release](../../reports/releases/20261009-onnx-vulkan-evaluation/README.md) is
public, and its [download was verified](../../reports/releases/20261009-onnx-vulkan-evaluation/publication-download-verification.txt).
The [installation contract](../onnx-vulkan-installation.md) owns the evaluation boundary.
Reproduction by someone else, more hosts and voluntary retention remain open, and no
application advantage is claimed. The [callback](../native-callback-contract.md) and
[device lifecycle](../native-device-lifecycle-contract.md) contracts say what the tested
paths leave open.

## Current boundary

The [initial qualification target](../../reports/benchmarks/amd-vulkan/20261014-initial-qualification-target/README.md)
is an engineering target, not a qualified one. Its Node baseline, Doppler with the pinned
Dawn control, is the next DoeRuntime step and waits for a reserved GPU window:

- owners finish their tests
- the Reploid participant drains its admitted work before contribution stops
- browser and desktop GPU activity is closed only with explicit approval
- a console session alone does not establish exclusivity

Within the window, in order:
1. Qualify exact Doe and Dawn outputs, cancellation, reuse and cleanup.
2. Establish identical-build stability.
3. Run the balanced, uninstrumented generation comparison with its predeclared
   cases.

The [complete-generation campaign](../../bench/external-projects/doppler-generation/README.md#complete-generation-campaign)
is ready for steps 2 and 3 and has not run. It refuses to start while other programs use the
GPU, and it withholds every Doe-versus-Dawn figure if identical builds differ too much. One
quiet run is not a reproducible baseline.

The [strategy contract](../../config/doe-product-strategy.json) separates compiler and
runtime adoption. Reproduction by someone else, a material application advantage, retained
adoption and complete transfer are unestablished.

Keep these Vulkan decisions unless new evidence reopens them: the combined memory policy,
bounded reuse of completed allocations, the writable-mapping repair and the failed-flush
shutdown correction stay; the larger compute-pool allowance and the synchronization
candidate stay rejected. The [memory-policy](../../reports/benchmarks/amd-vulkan/20260926-memory-policy/README.md)
and [shutdown and reuse](../../reports/benchmarks/amd-vulkan/20260926-shutdown-reuse/README.md)
reports own the evidence. A driver that never reports completion or device loss can still
block destruction.

## Evidence boundaries

- [Program qualification](reusable-compute-programs.md) separates ordinary WebGPU,
  declared programs, installed packages, and browser integration. Electron main
  execution grants no renderer or browser credit. Node reranker qualification
  does not qualify the browser-only embedding Capsule or complete document search.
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

[This page before its last cleanup](https://github.com/clocksmith/fawn/blob/cff0b68e77/docs/status/runtime-backends-and-bench.md)
and the [snapshot before that](https://github.com/doerun/doe/blob/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/docs/status/archive/2026-09-27-runtime-backends-and-bench.md)
hold closed campaigns, package checkpoints and branch dispositions.
