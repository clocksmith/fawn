# Gammatron workspace service: moved to Gamma

Gammatron (`@gamma/workspace`, formerly `@doe/gammatron` and "Fawn Workspace")
is owned by [clocksmith/gamma](https://github.com/clocksmith/gamma) under
[`projects/workspace`](https://github.com/clocksmith/gamma/tree/main/projects/workspace).
Its source, tests, qualification harness, deploy files, UI and service schemas
live there. Gamma commit `4f7a1d34eda391f49385b1ee7c8da89c6399c20a` ported the
behavior of every Fawn workspace commit made after the import; the two rename
commits were already in Gamma.

Fawn keeps the browser integration:

- the Fawn browser build and its WebGPU runtime flag ABI
  ([`browser/chromium/scripts/browser-runtime-selector.mjs`](../chromium/scripts/browser-runtime-selector.mjs)),
  which Gamma's hash-pinned Fawn launch option passes to `Fawn.app`;
- the GPU presentation oracle and graphics capture harness used by the Fawn
  graphics campaigns, now in
  [`bench/external-projects/webgpu-graphics-campaigns/`](../../bench/external-projects/webgpu-graphics-campaigns/README.md);
- the workspace contract, status and frozen qualification case set that bind
  the retained evidence under `reports/fawn-workspace/`
  ([contract](../../docs/fawn-workspace-contract.doc.jsonl),
  [status](../../docs/status/fawn-workspace.doc.jsonl)).

## History

The last Fawn tree with the workspace is commit
`e0ef18cbeb152cf86d43b3279b99a2ee85f98010`; the last change to it there is
`33fb97d7b248a937a28220c1962306fa76125b9d`. Retained evidence names
`browser/workspace/...` paths as they were at its recorded source commit; read
them with `git show <commit>:browser/workspace/<path>`.
