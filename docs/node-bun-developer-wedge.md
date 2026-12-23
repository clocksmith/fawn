# Controlled JavaScript runtime developer wedge

This page is the implementation and promotion contract for the initial wedge.
[`thesis.md`](thesis.md) owns the technical rationale; product strategy and the
commercial plan are maintained in the owner's private strategy repository.

## Candidate boundary

This wedge applies only where the application controls provider selection:

- Node services and tools;
- Bun services and tools;
- Electron main-process or Node-side GPU execution;
- local inference, embedding, search, image, and compute applications;
- CI and release systems with controlled GPU hosts.

It does not imply arbitrary npm `webgpu` compatibility, browser runtime
replacement, or support outside the declared matrix.

Inclusion above identifies an admissible candidate surface, not a promoted
tuple. Current support is owned by [`doe-support-matrix.md`](doe-support-matrix.md)
and `reports/claim-index.json`; Electron requires its own promoted evidence.

## First-kernel contract

After provider compatibility, applications may opt into
[`doe-gpu/compute-program`](reusable-compute-programs.md) for declared repeated
work. It has separate preparation, invalidation, and invocation contracts.
Provider substitution alone cannot eliminate application JavaScript orchestration.

```bash
npm install doe-gpu
node node_modules/doe-gpu/examples/node-first-kernel.mjs
bun node_modules/doe-gpu/examples/bun-first-kernel.mjs
DOE_ELECTRON_EXECUTABLE=/absolute/path/to/electron \
  npm run test:integration:native-clean-install:electron
```

On a supported tuple, each lane must load the packaged native runtime, run a
real WGSL kernel, validate the output, print runtime identity, and emit a
receipt. Electron is intentionally a main-process, Node-side lane: the gate
creates no renderer and gives no browser or Chromium credit. On an unsupported
tuple, each lane must fail with an actionable typed cause.

## Downstream compatibility suite

Promotion requires a small, versioned set of recognizable projects. Each row
must record:

- upstream project and version;
- provider substitution or patch set;
- exercised operations;
- output oracle;
- unsupported APIs;
- runtime, adapter, driver, and native binary identity;
- installation and execution receipt.

## Runtime ownership gate

Every promotion candidate must execute the comparison contract in
[`runtime-ownership-decision.md`](runtime-ownership-decision.md): ambient
incumbent, pinned incumbent, pinned incumbent plus DoeProof, and DoeRuntime plus
the same DoeProof machinery. Add the bounded-patch control when independent
correction is the claimed advantage.

The application contract must identify the property claimed to require
DoeRuntime and freeze its adjudicating outcome before execution. If the
governed incumbent closes the gap, promote DoeProof for that application rather
than assigning the result to DoeRuntime.

The public Node implementation starts at
`doe-gpu/node-webgpu::runGovernedNodeWebGPU`. It accepts the same explicit
provider contract for incumbent and Doe lanes, binds a caller-declared
implementation digest plus input and expected-output identity, applies an exact
SHA-256 output oracle, and emits both pre-release and terminal lifecycle
checkpoints. The helper supplies execution evidence; the application contract
still owns whether the expected output is genuinely independent and whether a
run is release-eligible.

Callback-level governed runs may opt into `observeProgram`, which composes the
selected provider with the public `doe-gpu/observe` proxy. The resulting
hash-bound observation records attempted WGSL, public pipeline/resource
descriptors, returned shader-compilation messages, command shape, submissions,
map-completion synchronization, and mapped-readback digests. Compilation
messages remain bound to the exact observed shader module. Its optional
synchronous compilation-info and mapped-readback checkpoints support worker
environments that do not guarantee module-exit hooks. This is program evidence
at the JavaScript WebGPU boundary; it is not a native trace, dependency-sealing
proof, ownership credit, or application promotion.

For an unchanged Node application, the public
`doe-gpu/node-webgpu-process::runGovernedNodeWebGPUProcess` wrapper composes the
fail-closed `webgpu` loader with bounded child execution. It requires the child
evidence to return the effective loader identity, applies the exact parent-side
oracle, binds the process declaration and hashed environment, and emits a
self-validating provider-neutral receipt. A process receipt remains diagnostic
until the application-specific reliability and adoption gates pass.

The unchanged-process API and `doe-proof-node` contract may also request
`observeProgram`. The loader then composes the declared provider with the same
public observer and transfers hash-validated checkpoints over a parent-owned
IPC channel. The final snapshot is bound into the process receipt and replay
identity; a clean observed run with no snapshot fails closed. This avoids a
child filesystem write under `node-permission-read-only`, but it does not turn
the JavaScript command observation into a native or operating-system trace.
Normal completion and uncaught exceptions both emit a final observation
checkpoint; failure evidence remains a failed receipt rather than success.

Abort, timeout, and captured-output limits share one termination contract.
POSIX runs own a process group and terminate that group; Windows runs terminate
the direct child and explicitly record that narrower scope. The CLI converts
`SIGINT` and `SIGTERM` into the same durable failed receipt instead of silently
abandoning the evidence path. A valid cancellation receipt proves integrity and
declared cleanup scope, not successful workload execution.

The CLI contract may bind additional runtime files by unique identifier, path,
and SHA-256. This closes drift for declared data and library artifacts, while
remaining explicitly weaker than a dependency-sealed execution: completeness
and absence of undeclared reads require an isolation or file-observation gate.

For compatible Node executables, `node-permission-read-only` adds a fail-closed
Node API boundary: the loader, application, provider, input, and declared
runtime files form the read allowlist; filesystem writes and child processes
remain denied. The custom loader requires Node's internal worker path, so worker
permission is enabled and explicitly recorded. Native-code syscalls, network
access, and operating-system isolation remain outside this contract. Native
addon loading is necessarily enabled for WebGPU providers and is separately
recorded as `allowed-for-provider`.

The frozen HoloScript diagnostic at
`reports/benchmarks/amd-vulkan/20260815T205128Z/holoscript-doeproof-cli-filesystem-diagnostic.json`
exercises this mode on both the incumbent and Doe providers. It deliberately
omits the harness's auxiliary renderer subprocess and therefore proves the
Node API allowlist and exact workload result, not hardware eligibility or
operating-system dependency sealing.

The later
[`HoloScript public process-observer admission`](../reports/ecosystem/holoscript-snn-webgpu/holoscript-doeproof-process-observer-amd-vulkan-2026-08-16-diagnostic.json)
uses that same unchanged-process contract with `observeProgram` enabled. The
unobserved control passes first, pinned Dawn and Doe preserve the exact
four-topology oracle and identical normalized command/readback evidence, and
the Doe replay reproduces its observation and execution identities. This is a
diagnostic package-surface admission, not performance, ownership, promotion,
or release evidence.

The Linux-only successor at
`reports/benchmarks/amd-vulkan/20260815T212816Z/holoscript-doeproof-cli-linux-bwrap-diagnostic.json`
adds an outer Bubblewrap boundary. It exposes only the hash-bound workspace
files, gives W0, D0, and D0 replay separate writable directories, uses private
temporary and network namespaces, and binds the GPU device path. A negative
probe confirms that a declared CLI file is visible while undeclared `GOALS.md`
is not, and the isolated namespace exposes only loopback. The sandbox selects
the Radeon Vulkan ICD explicitly and disables ambient layer activation. A
diagnostic system-access trace still observes installed layer-manifest
enumeration and hardware-dependent sysfs paths. The base-system `/usr`, `/etc`,
`/sys`, and optional `/run/udev` mounts therefore remain broad and read-only:
this is workspace sealing, not complete operating-system dependency closure.

The current-runtime HoloScript Electron main-process diagnostic at
[`../reports/ecosystem/holoscript-snn-webgpu/holoscript-electron-main-process-p0-current-runtime-2026-08-16-diagnostic.json`](../reports/ecosystem/holoscript-snn-webgpu/holoscript-electron-main-process-p0-current-runtime-2026-08-16-diagnostic.json)
is a separate runtime-host result. The unchanged tropical-SpMV workload passes
all three clean Doe processes and exact replay on the physical Radeon, while
the ambient, pinned, and governed incumbent lanes fail at Electron's external-
ArrayBuffer boundary. A bounded application upload workaround still aborts in
the incumbent native addon. A freshly reconstructed source-built incumbent
`P0` with the same two-file
mapped-buffer ownership patch passes three clean processes and exact replay.
The bounded incumbent patch therefore closes the same application gap as Doe
and rejects runtime ownership for this tuple. The result remains a diagnostic
regression and does not reopen the terminal Node decision or grant ownership,
promotion, performance, renderer, browser, or release credit.

The reviewed HoloScript LIF determinism result at
[`../reports/ecosystem/holoscript-snn-webgpu/holoscript-lif-determinism-2026-08-15-diagnostic.json`](../reports/ecosystem/holoscript-snn-webgpu/holoscript-lif-determinism-2026-08-15-diagnostic.json)
also passes under both the governed incumbent and Doe. Their final GPU
membrane and spike bytes are identical for every frozen case, and both replay
exactly. This strengthens the package's regression portfolio but does not
create a unique DoeRuntime outcome or change the Node/Bun/Electron wedge.

The packaged `doe-proof-node` command exposes this same contract to CI through
hash-bound `run`, `verify`, `inspect`, `replay`, and exact-output `compare`
operations. It does not expose the repository benchmark or release operators.
The package ships contract, receipt, and artifact JSON Schemas for portable
shape validation; the CLI validator additionally enforces semantic and hash
coherence that JSON Schema cannot establish.

## Release portfolio

Application count does not determine release consequence. Classify each
application as one of:

- core blocker for the primary tuples;
- platform blocker for changes affecting its declared tuple;
- diagnostic application with no release authority;
- experimental probe with no support commitment.

Only applications with complete installation, oracle, replay, lifecycle,
resource, support-target, and runtime-ownership attribution may become blockers.

## Reliability gate

Every promoted workload must cover:

- correct output and corruption rejection;
- crash, hang, timeout, cancellation, and device-loss behavior;
- queue ordering and concurrent runtime instances;
- repeated initialization and teardown;
- memory growth and resource lifetime;
- explicit cache, fallback, and retry decisions.

Known silent no-ops, sentinel failures, unbounded leaks, or missing output
oracles block promotion.

## Performance gate

Measure operations users care about:

- inference prefill and decode;
- embeddings and vector operations;
- upload, dispatch, completion, and readback;
- shader and pipeline creation;
- warm pipeline reuse;
- total memory use.

Claims must be end-to-end, output-valid, structurally equivalent, and positive
at the declared percentiles by more than the measured noise floor. Diagnostic
microbenchmarks may explain a result but cannot replace it.

## Installation gate

The package release must test clean installation and first-kernel execution for
every promoted JavaScript runtime, operating-system, architecture, and backend
tuple. No local native build or undocumented environment configuration belongs in
the supported path.

For a staged host platform, `npm run test:integration:native-clean-install`
and its Bun and Electron variants each pack the wrapper and platform payload,
install them into a fresh project with scripts disabled, execute the
runtime-specific shipped first kernel, and verify that the loaded library path
remains inside that installation. Electron additionally requires an explicit
executable, records its hash and version, and runs only the main-process
Node-side surface. Missing staged artifacts are a failure in every explicit
release gate, while the ordinary source-tree suite may report physical package
checks as skipped.

Installed packages must resolve explicit overrides first and their installed
platform payload second. They must not probe workspace or current-directory
development candidates before a valid packaged artifact: those probes can
escape a declared read-only filesystem contract even when the correct native
library is installed. Source-tree execution retains workspace-first resolution
so development builds do not silently consume stale staged packages. The
focused installed-resolution integration enforces this distinction under the
Node permission model.

The reviewed cpp-ml qm9 diagnostic composes this package boundary with a real
unchanged application. It locally packs the wrapper, Linux x64 platform
payload, pinned incumbent, and PNG dependency; disables lifecycle scripts;
copies and hashes the pinned generated MNIST application; and runs both
providers plus semantic replay through the installed `doe-proof-node` binary.
Two independent installations pass with exact output. This is diagnostic
Node/Linux x64/AMD Vulkan installation evidence, not registry-publication,
runtime-ownership, performance, application-promotion, or release evidence.

The `native-reliability` variants reuse one clean installation across repeated
fresh processes and overlapping runtime instances, then execute 12 exact
create/compute/destroy cycles inside one additional process. They record the
post-warmup RSS span against a frozen 256 MiB diagnostic ceiling. This covers a
bounded same-process lifecycle and memory envelope, resolves `GPUDevice.lost`
with the `destroyed` reason, and requires post-destroy operations to be inert
(an encoder finishes into an invalid command buffer without reaching the
provider, and nothing throws, as WebGPU specifies for a lost device).
It is not a long-soak leak test or unexpected hardware-loss recovery gate; those
remain separate promotion obligations.

## Claim boundary

Allowed:

- a named workload, host, backend, comparator, metric, and artifact;
- a named compatibility result for a locked downstream version;
- a receipt-backed reliability or installation result.

Disallowed:

- universal “fastest WebGPU runtime” language;
- “faster everywhere”;
- arbitrary Node/Bun/Electron GPU compatibility;
- browser replacement inferred from package evidence.

Current evidence lives in `reports/claim-index.json` and
[`status/runtime-backends-and-bench.md`](status/runtime-backends-and-bench.md).
Do not copy receipt inventories into this strategy document.
