# C against Zig on Linux and Windows, Node package: rules fixed before any run

Written 2026-12-23 before either library was built or timed on these machines.

- Same script, cases, groups and pass rules as `../20261223-m3-c-zig-node`: all cases
  at most 1.10; upload, pipeline and completion groups at most 1.15 each; no single
  case over 1.5x and 20 microseconds slower; peak memory at most 1.10x; every output right.
- Zig is `9ccf435e90` built with `zig build dropin -Doptimize=ReleaseFast`. C is
  `5a4b4337d6`, built optimized by the project's own package builder.
- Both arms use the same physical AMD GPU, checked from the adapter each process
  reports. A process that reports another adapter, or a software one, fails its arm.
- Doe's shader cache and the driver's on-disk shader cache are off in both arms
  where the driver allows it.
- Eight processes per arm, in the order C, Zig, Zig, C, one GPU process at a time.
- On Linux the kernel log is read after every process. Any new GPU timeout or reset
  stops the run, and the run counts as unfinished, not as a pass or a fail.
- A failed rule stays failed. A fix to C starts a new, separately reported round.
- Linux round 1 (15:12 UTC-5) failed the upload group and rule 3 on `pipeline_large_new`
  and `readback_4b`. The large shader ended in `s != s`. Zig emits an ordered compare
  for it, which is always false, so the driver deleted the shader's work: 13 machine
  instructions against 941 for C. From round 2 the shader adds
  `select(0u, 1u, s > 1.0e30)` to its result, so its work cannot be dropped. (A first
  try still paired that test with an index check that Zig's bounds guard made provably
  false on Metal.) Both sides then give 941 machine instructions on RADV, and equal
  build and run times in Metal. No rule changed. The Mac comparison used the
  same shader and is repeated with this one.
- With equal shaders the driver work is equal, but Zig does it at first use and C at
  creation. MIGRATION.md asks that a harness measure its declared scope in both arms,
  so from round 2 every pipeline case runs from creation through its first completed
  use. Limits are unchanged. This version of the script is used on all three machines.
- Linux round 2 (corrected shader, pipelines timed through first use) failed the upload
  group (1.333) and rule 3 on `readback_4b` (2.47x). Before round 3 three things changed,
  none of them a rule: the Node addon spins by time and not by call count before it
  sleeps, for both runtimes; C no longer wakes its idle progress thread each time a call
  ends; and C no longer builds an error record for each successful write.
- Linux round 3 failed only the upload group (1.181 against 1.15). Before round 4 one
  thing changed: C writes to an idle Vulkan queue under one lock and returns, instead of
  going through the general path. This replaces round 3's error-record change.
- Linux round 4 passed every rule. It is confirmed by one more round built from the
  committed code; both must pass. The withdrawn Mac result is repeated as Mac round 3,
  with this script and the same committed code.
- Windows, set before any Zig timing there was seen: both sides use explicit bind group
  layouts, because Zig's D3D12 backend rejects automatic ones. Linux and Mac keep automatic
  layouts. Every process starts in a fresh working folder with the shader cache off.
- Found before any Windows round, while setting one up: Zig ignores DOE_SHADER_CACHE_DIR
  and has been writing its own shader translation cache under HOME in every Mac and Linux
  round so far, while C's cache was off. The rule above says both are off, so those rounds
  do not count, including Linux round 4, whichever way they went. From here each process
  calls both runtimes' own switch, doeNativeDeviceDisablePersistentCache, and stops
  unless it reports success. Each round also checks that neither runtime added a cache
  file. No limit changes.
- The judged code is one commit for all three platforms. It adds the short write path to
  Metal, because Mac round 3 missed the upload limit (1.160 against 1.15).
- Windows round 1 failed: peak memory was 1.132 times Zig's against a limit of 1.10. It
  stays failed. The cause was in the shared Node package, not in either runtime:
  onSubmittedWorkDone returned at once after a queue write, because only submissions
  counted as pending. C sends D3D12 writes later, so its uploads were neither waited for
  nor paced. The upload times of that round are not like for like either.
- Fixed in the package, for both runtimes. This changes the upload cases on every
  platform, since they now ask the runtime to finish, so Mac round 4 and Linux round 5
  are repeated with the final commit. No limit changes.

## Final rounds: Mac 5, Linux 6, Windows 2 (written 2026-12-23 before any of them ran)

Sources: Fawn tree c2b086da6a11 for C, the addon and the package (adds the layout-release and timestamp fixes; still written before any final round ran); the same pinned Zig libraries as before.
Why new rounds: the package fix (queue writes count as submitted work) changes what every upload case
measures on every platform, so Mac 4 and Linux 5 passed on a different test and Windows 1 failed on memory.
Also new since those rounds: C closes its idle Vulkan instance with the last adapter, and the subgroup
language check. Neither is in a measured case.
Unchanged: bench.mjs, judge.mjs, all limits (1.10 all, 1.15 per group, no case over 1.5x and 20 us,
memory 1.10x), disk caches off in both arms, 8 processes per arm in the order CZZC CZZC CZZC CZZC,
explicit layouts on Windows only.
One round per platform. A failed rule stays failed and is reported.
Correctness, same commit: every package integration test on C and Zig on each platform. A test that passes
on Zig and fails on C blocks removal on that platform.
