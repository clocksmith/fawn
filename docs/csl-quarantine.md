# CSL quarantine boundary

The Cerebras (CSL) lane is preserved but parked. No default build, package or
native gate depends on it, and its state is no evidence about a native backend.
The [quarantine manifest](../config/csl-quarantine.json) names its sources and
what was removed.

## What runs today

- The C port of the CSL compiler and its tests: `make -C runtime/c/compiler test-csl`.
- The C generator of the TSIR manifest fixtures, for nine of the twelve. The three
  for Cerebras (`wse3`) stay as the Zig compiler last wrote them.
- The Python runners and drivers, on CSL that is already generated. Running them
  needs the Cerebras SDK and access to it.
- Backend-matrix generation includes CSL only with `--include-csl`; without it the
  CSL column stays `not_wired`. Existing historical reports remain unchanged.

## Removed tools

Five command-line tools existed only as Zig builds. They were removed on
2026-12-23 by owner decision. The last commit that has them is
`7dafae9ecf0fadb2944b9ac964e33babf639e337`.

| Tool | What stops without it |
| --- | --- |
| `doe-csl-host-plan-tool` | Lowering a model configuration to a HostPlan bundle: the E2B and 31B full-graph runners, the Qwen compile and byte-identity tools, the governed lane, the INT4 PLE transcript, and `--rebuild-hostplan` in the hardware scripts |
| `doe-csl-sim-runner` | The governed lane |
| `doe-csl-bundle-emitter` | Regenerating CSL from WGSL in the governed lane |
| `doe-emit-csl` | Emitting CSL from one WGSL file; semantic-fixture capture with `--include-csl` for a commit after the removal |
| `doe-emit-tsir-attention-canary` | Emitting the attention-canary CSL that the two TSIR attention runners compile |

The C port has part of the library code of these tools
([known gaps](../runtime/c/compiler/CSL_GAPS.md)) but no command-line tools. Its
op table also differs from the one in `doe-csl-host-plan-tool`, so it does not
replace that tool.

To build them, use Zig 0.15.2 in a separate worktree of that commit:

```sh
git worktree add ../doe-csl-tools 7dafae9ecf0fadb2944b9ac964e33babf639e337
cd ../doe-csl-tools/runtime/zig
zig build csl -Denable-csl=true
export DOE_CSL_TOOLS_DIR="$PWD/zig-out/bin"
```

Runners look only in `DOE_CSL_TOOLS_DIR` or at the path given on their command
line, and stop with an error when the tool is in neither.

The [migration inventory](c-migration/zig-inventory.json) and sealed receipts
still name the removed sources; they are history and stay unchanged.

## Removed emitter

The Zig TSIR compiler had a CSL emitter of its own. It was removed with the rest of
the Zig runtime on 2026-12-24. The C port has the same emitter; that both write the
same CSL has not been shown. The last commit with the Zig one is
`0e33d39054b1e4a9bcb4c366bf0d4456948c62fc`. In `runtime/zig` of that commit,
`zig build test-csl -Denable-csl=true` tests it.

## Re-entry

Returning CSL to active work needs an explicit scope decision, matching source and
fixture provenance, and the dedicated CSL acceptance gates.
