# INTENT: Doe

Parent: none

This file owns enforceable system invariants. [GOALS.md](GOALS.md) owns desired
outcomes and exclusions; [CATSCAN.md](CATSCAN.md) assigns component authority.
Concrete implementation and qualification contracts refine these requirements.

## Program identity and independent correctness

- Identity-bearing artifacts cryptographically bind source WGSL, pipeline
  layout, lowering policy, command graphs, and outputs. Stage inputs and outputs
  are versioned and hash-linked where required; qualification evidence remains
  mandatory even when ordinary applications disable optional tracing.
- Promotion requires a frozen independent semantic oracle and declared exactness
  class. Physical execution traces and reproducible output receipts govern
  correctness and performance claims; compiler syntax checks do not prove
  hardware suitability.
- Hardware evidence binds the physical adapter and driver. Package, native,
  browser, simulator, and hardware results cannot inherit one another's claims.
  Simulator execution cannot qualify physical hardware.
- A requested provider must either execute the work or report why it cannot.
  Runtime evidence identifies the provider that actually executed it.

## Execution and lifetime safety

- Fawn-controlled automated browser mutations use the trusted workspace
  dispatcher. The one exception is the human-operated
  [Review Inbox](browser/extension/review-inbox/README.md#scope-a-human-operated-review-tool):
  a person selects and approves one exact target and the extension rechecks the
  page before clicking. Agent-selected, batched or unattended actions use Gamma's
  dispatcher. Durable owner generations serialize handoff, admission and
  dispatch; stale commands are rejected, and restart restores authority before
  accepting commands.
- Versioned observations bind authorized intent, targets and dispatch-time
  preconditions. Browser/external effects are not promised atomic.
- Persist browser-action intent before dispatch. Preserve completed, failed,
  unknown and separately provable never-dispatched outcomes. Missing completion
  never permits implicit resubmission; recovery cannot erase uncertainty.
  [The workspace contract](docs/fawn-workspace-contract.md) defines reconciliation,
  in-flight handoff limits and prospective acceptance. These requirements do not
  claim an implemented service or inherit GPU qualification.

- Unsupported capabilities, overflow, provider/backend mismatches, and faults
  fail closed with inspectable, actionable errors. No hidden heuristics,
  undocumented fallback modes, silent no-ops, or unverified CPU substitution.
  Checkpoint, replay, and preview entry points name the unsupported state and
  refuse before presenting a result that depends on it.
- The compiler owns shader meaning and target lowering; the runtime owns
  resources, physical execution, synchronization, and lifetime. Host adapters
  never substitute shader behavior from source patterns.
- Immutable descriptions, device-specific prepared resources, and invocation
  state have separate owners. Exact bytes, entrypoint, layout, effective compiler
  options, device identity, and native allocation generations govern reuse;
  hashes only locate candidates. Affected changes invalidate prepared state.
- Compatible parameter changes may reuse resources. Structural replacements
  prepare before activation; failed preparation preserves the working program.
  Incompatible resident-state changes require explicit approval.
- Submission carries resource obligations until established terminal completion.
  Timeout or cancellation stops waiting, not GPU use. Unknown completion forbids
  unsafe reuse or destruction; rollback never abandons live GPU ownership.
  Terminal failure permits cleanup but never successful output. Device and
  concurrent-work isolation remain required.
- Ordinary WebGPU, command execution, and prepared programs share semantic rules
  without requiring a universal interpreter. Ordinary execution uses a selected
  version and remains usable without development tools, detailed tracing, or
  artifact publication.

The [lifecycle contract](docs/native-device-lifecycle-contract.md),
[callback contract](docs/native-callback-contract.md), and
[reusable-program contract](docs/reusable-compute-programs.md) own concrete
transition, invalidation, and acceptance details.

## Implementation and policy integrity

- Controls, deterministic defaults, tunables, and thresholds come from versioned
  config/schema. Production policy changes cannot rely on undocumented manual
  toggles. Runtime-visible field changes include schemas and migration notes;
  process/gate documentation and status tracking change with the contract.
- Structural checks, including retained Zig compile-time checks and C boundary
  checks, establish only their declared properties, not behavioral or lifetime
  correctness. Explicit allocators, checked arithmetic, initialization,
  acquisition rollback, bounded caches, and backend-private state require
  independent behavioral and lifetime tests.
- Runtime behavior placeholders and synthetic backend timing/capability state
  are forbidden. Implement native behavior or explicit unsupported taxonomy.
  Any native/runtime import or file matching `*_runtime_state.zig` is rejected by
  `runtime/zig/tools/check_core_import_fence.py`.
- Only benchmark/gate bootstrap thresholds may be placeholders, explicitly
  flagged in config and tracked in gate policy and the relevant live status shard.
- Latency-critical behavior remains deterministic under its selected native owner.
  C is the selected default in current package, compiler-build, runtime CLI
  and Linux browser-launcher routes; retained Zig is an explicit legacy route.
  Selection does not discharge the declared qualification gates. Both must
  preserve these invariants.
  A runtime condition may
  be removed only when current proof/config discharges its actual preconditions;
  otherwise retain and measure the guard. Elimination never moves hot-path
  execution into a runtime Lean interpreter. Verification modes and source-bound
  proof admission follow [process law](docs/process.md#verification-precedence).

## Promotion and evidence integrity

- DoeLab tests proposed improvements offline. Frozen tests and independent
  comparisons govern reversible promotion; application requests cannot silently
  rewrite the selected compiler or runtime. Retain failures and rejected trials.
- DoeProof records evidence impartially for every provider. GPU-process runtime
  receipts record the provider, backend, and observed snapshot operations within
  the emitting build. Result correctness requires an independent oracle.
  A modified browser can forge its own receipts. Ordinary execution does not
  require receipts, and adoption requires evidence of retained use. Compiler and
  runtime contributions require separately attributed evidence.
- Every proposed browser-specific capability names the strongest feasible
  stock-browser control and records a stop rule before the comparison. The
  control may include extensions, app-supported features, or a native helper.
- Runtime ownership requires the [governed comparison](docs/runtime-ownership-decision.md).
  Work equivalence, timing completeness, controls, audits, and claim eligibility
  follow the [performance contract](docs/performance-strategy.md). Prose cannot
  promote artifacts, bypass failing gates, or reinterpret historical verdicts.
- Follow [stage order](docs/process.md#stage-order) and
  [blocking gate policy](docs/process.md#gate-policy-and-failure-precedence).
  A later-stage result never excuses an earlier failure; unmet `lean_required`
  verification blocks the Zig reference it mirrors, not the shipped C build
  ([Lean coverage](pipeline/lean/README.md#what-the-proofs-cover)). Advisory
  performance cannot override that failure.

## Evidence

- [CATSCAN gate](bench/gates/catscan_gate.py) checks charter structure and routing;
  it does not replace semantic, behavioral, or physical qualification.
- Execution contract tests, independent compiler parity, lifecycle fixtures, and
  the declared DoeProof schema establish their respective obligations.
- [Process law](docs/process.md) and component charters select the applicable
  commands and source-bound artifacts. Missing evidence remains missing.
