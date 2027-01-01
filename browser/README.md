# Browser

`browser/` contains the Chromium integration for the **Doe** runtime in
[clocksmith/fawn](https://github.com/clocksmith/fawn). **Fawn** names the custom
Chromium browser. The browser-agnostic **Gammatron** workspace service lives in
[clocksmith/gamma `projects/workspace`](https://github.com/clocksmith/gamma/tree/main/projects/workspace).

- `browser/workspace/`
  - pointer only: Gammatron moved to Gamma; Fawn keeps the browser integration
    (runtime selector flag ABI, GPU presentation oracle and capture harness in
    `bench/external-projects/webgpu-graphics-campaigns/`) and the evidence
    binding (see the [pointer](workspace/README.md)). The
    [workspace contract](../docs/fawn-workspace-contract.doc.jsonl) owns its
    requirements and [status](../docs/status/fawn-workspace.doc.jsonl) records what is
    established.
- `browser/chromium/`
  - optional Chromium runtime-integration contracts, scripts, and diagnostics,
    plus the hosted demonstration pages under `resources/`
- `browser/chromium_webgpu_lane/`
  - the Chromium checkout/build tree when kept in-tree

Chromium hooks and browser-runtime integration are added only when measured benefits justify their compatibility
and maintenance costs; Dawn remains the incumbent browser runtime.

Keep workspace authority, browser smoke, browser benchmark projection, and
Chromium checkout management separate even when they share scripts or artifacts.
