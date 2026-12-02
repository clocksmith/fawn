# Doe support matrix

## Rule

Support is a declared tuple, not a repository-wide adjective:

`package version × host runtime × operating system × architecture × backend × adapter/driver × workload surface`

A tuple is promoted only when installation, compatibility, correctness,
reliability, performance, and evidence gates all pass. Machine-owned artifacts
carry the changing state.

## Modern-stack qualification envelope

Freeze the supported OS/version, architecture, GPU family, driver/API baseline,
runtime surface and unchanged workload population before a campaign. Versioned
host and workload records supply the concrete values; "modern" alone admits
nothing. Compare Doe and pinned Dawn on the same device and declared boundaries,
reporting every covered, unsupported, failed and unverified row. Keep numerical
oracles, lifecycle/error behavior, latency distributions, CPU and memory costs.
Legacy compatibility is not required outside the declared envelope, but rejection
must remain explicit. Removing a failing tuple or workload cannot create a win.

## Surface classes

| Surface | Contract | Current claim boundary |
| --- | --- | --- |
| `doe-gpu` controlled-JavaScript compute | Public npm package over the native Doe runtime | Narrow Node, Bun, and Electron main-process workload tuples only |
| Native `webgpu.h` runtime | Embeddable or drop-in Doe shared library | Backend- and host-specific evidence only |
| Chromium integration | Doe beneath Chromium WebGPU | Diagnostic until browser release gates pass |
| TSIR/HostPlan/CSL | Spatial-compute lowering and execution | Simulator and hardware evidence remain distinct |

## Evidence classes

Treat **implemented**, **wired**, **enabled by default**, and **verified on
hardware** as separate claims; wiring or default selection never substitutes
for hardware verification.

| State | Meaning |
| --- | --- |
| `claim-indexed` | A named row has current report and claim sidecars in `reports/claim-index.json` |
| `diagnostic` | Useful engineering evidence that cannot support promoted wording |
| `status-only` | Capability or contract exists without a performance claim |
| `scaffolded` | Code or configuration exists but the required execution evidence does not |
| `unsupported` | The declared tuple or operation must fail explicitly |

## Current platform boundary

| Platform/backend | Package | Native runtime | Browser | Boundary |
| --- | --- | --- | --- | --- |
| macOS arm64 / Apple Metal | Narrow Node/Bun evidence; Electron unproved | Narrow native evidence | Separate diagnostic lane | Read claim index per row |
| Linux x64 / AMD Vulkan | Narrow Node/Bun and Electron main-process evidence | Narrow native evidence | Separate diagnostic lane | Read claim index per row |
| Linux x64 / AMD Strix Halo, RADV (initial qualification target) | Unqualified on the frozen tuple | Unqualified on the frozen tuple | Not promoted | Engineering target only; see below |
| Linux / Intel Tiger Lake Vulkan | Diagnostic host evidence | Diagnostic host evidence | Not promoted | Do not generalize |
| Windows / D3D12 | Not promoted (CPU WARP first-kernel passed; public C atomic check open) | Bounded C D3D12 diagnostics and retained Zig boundary | Not promoted | [Retained Zig boundary](../runtime/zig/README.md#windows-buffer-clear-parity-boundary) · [C D3D12 diagnostic](../reports/benchmarks/windows-d3d12/20261102-phase-diagnostic/README.md) · [c-runtime-20261111](../reports/benchmarks/c-runtime-20261111/summary.json); complete tuple unqualified |
| Other tuples | Unsupported unless explicitly listed | Unsupported unless explicitly listed | Unsupported | Fail with typed cause |

The table intentionally contains no benchmark percentages or mutable pass
counts. Current evidence lives in `reports/claim-index.json` and the status
artifacts it references.

## Initial qualification target

One workstation (AMD Ryzen AI Max+ 395, Radeon 8060S, RADV) is the initial
engineering target. Its [host record](../reports/benchmarks/amd-vulkan/20261014-initial-qualification-target/README.md)
freezes CPU, system memory, OS and kernel, firmware, Mesa/RADV, the selected
Vulkan driver, GPU allocation limits and process limits. It binds existing
workload and binary receipts by hash. System RAM, GPU allocation limits and
measured residency are separate quantities. The label stays "initial
qualification target" until the applicable acceptance below passes for a named
surface. Existing CTS evidence covers only its recorded queries, and any changed
tuple field needs a new record.

## Controlled JavaScript runtime promotion requirements

- clean npm installation with the correct native binary;
- first-kernel output oracle;
- versioned downstream-project suite;
- crash, hang, concurrency, teardown, and memory checks;
- end-to-end workload wins at declared p50, p95, and p99 thresholds;
- no hidden provider, backend, CPU, or cloud fallback;
- receipt with runtime, binary, adapter, driver, workload, output, and timing
  identity.
- Electron claims remain main-process and Node-side unless a separate renderer
  or browser contract passes.

## Native runtime promotion requirements

- declared `webgpu.h` ABI and behavior surface;
- lifecycle, mapping, queue, error-scope, and device-loss behavior;
- backend-specific correctness and stress coverage;
- published CTS scope when conformance language is used;
- clean shared-library installation and consumer smoke test;
- matched incumbent comparison for every performance claim.

## Browser promotion requirements

- downloadable browser artifact with hash-bound Doe and fallback runtimes;
- forced-Doe execution with hidden fallback disabled;
- browser compatibility, CTS, crash, recovery, presentation, and media-path
  coverage;
- hosted proof surface and launch receipt;
- browser-specific end-to-end comparisons.

Package and native evidence do not satisfy these gates.

## Source of truth

- Public claims: `reports/claim-index.json`
- Tool/public boundary: `config/tool-surfaces.json`
- Platform-package manifests: `packages/doe-gpu/package.json` and platform
  package manifests
- WebGPU API inventory: `config/webgpu-spec-index.jsonl`
- CTS evidence: `config/webgpu-cts-evidence.json`
- Browser milestones: `browser/chromium/bench/workflows/browser-milestones.json`
- Cerebras evidence and generated status: `docs/cerebras-evidence-bundle.md` (`bench/tools/cerebras_status_snapshot.py` generates `bench/out/r3-cerebras-status/snapshot.json`)
