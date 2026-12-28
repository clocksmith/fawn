# MiniLM dispatch diagnostic

Use this to find which GPU commands account for a difference in the
`sentence-embedding` application. The diagnostic imports the application and
provider setup from [metal-applications](../metal-applications/README.md).
It does not enter the comparison or change its frozen contract.

## Record a process

Use the prepared application workspace, provider package and library from the
comparison. On Windows pass the same `--dxc FILE` used by the JavaScript
runtime. Use a fresh output directory per process and the same step counts
throughout. On a shared machine, check that it is idle and hold its exclusive
GPU lease for one invocation, releasing it immediately after the process ends.

```sh
node probe.mjs --provider dawn --mode plain --variant base --out dawn-plain \
  --workspace "$WORK" --doe "$DOE" --library "$LIB" --warm 5 --samples 5
```

For each of `dawn`, `doe` and `doe-js`, record `plain` and `gpu`. Optionally
record `log` to separate logging overhead from the cost of the timestamps.
Rotate process order across repetitions. Keep each repetition separate.

Dawn can round short intervals to zero. Use `--dawn-raw` on **all** Dawn
processes in a diagnostic set to pass
`disable-dawn-features=timestamp_quantization` to that provider at creation.
The default is unchanged. Both the requested option and the smallest positive
observed timestamp increment are recorded. Verify the effect on each machine.

- `plain` records adapter selection and device creation. It leaves command
  recording and submission alone.
- `log` also records submitted dispatches, source hashes, grids, queue writes,
  clears and buffer copies. It preserves compute pass boundaries.
- `gpu` splits each measured compute pass into one pass per dispatch and
  replays the pipeline and bind groups. It brackets buffer clears and copies
  with empty timestamped passes. Each measured step uses one query set.
  A single extra submission resolves and reads all sets after the application
  has returned its output. Providers may do internal work at each submit.

The first step and the requested warm steps precede the measured steps.
The wall times run from the application's begin call through the return of
its host tensor. The instrumented times include extra encoding and GPU work.
The end-of-run query readback is outside them. Queue writes have host times
and byte counts only. Timing them on the GPU would require extra submissions.

## Compare controls

Use `base` first. Then change just `--variant` and the output folder.

- `no-subgroups` hides the subgroup feature family from the application. Inspect
  the captured MatMul counts to see whether the application changed kernels.
- `scalar-tiles` changes the workgroup arrays in three known float32 MatMul
  shaders on Doe only. This is a WGSL experiment with explicit scalar loads
  and stores. It does not reproduce a particular driver's machine code.
  Unknown MatMul source hashes stop the experiment. Each record retains
  both the original source hash and the hash submitted for compilation.

Run the offline report with the output directories for one matched set.
Include the plain Dawn baseline and a base pair for every tested provider.

```sh
node report.mjs dawn-plain dawn-gpu doe-plain doe-gpu js-plain js-gpu
node --test probe.test.mjs
```

`run.json` retains machine and loaded library identity, requested and enabled
features, step times, raw GPU timestamps in nanoseconds, command events and
the SHA-256 of `output.bin`. The report recomputes GPU totals, checks output
bytes and compares ordered shader labels, entry points, hashes and grids.
Check `sameSequence` before attributing a difference to shader execution.
A mismatching output produces a nonzero exit. Inspect the device identity in
each receipt before comparing providers on a machine with multiple adapters.

GPU totals are means per measured step. The signed residual is the first to
last timestamp interval minus the sum of the dispatch, clear and copy times.
Gaps can include host waits, internal commands and scheduling. Independent
Vulkan dispatches can overlap when they share a barrier. Their summed
timestamps can change even when the application's wall time stays the same.
Quantization can also give a short operation zero duration. The report
retains both effects. The difference in wall times includes process
variation. Use repeated runs to assess it. These results are diagnostic only.
