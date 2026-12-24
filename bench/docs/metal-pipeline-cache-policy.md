# Metal pipeline cache policy

Audience: Doe benchmark operators and contributors.

## Decision

Default Apple Metal Doe-vs-Dawn native compare lanes must run fair-cold. The default executor ids `doe_c_direct_metal` and `dawn_c_direct_metal` pass `--no-pipeline-cache`, and the Apple Metal compare config command templates carry the same flag. Cache-enabled runs must opt in explicitly through `doe_c_direct_metal_cache` or a config template that states the cache intent.

Cache-enabled lanes are cache-specific diagnostics unless the comparison side has an equivalent declared cache path. Do not use them as apples-to-apples Dawn-vs-Doe speed evidence.

## Where the cache lives

The C runtime CLI opens a Metal binary archive only when a run names a directory with `--pipeline-cache-dir`. The repository ships no prebuilt archive. `bench/kernels/doe_pipeline_archive.manifest` lists the kernels of the archive that the retired Zig runtime loaded by itself; comparability code reads it only to judge old receipts.

## Required artifact evidence

A fair-cold Apple Metal claim run must show all of the following in the emitted artifacts:

- the executor template or command includes `--no-pipeline-cache` on both sides;
- Doe `trace_meta.pipelineCache.state` is `disabled`;
- Doe `trace_meta.pipelineCache.reason` is `cli-flag`;
- comparability does not auto-mark `pathAsymmetry` only because the workload appears in `bench/kernels/doe_pipeline_archive.manifest`;
- report-level comparability coherence passes before any claim gate accepts the report.

Cache opt-in diagnostics should instead state that the binary archive is active and must not be promoted to strict comparable claim evidence.
