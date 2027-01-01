# Runtime

`runtime/` contains the Doe engine and native bridge surfaces:

- `runtime/c/`
  - the C runtime, compiler and backend owners
- [`runtime/js/`](js/README.md)
  - experimental independent JavaScript core, compared against the C provider
- [`runtime/vendor/`](vendor/README.md)
  - pinned WebGPU header and third-party notices
- `runtime/bridge/`
  - package-facing native bridge code, addon glue, and repo-only runtime
    integration surfaces such as the ONNX Runtime plugin EP scaffold

This directory owns execution. Packaging and helper-only JavaScript surfaces
live under `packages/`.

## Directory Ownership

Treat `runtime/` as several surfaces:

- Authored runtime implementation: `runtime/c/` and bridge source under
  `runtime/bridge/`.
- Runtime tests: `tests/` in each `runtime/c/` owner.
  DRY repeated setup and assertions, but preserve behavioral coverage.
- Vendor surface: pinned third-party headers under bridge vendor directories
  are dependency inputs, not authored Doe runtime logic.
- Generated/build output: object files, probe shards, runtime-local
  benchmark output, and ORT smoke artifacts should stay untracked unless they
  are deliberately promoted as durable evidence.

Cleanup rule: authored source should stay explicit where backend semantics
diverge; share helpers only when behavior is already identical.

The [migration gates](../docs/c-migration/MIGRATION.doc.jsonl) decide what is qualified on
each platform.
