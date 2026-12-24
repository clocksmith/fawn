# CATSCAN: CSL tools

Parent: [Runtime](../CATSCAN.md)

## Target

Keep the parked CSL tools buildable until the CSL lane is resumed or dropped.

## Authority

- Owns the five CSL command line tools and the compiler sources they need.
- Does not own the WebGPU runtime or compiler; those are in `runtime/c`.

## Scope

- Includes this directory.
- [CSL quarantine](../../config/csl-quarantine.json) names the sources and steps.

## Contracts

- Inputs: WGSL, execution manifests and host plans; see [`examples`](examples).
- Outputs: CSL sources, bundles, host plans and simulator receipts.

## Invariants

- Nothing builds without `-Denable-csl=true`.
- No default build, package or check depends on this directory.

## Acceptance

- `zig build test-csl -Denable-csl=true` passes.
- Evidence: [`build.zig`](build.zig).

## Non-goals

- WebGPU execution and new Zig features.

## Freedom

Internals may change while the tools keep their output.
