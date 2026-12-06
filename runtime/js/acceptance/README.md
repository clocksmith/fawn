# Independent frontend acceptance ledger

Run `python3 runtime/js/acceptance/ledger.py` in a Fawn checkout to verify the inventory, source hashes and observation references. Checking and querying the stored inventory requires only Python 3.9 or newer and the Fawn checkout.

```sh
python3 runtime/js/acceptance/ledger.py --find createComputePipeline --domain w3c-webidl --tuple bun/macos-arm64/vulkan-software
python3 runtime/js/acceptance/ledger.py --find 'GPUDevice.createRenderPipeline' --tuple deno/windows-x64/d3d12-hardware
python3 runtime/js/acceptance/ledger.py --domain cts-release --find 'validation,buffer'
python3 runtime/js/acceptance/ledger.py --tuples
```

The first query links synchronous compute pipeline creation to bounded SwiftShader runs. The second illustrates the default for an unexercised host/backend and API combination. Every row starts open, including rows whose name occurs in an existing C implementation or TypeScript declaration. An observation identifies one workload, host, platform, backend and result. `accepted` records require an exact entry, tuple, scope, matching executed observation and retained receipt. Querying one scope never changes a sibling's status. The tuple product also includes combinations without a current transport. Offline compiler and injected-driver checks have distinct contexts. [Observations and acceptance records](observations.json)

The complete Bun sweep attempted all 681 release suite files on macOS arm64 SwiftShader. Twenty-three files passed every case. Another 641 returned mixed or skipped results, twelve exceeded 30 seconds, and five queries matched no upstream cases on replay. The 664 files with complete summaries reported 24,250 passes, 52,182 failures, 72,133 skips and zero warnings. On a second attempt with 90 seconds per file, ten of the twelve timeouts returned failures. Vertex pipeline state and device destruction after loss timed out again. The original sweep and its retries have separate counts in the receipt. The software test process also runs environment and API-only cases. These totals describe this host and revision. The ledger reports each suite's counters when queried with `--domain cts-release`. [Full suite results and adapter identity](cts-bun-swiftshader.json) · [Reproduction](../BUFFER_COVERAGE.md#release-pinned-buffer-cts)

The release-pinned CTS observation records 495 of 495 cases across 23 complete suite files on **each** of Node and Bun with macOS arm64 SwiftShader. Five suite files at the earlier vendored revision passed 111 cases on Bun. Node, Bun and Deno also reproduced the three scalar compute readbacks and the 1,024-byte texture transfer oracle on this software adapter. The historical Metal buffer-copy observation, current Metal compute-service failure, and offline MSL, SPIR-V and HLSL checks each identify their own execution context. [Exact queries, counts and digests](observations.json)

Node, Bun and Deno also executed five single-color `rgba8unorm` Vulkan render passes across two submissions. Readback covered a first-use load, a snapshotted clear, preserved pixels after another load, zeroes after discard, and a second clear. The same fixture ran through the Node-hosted Doe C control on the same SwiftShader adapter. All four arms matched every one of 3,840 bytes, including row padding. Run `bun runtime/js/render-parity.js software` or `deno run --no-config --no-npm --allow-read=runtime/js --allow-env=DOE_JS_VULKAN_ABI --allow-ffi="$DOE_JS_VULKAN_ABI" runtime/js/render-parity.js software` with the Vulkan ABI and software ICD selected. The C arm uses `node runtime/js/render-parity.js c-vulkan-software` with `DOE_WEBGPU_LIB` and the same loader and ICD. Draws, render pipelines, depth, MSAA and hardware execution remain open. [Readback fixture](../render-parity.js) · [Host build instructions](../BUFFER_COVERAGE.md)

The Windows software gate ran the six-frame D3D12 buffer workload and four DXC-finalized compute kernels on WARP. Ubuntu's Mesa lavapipe gate ran buffer ordering, texture transfers, compute kernels and the policy fixture. An installed Electron 43.4.0 main process on Linux ran three completed compute submissions and verified 87 words. [Windows WARP gate](https://github.com/clocksmith/fawn/actions/runs/47608487632/job/145952515255) · [Linux lavapipe gate](https://github.com/clocksmith/fawn/actions/runs/47608487632/job/145952515429) · [Electron main gate](https://github.com/clocksmith/fawn/actions/runs/47608487632/job/145952515445)

The focused gate passed all 617 cases on each of Node and Bun across 31
release-pinned suite files on SwiftShader. The four WGSL override suites add
60 cases, including compute and render readback. The observation records both
adapter identities and ABI hashes.

Four additional validation suites previously produced 53 passes and 46 failures on Bun with macOS SwiftShader. These cover texture destruction, destroyed buffers in queued commands, error scopes and command debug markers. The observation records the passed and failed counts per query. [Diagnostic results](observations.json)

## What the inventory covers

| Source domain | Inventory unit |
| --- | --- |
| `w3c-webidl` | Parsed declarations, members, overloads, enums, inheritance and mixins from the dated W3C WebGPU IDL index. |
| `webgpu-spec`, `wgsl-spec` | Named sections and definition anchors of the dated W3C drafts, including WGSL grammar, built-ins and API algorithms. Each anchor is a review obligation. |
| `browser-webidl`, `blink-webidl` | The Chromium-pinned WPT WebGPU interface snapshot and the 112 Blink renderer WebGPU `.idl` files. Each pinned source has its own rows. |
| `configured-types` | Names of interfaces, members, unions and values in Fawn's pinned `@webgpu/types` index. The generator reads its names only. |
| `c-header-*`, `dropin-exports`, `c-*-exports`, `c-procedure-table` | Pinned C header exports and procedure typedefs, handle and record types, fields, flags and constants, Fawn's contracted exports, and the C runtime's explicit procedure lookup table. These define native-consumer obligations. |
| `package-types` | Every `doe-gpu` package subpath, the exports resolved through each typed subpath, declaration members, function signatures, inheritance and literal union variants. This includes the independent `doe-gpu/js` declarations. Imported upstream WebGPU definitions have separate source domains. |
| `cts-release`, `cts-diagnostic` | A wildcard query for every `src/webgpu/**/*.spec.ts` file at its exact Git revision. Each query includes its parameterized descendants. Case counts come from an actual CTS run. |

The API and WGSL snapshots, Chromium tree and blob IDs, CTS revisions, and Fawn source digests travel with the inventory. The two CTS revisions have different file sets. A complete suite-file result applies only to the revision, query and tuple recorded. Status from the C runtime, a Chromium build or a different CTS revision never supplies evidence for independent JavaScript behavior. [Inventory](inventory.json) · [WebGPU draft](https://www.w3.org/TR/2026/CRD-webgpu-20261116/) · [WGSL draft](https://www.w3.org/TR/2026/CRD-WGSL-20261128/)

## Regenerate or compare

For a local package, C header or procedure change, run `python3 runtime/js/acceptance/ledger.py --refresh-local`. This refresh resolves package exports with TypeScript 5.9.3. It loads the compiler from Chromium's development tools by default. Set `LEDGER_TYPESCRIPT` to the absolute path of `typescript/lib/typescript.js` to use another installation of that version.

For a full rebuild, the Fawn Chromium checkout must contain `493912937aec092fa95f4cfb002d2673d4b9f9e5`. The vendored CTS checkout at the location in `config/webgpu-cts-evidence.json` must contain `f08551b0fc4d6cfa5ba582a0235b571aa363102d`. The generator reads those Git objects directly, independently of checkout state. A full rebuild also uses `webidl2` 24.5.0 from Chromium DevTools. `LEDGER_WEBIDL2` can select an equivalent installation's `index.js`.

```sh
stage="$(mktemp -d)"
curl -fsSL 'https://www.w3.org/TR/2026/CRD-webgpu-20261116/' -o "$stage/ledger-webgpu.html"
curl -fsSL 'https://www.w3.org/TR/2026/CRD-WGSL-20261128/' -o "$stage/ledger-wgsl.html"
curl -fsSL 'https://api.github.com/repos/gpuweb/cts/git/trees/09fdb847d90d0b5bfe57068ce2eb9283cb77fc7f?recursive=1' -o "$stage/ledger-cts.json"
python3 runtime/js/acceptance/ledger.py --compare "$stage"
```

`--compare` reconstructs all entries in memory and reports drift. Use `--refresh "$stage"` to replace the generated inventory. The generator checks both W3C document hashes, the exact CTS file/blob set and Chromium source pins before replacement. To register a new observation, retain its checked result and exact query or workload in `observations.json`, then run the default check. To reproduce the release CTS subset, invoke `node runtime/js/tests/run-cts.mjs <clean-release-cts-checkout> bun software` with the documented Vulkan ABI and software ICD. [Vulkan setup](../BUFFER_COVERAGE.md)
