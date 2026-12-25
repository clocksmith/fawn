# Backend evidence matrix

This is a navigation view. It does not own results. Implemented, wired, enabled by default, and verified on hardware are separate states.

| Backend | Implemented | Wired | Enabled by default | Verified on hardware | Evidence owner |
| --- | --- | --- | --- | --- | --- |
| Apple Metal | C runtime + MSL compiler | `doe-gpu` (Node, Bun) and native C CLI | C default on macOS arm64 | Narrow native/package rows on Apple Silicon; M3 resident single-token decode regressed vs Dawn; Electron and browser acceptance unverified | `reports/claim-index.json`, [c-runtime-20261111](../reports/benchmarks/c-runtime-20261111/summary.json), [Metal Node receipt](../runtime/c/DEVELOPER_RECEIPT_NODE_METAL.json) |
| AMD Vulkan | C runtime + SPIR-V compiler | `doe-gpu` (Node, Bun, Electron main-process), ONNX EP, native C CLI | C default on Linux x64 | Narrow native/package rows on AMD Vulkan; initial qualification target and full Doppler generation advantage remain unestablished | `reports/claim-index.json`, [c-runtime-20261111](../reports/benchmarks/c-runtime-20261111/summary.json), `docs/status/runtime-backends-and-bench.md` |
| Intel Tiger Lake Vulkan | C runtime + SPIR-V compiler (via Vulkan) | `doe-gpu` and native C Vulkan path | C default on Linux x64 | Host-specific diagnostic compute evidence only (not promoted) | `docs/status/runtime-backends-and-bench.md` |
| Windows D3D12 | C D3D12 runtime + HLSL/DXIL compiler | `runtime/c` and `doe-gpu` Node addon | C default on Windows x64 | Not promoted: the Node first kernel and the public C fixtures passed on CPU WARP; seven applications ran on one AMD GPU with output identical to Dawn's; full package integration open | `docs/doe-support-matrix.md`, `docs/status/runtime-backends-and-bench.md`, [seven applications](../reports/benchmarks/windows-d3d12/20261225-applications/README.md), [D3D12 diagnostic](../reports/benchmarks/windows-d3d12/20261102-phase-diagnostic/README.md), [c-runtime-20261111](../reports/benchmarks/c-runtime-20261111/summary.json) |
| Chromium WebGPU | Forced-Doe runtime selector and Fawn Chromium integration | Opt-in Fawn Chromium build / launcher | No (stock Chromium + Dawn stays default; opt-in Fawn build) | Diagnostic only until browser release gates pass | `browser/chromium/bench/workflows/browser-milestones.json`, `docs/thesis.md` |

Rules:

- read the claim sidecar before repeating a result;
- keep implemented, wired, enabled by default, and verified on hardware distinct;
- do not compare across machines, backends, workloads, or timing scopes;
- do not promote diagnostic or scaffolded rows;
- update machine-owned evidence before changing this navigation view.
