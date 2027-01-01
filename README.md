# Fawn and Doe

Fawn is an experimental Chromium browser project. Doe is its standalone
WebGPU runtime and WGSL compiler, written in C. JavaScript applications
can use Doe through `doe-gpu`, including as a provider for Doppler.
Gammatron, the JavaScript workspace service maintained in Gamma, lets
people reuse workflows and recover interrupted work on stock Chromium.

[Explore GPU demos](https://canvascontext.com/) · [Intent](intent.json) · [Goals](GOALS.doc.jsonl) · [Browser integration](browser/chromium/README.md)

## Quickstart: Standalone doe-gpu and Gammatron

Run this headless compute example on a supported Node installation with a
GPU driver. It doubles eight numbers, checks the result and prints a receipt.
No Chromium build is required. Bun is also supported. Deno support is experimental.

```sh
npm install doe-gpu
node node_modules/doe-gpu/examples/node-first-kernel.mjs
```

<a id="fawn-workspaces"></a>

For browser automation, start Gammatron from a Gamma checkout. It controls
stock Chromium through Playwright or the Chrome DevTools Protocol (CDP).

```sh
cd projects/workspace
npm ci
npm start
```

[Package API](packages/doe-gpu/) · [Host requirements](docs/doe-support-matrix.doc.jsonl) · [Gammatron setup](https://github.com/clocksmith/gamma/tree/main/projects/workspace)

## Architecture: Compiler, Backends, Selector, and Workspaces

<a id="compiler-and-runtime-ownership"></a>

Doe translates WGSL into SPIR-V for Vulkan, MSL for Metal or HLSL for D3D12.
Windows uses DXC to compile HLSL. The runtime submits commands through
platform drivers. Applications can compile shaders without opening a GPU device.

Fawn checks C interface layouts against Dawn headers. The default browser
path uses Dawn. In diagnostic `auto` mode, failed policy checks select Dawn
and report why. Forcing `doe` makes initialization failure an error.

Gammatron separately records authorization, observations and action outcomes
so an interrupted action can remain unresolved until someone checks it.

```mermaid
flowchart TB
    accTitle: Doe, Chromium selector and Gammatron ownership
    G["Gammatron workspace service<br/>Action journal and recovery"] -->|Playwright or CDP| S["Stock Chromium"]
    G -->|Optional pinned build| F["Fawn Chromium"]
    F -.-> C["WebGPU selector · C ABI checks<br/>dawn · doe · auto"]
    S --> A["Dawn"]
    C -.->|Default or auto fallback| A
    C -.->|Doe checks pass| D["Doe native runtime and WGSL compiler<br/>SPIR-V · MSL · HLSL"]
    N["Native apps and doe-gpu"] -->|WebGPU| D
    D --> B["Vulkan · Metal · D3D12"]
```

[Architecture](docs/architecture.doc.jsonl) · [Compiler](runtime/c/compiler/README.md) · [Native runtime](runtime/c/README.md) · [Selector contract](browser/chromium/contracts/runtime-selector-and-fallback.contract.doc.jsonl) · [Workspace contract](docs/fawn-workspace-contract.doc.jsonl)

## Qualification Status vs. Exploratory Roadmap

<a id="selected-direction-a-better-doe-in-c"></a>

**Verified cases.** The ONNX evaluation exercised SqueezeNet on Vulkan.
The Qwen Metal checks established correctness for one native workload.
Gammatron demonstrated recovery on frozen cases tied to specific builds
and platforms. Browser releases and comparisons against Dawn require separate tests.

**Open work.** The C migration retains Zig code. Graphics comparisons
still need independent qualification. Restoring a live GPU-heavy tab
remains exploratory, separate from recovering the history of a workflow.

[ONNX evaluation](reports/releases/20261009-onnx-vulkan-evaluation/README.md) · [Vulkan target](reports/benchmarks/amd-vulkan/20261014-initial-qualification-target/README.md) · [Metal checks](docs/status/runtime-backends-and-bench.doc.jsonl#qwen-metal-correctness) · [Workspace evidence](docs/status/fawn-workspace.doc.jsonl) · [C migration](docs/c-migration/MIGRATION.doc.jsonl)

## Documentation and Evidence

Check current status by subsystem, then match the backend and hardware
to the recorded claim. Follow the schema rules when changing a policy
or adding evidence. A hosted demo uses whichever backend the visiting
browser selects.

[Status](docs/status.doc.jsonl) · [Backend evidence](docs/backend-evidence-matrix.doc.jsonl) · [Claim index](reports/claim-index.json) · [Schema rules](docs/config-schema-enforcement.doc.jsonl) · [Contributing](AGENTS.md) · [MIT license](LICENSE) · [Third-party licenses](docs/licensing.doc.jsonl)

## Project goals

[Goals, acceptance criteria and exclusions](GOALS.doc.jsonl) are generated from the Deco registry. The [component charter](catscan.json) pins this location.

## Document records

Use `node scripts/documents.mjs decode docs/INDEX.doc.jsonl` to read a guide.
To edit one, decode to a temporary file, edit it, then run
`node scripts/documents.mjs encode FILE` and save the output over the record.
Original evidence citations can use historical names. For a frozen input
such as `runtime/c/compiler/MILESTONE_1.md`, the adjacent
`MILESTONE_1.doc.jsonl` holds its original bytes and SHA-256.
Run `node scripts/document-view.mjs restore NEW_DIRECTORY` to reconstruct
those paths outside the checkout before checking a historical manifest.
Component maps live in `catscan.json`, with the repository contract in
`intent.json`. Regenerate the component index with
`python3 bench/gates/catscan_gate.py --write-index`.
