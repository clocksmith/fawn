# CSL quarantine boundary

The Cerebras (CSL) lane is preserved but parked. No default build, package or
native gate depends on it, and its state is no evidence about a native backend.
The [quarantine manifest](../config/csl-quarantine.json) names its sources.

## What runs today

- The C port of the CSL compiler and its tests: `make -C runtime/c/compiler test-csl`.
- The Python drivers in `bench/csl/tools/` and the runners in
  `bench/runners/csl-runners/`, on CSL that is already generated. Running them
  needs the Cerebras SDK and access to it.
- The committed fixtures in `bench/csl/examples/` and their schema and mirror gates.
- Backend-matrix and semantic-fixture tools include CSL only with `--include-csl`.

## What needs a tool from Git history

Five tools were built only by the retired Zig runtime: `doe-csl-host-plan-tool`,
`doe-csl-sim-runner`, `doe-csl-bundle-emitter`, `emit-csl` and
`doe-emit-tsir-attention-canary`. The C port has their library code but no
command-line tools. Lowering a model configuration to a HostPlan bundle,
regenerating CSL from WGSL and the governed simulator lane therefore stop with an
error until those tools are supplied.

To build them, use Zig 0.15.2 in a separate worktree of the last commit that has
`runtime/zig`:

```sh
git worktree add ../doe-zig "$(git log -1 --format=%H --diff-filter=D -- runtime/zig/build.zig)^"
cd ../doe-zig/runtime/zig
zig build csl -Denable-csl=true
export DOE_CSL_TOOLS_DIR="$PWD/zig-out/bin"
```

Runners look only in `DOE_CSL_TOOLS_DIR` or at the path given on their command line.

## Re-entry

Returning CSL to active work needs an explicit scope decision, matching source and
fixture provenance, and the dedicated CSL acceptance gates.
