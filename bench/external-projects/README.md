# External project harnesses

This directory contains checked-in, reviewable provider substitutions for
upstream projects listed in `config/ecosystem-registry.json`. Each actor owns a
directory named with its registry ID. Ready harness manifests end in
`.harness.json` and validate against
`config/external-project-harness.schema.json`.

A harness must pin the upstream repository, commit, and license; describe the
smallest provider seam and patch set; require hardware execution; reject CPU,
mock, software-renderer, and unknown-provider fallback; and bind immutable
inputs to a reviewed output oracle. Declare the
[comparison class](../../docs/performance-strategy.doc.jsonl#comparison-classes).
Application replacement preserves requested computation, numerical requirements,
validation, visibility, lifetime and complete measurement boundaries. Internal
allocations, copies, submissions and cache strategies may differ. Fixed-operation
experiments additionally preserve the controls needed to isolate their declared
treatment, including command/dispatch shape and effective paths where required.
Verified elimination of unnecessary work is distinct from omitted required work.
Keep existing frozen contracts and verdicts unchanged; new comparison obligations
need matching executable checks before promotion.

Required evidence includes clean-process success, crashes, hangs, timeouts,
peak memory, cold and warm p50/p95/p99 latency, adapter and driver identity,
provider identity, shader hashes, dispatch shape, synchronization, readback,
output identity, and receipt overhead. Timing from failed correctness,
provider-identity, fallback, or structural-equivalence checks remains
diagnostic.

Each manifest also declares the production installation status, physical
support targets, concurrency, teardown, stress, memory-growth, performance,
receipt replay, and release policies. These declarations are obligations, not
results. Reviewed results live in ecosystem reports and carry a separate
promotion assessment. The governed minimums are in
`config/external-project-promotion-policy.json`.

A promotion candidate must also predeclare `runtimeOwnershipPlan`. The plan
freezes the claimed DoeRuntime property, incumbent limitation, application
consequence, material outcome, ownership costs, and the `I0`, `I1`, `W0`,
`D0`, and conditional `P0` constructions from
[`docs/runtime-ownership-decision.doc.jsonl`](../../docs/runtime-ownership-decision.doc.jsonl).
Reviewed reports record the terminal ownership assessment. Diagnostic runs may
leave it `not-run`, but the release gate rejects promotion without passing,
evidence-linked lane, material-outcome, and cost-acceptance decisions.

The HoloScript runner resolves the ordinary upstream provider as `I0`, verifies
the frozen package version for `I1`, and executes governed `W0` and `D0` lanes
under one exact tropical-SpMV oracle. `P0` is conditional: it is required only
when `W0` exposes a release-relevant incumbent defect. Hash-bound W0 and D0
replay receipts must reproduce the same semantic evidence before either lane is
contract-complete. The vGPU runner uses the same shared lane summarizer and
also requires hash-bound application replay plus its frozen post-destroy
error-handler regression. Both runners record absent or incomplete lanes
rather than aliasing constructions or promoting a partial matrix.

The wgsl-fns runner also executes the full correction matrix. Its preparation
step downloads the exact `webgpu@0.3.10` npm tarball, verifies the frozen npm
integrity, extracts it atomically, and writes hashes for the tarball, module,
native binary, and license. The runner rejects P0 unless that receipt and every
artifact still match. A successful one-process smoke does not satisfy P0:
repeated clean processes and receipt replay remain part of the lane result.
P0 also binds Node's explicit no-isolation test mode; this preserves upstream
test and shader source while testing whether a wrapper-level process-topology
change removes the incumbent addon's intermittent worker IPC failure.
Every lane also executes an exact semantic oracle over the unchanged upstream
`smoothStep` source: two compute workgroups, queue completion, staging-buffer
readback, and eight exact CPU-checked f32 outputs. The rest of the upstream
function corpus remains compilation-only and cannot inherit that semantic
evidence.

## Portable preparation and reproduction

The canonical machine-independent entrypoint is:

```bash
python3 bench/cli.py external reproduce \
  --actor <actor-id> \
  --harness <harness-id> \
  --run-id <stable-run-id>
```

Inspect the exact command plan without changing the checkout or downloading
dependencies with the same command plus `--dry-run`. Use `external prepare`
when the operator needs only the pinned source, host/tool identity, dependency
installation, Doe build, and preparation receipt. `--offline` forbids a clone
or fetch and requires the pinned commit to exist in the local upstream clone.

Harness schema version 4 declares installation as an ordered list of named,
shell-free steps. Every step owns its working-directory scope and timeout so a
pinned monorepo can install and build its workspace before installing an
isolated application fixture. The CLI schema-validates these fields and does
not infer legacy defaults.

Harness version 5 adds an optional, explicitly selected source-built `P0` model
control. Version 4 manifests remain readable and cannot declare this control.
The Gemma Electron runner defaults to `--incumbent W0`; `--incumbent P0` requires
the declared source revision and hash-bound patch, native library, and provenance.
The library must be the one loaded by the pinned provider entrypoint. There is
no automatic fallback after an incumbent failure.

For a retained-package model run, prepare the frozen harness, then run:

```bash
node bench/external-projects/doppler/run-gemma270m-electron.mjs \
  --run-id <run-id> --upstream-root <prepared-upstream> \
  --preparation-receipt <run-root>/preparation.json \
  --out <run-root>/result.json --incumbent P0 \
  --package-qualification <qualified-package-directory>/summary.json
```

Result version 2 records `comparisonBaseline` and a nullable hash-bound
`packageQualification`. The oracle's historical `W0` slot means the explicitly
named comparison baseline; it cannot be reported as unmodified npm W0 when P0
was selected. Both Electron processes record their actually loaded native
library before model execution. The result binds these identity sidecars and
checks the selected control and qualified Doe library hashes after execution.
The result envelope and native identity have registered schemas; model and
provider metadata continue to use the harness contract and frozen oracle.
Historical version 1 results are not rewritten or treated as version 2 evidence.

The orchestration is manifest-driven. It bootstraps declared tools, captures
tool versions, verifies physical hardware, clones or reuses the registry URL,
checks out the exact registry commit, rejects local source changes, executes
the manifest-declared installation steps in order, builds Doe, hashes required runtime
and provider artifacts, runs policy gates, executes the workload command, and
hashes every declared evidence file. Commands are argument arrays rather than
shell strings, and each process has a declared working directory and timeout.

Each run writes:

- `preparation.json`, binding source, contracts, tools, host, hardware,
  support-target eligibility, process logs, and Doe/provider artifacts;
- `reproduction.json`, binding the verified preparation receipt, gates,
  workload process, and output evidence; and
- complete stdout and stderr logs below `logs/preparation/` and
  `logs/reproduction/`.

The preparation receipt is reloaded and content-hash verified before gates or
workload execution. A physical hardware probe does not by itself make a run
claim-eligible: the host must match a manifest support target whose status is
promoted. Reproduction can emit only a claimable candidate; a reviewed
ecosystem report and the normal release and claim gates own promotion.

When an upstream workload finds a Doe defect, add a schema-backed record under
`<actor-id>/failures/` that binds the failing evidence to the minimized repro,
implementation fix, and regression test. Do not mark a failure protected until
all referenced source paths exist and the fixed harness passes.

Generated clones and run evidence do not belong here. Write them to
`bench/out/external-projects/<actor-id>/<run-id>/`, then promote only reviewed,
schema-backed summaries to `reports/ecosystem/<actor-id>/`.

`bench/gates/external_project_release_gate.py` rejects incoherent promotion.
`bench/runners/run_external_project_release_suite.py` executes every promoted
harness as a blocking release dependency.

The August 2026 physical AMD Vulkan handoff has run. Its cpp-ml diagnostics are
in [`reports/ecosystem/electronicarts-cpp-ml-intro/`](../../reports/ecosystem/electronicarts-cpp-ml-intro/)
(`*-amd-vulkan-2026-08-*-diagnostic.json`).
[`AMD_VULKAN_HANDOFF.doc.jsonl`](AMD_VULKAN_HANDOFF.doc.jsonl) keeps its commands for a cpp-ml
rerun; current AMD Vulkan reruns follow
[`docs/amd-vulkan-rerun-runbook.doc.jsonl`](../../docs/amd-vulkan-rerun-runbook.doc.jsonl).
