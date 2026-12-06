# Reusable compute programs

The [fixed-shape compute interface](../reusable-compute-programs.md) lets a
consumer retain compatible pipelines, buffers and bindings across invocations.
It distinguishes resource reuse, host-side command replay and GPU recording.
Receipts identify the path that actually ran. Ordinary unchanged applications
remain the comparison required by the [three proofs](../thesis.md#three-proofs).

## Current boundary

- The [bounded Linux/Vulkan milestone](https://github.com/clocksmith/fawn/blob/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/bench/out/compute-program/20260907-command-storage/README.md)
  exercised the retained package in Node, Bun and Electron main-process sessions.
  It covered independent outputs, preparation failure, cancellation, clean close,
  recreation and a surviving worker parent. That revision's AMD fixture
  established its declared arithmetic and spike-oracle results.
- The [ordinary-comparison record](https://github.com/clocksmith/fawn/blob/cf89bce7b9ed096c7d406cffe62dfa9e386e7902/bench/out/compute-program/20260907-command-storage/ordinary-incumbents.tsv)
  retains higher Doe tails on some workloads. Missing incumbent parity excludes
  the affected rows from equivalent-work timing. The [decision policy](../../config/compute-program-decision.json)
  keeps these results diagnostic.
- The [A/A calibration](../../bench/out/compute-program/20260920-calibration-retry-04/README.md)
  completed its procedure. CPU and tail uncertainty still limit the size of
  gain it can resolve. The [measurement contract](../compute-program-resolution.md)
  records warmup, timing boundaries and the conditions for a fresh baseline.

## Open obligations

- Establish a material complete-application advantage with matched outputs,
  resolve the ordinary encoding and submit/wait tails, and audit the Deno/wgpu
  host path before admitting its timing. Independent reproduction requires
  another developer to exercise the retained artifacts on declared hardware.
- Qualify physical Metal and D3D12 independently for each package, capability,
  lifecycle and workload. Peak device residency, shared-device mutation, abrupt
  worker termination, physical driver loss and Electron renderer execution
  each need separate evidence.
- Broader [shader and CTS coverage](compiler-and-webgpu.md), signed release
  artifacts, independent registry installation and retained adoption remain
  separate obligations. Interactive editing, equipment integration and
  agent-assisted research also require their own complete-task evidence.
- The [package evaluation policy](../../config/compute-program-external-evaluation.json)
  owns provider identity and contention admission. The [program contract](../reusable-compute-programs.md)
  routes package qualification, matrix replay, state update approval and
  candidate evaluation. The [runtime status](runtime-backends-and-bench.md)
  owns the application and browser acceptance boundaries.

[Previous detailed status, failed experiments, unavailable artifacts and evidence pointers](https://github.com/clocksmith/fawn/blob/a64904d8db5f85b5e3740f6482496c6bf3b8ce84/docs/status/reusable-compute-programs.md).
