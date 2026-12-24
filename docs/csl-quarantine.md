# CSL quarantine boundary

CSL is preserved but optional. The owner explicitly excluded it from the active
Zig-to-C native parity campaign on 2026-10-25. This scope decision is not evidence
that any remaining native test failure passes, or that physical backend parity
has been qualified.

The canonical [quarantine manifest](../config/csl-quarantine.json) identifies
its compiler/runtime source owners, opt-in targets and pre-quarantine Git blobs.
Source files remain at their original paths so retained source receipts and
historical fixtures stay recoverable. No implementation or sealed evidence is
deleted. The [immutable migration inventory](c-migration/zig-inventory.json)
continues to describe its original baseline, including CSL.

## Default and opt-in paths

- `runtime/zig` holds the five dedicated CSL tools, the compiler sources they need
  and their tests. Nothing there builds without explicit `-Denable-csl=true`.
- C build/package/Fawn defaults do not depend on CSL or Zig.
- Backend-matrix generation leaves CSL explicitly `not_wired` by default;
  `--include-csl` evaluates the preserved optional receipts without changing native
  readiness requirements. Existing historical matrix reports remain unchanged.
- Default semantic-fixture capture omits CSL. `--include-csl` preserves an
  explicit legacy comparison route; incompatible fixture sets still fail
  comparison rather than silently dropping old artifacts.

From `runtime/zig`, with the repository-pinned Zig toolchain:

```sh
zig build csl -Denable-csl=true
zig build test-csl -Denable-csl=true
```

Each named CSL tool can still be built separately with that option. Merely
setting the option does not add CSL tools to the default installation. Dedicated
CSL Python runners are explicit optional entry points; their tool builds select
the option themselves. Cerebras SDK execution still requires its own installed
prerequisites and authorization; enabling source compilation grants neither.

Runners look for the five tools at the path given on their command line, or in the
directory named by `DOE_CSL_TOOLS_DIR`. After the build above, set it to
`runtime/zig/zig-out/bin`. A runner that needs a missing tool stops with an error.
The example inputs and the Python drivers that runners use are in `bench/csl/`; they
are copies, and the originals stay in `runtime/zig`.

## Qualification and re-entry

Native test failures, unsupported hardware and incomplete qualification remain
visible in their existing gates. CSL is not a substitute backend and its optional
status cannot weaken a native oracle. Re-entry requires an explicit scope change,
matching source/fixture provenance, and the dedicated CSL acceptance gates. This
quarantine does not claim a C implementation of CSL.
