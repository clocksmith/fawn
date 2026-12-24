# Doe status: Cerebras and CSL

This is the live status front door for the Doppler to Doe to Cerebras lane.
[GOALS.md](../../GOALS.md#strategic-constraints) selects work; this lane is not in
the current selection, so the blockers below are its open items, not selected work.
Do not copy launch counts, verdicts, hashes, or transcript results into this
file.

## Current boundary

HostPlan schema version 3 adds optional integer `compileParams` to each compile
target. Version 2 fixtures migrate by changing only `schemaVersion` when they
do not need per-target parameters; emitters and validators now reject
non-integer parameter values.

The five Zig-built CSL command-line tools were removed on 2026-12-23. Version 2
of the quarantine manifest replaces its build-step list with `removedTools`;
[the quarantine page](../csl-quarantine.md) says what stops without the tools and
how to build them from history.

The generated snapshot is the current status surface:

- `bench/out/r3-cerebras-status/snapshot.json`
- `bench/out/r3-cerebras-status/snapshot.md`

Refresh it with the command in [the lane guide](../cerebras.md). For Gemma and
Qwen bring-up, record missing launch or blocker facts in the underlying receipt
and link it from the snapshot.

## Active blockers

- Complete real-session token, logits, and KV transcript evidence.
- Close the live TSIR-to-CSL execution wiring rather than relying on parallel
  classifier/template paths.
- Produce hardware receipts before making hardware execution, parity,
  performance, or efficiency claims.
- Keep model-specific acceptance bars in
  [`../cerebras-model-ledgers.md`](../cerebras-model-ledgers.md).

## Ground truth

- Lane front door: [`../cerebras.md`](../cerebras.md)
- Hardware procedure: [`../cerebras-hardware-runbook.md`](../cerebras-hardware-runbook.md)
- Claim rules: [`../claim-discipline.md`](../claim-discipline.md)
- Historical entries:
  [lane and runtime bring-up records](https://github.com/clocksmith/fawn/tree/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/docs/status/archive)
