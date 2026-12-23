# C against Zig in Node on Apple M3, 2026-12-23

**This result is withdrawn.** The
[repeated comparison](../20261223-c-zig-node/README.md) replaces it. The large test shader ended in
`s != s`, which Zig compiles to a comparison that is always false. A driver can then
delete the shader's work, so the large pipeline case did not compare equal work. A
first look with a corrected shader has C about 1.6 times slower on that case, which
would fail the single-case rule. The Zig fallback for this path stays until a
corrected run passes. The other cases do not use that shader.

As first reported, the C runtime passed the Apple M3 Node retest that
`docs/c-migration/MIGRATION.md` requires. The pass rules in [CRITERIA.md](CRITERIA.md)
were written before any timing.

| Rule | Limit | Round 1 | Round 2 |
|---|---|---|---|
| All cases, C/Zig geometric mean | 1.10 | 1.079 | 0.785 |
| Uploads | 1.15 | 1.066 | 1.079 |
| Pipeline creation | 1.15 | 0.511 | 0.559 |
| Queue completion | 1.15 | 0.852 | 0.871 |
| Single cases over 1.5x and 20 µs | none | 2, failed | none |
| Peak memory, C/Zig | 1.10 | 0.350 | 0.079 |

Round 1 failed. Reading 4 bytes back took 21.9 times as long in C and 1 MiB took
4.6 times as long, because C sent every copy through the GPU while Zig copied idle
shared buffers directly. C now does the same for small copies between idle buffers
(`runtime/c/native/src/metal_host_copies.c`). Round 2 repeats the same script, rules
and Zig library; the two ratios are 0.77 and 0.87.

What the numbers do not say:

- C is still slower at one thing measured here: a large new pipeline takes 27.0 ms
  against 21.6 ms, 1.25 times as long. The pipeline group passes partly because
  C reuses an identical pipeline in 9 µs against 116 µs. Without that case the
  group is 1.07, which also passes.
- The machine was shared. The one-minute load average was 28 to 29 in round 1 and
  43 falling to 30 in round 2. Runs alternated C, Zig, Zig, C to share the drift.
- Zig's peak memory varied widely between rounds (779 MB and 3,548 MB), so only
  the direction of the memory result is reliable.
- These are 15 new cases across the three required groups, not a rerun of the 27
  cases in the October snapshot.
- This covers compute in Node on one M3. It says nothing about rendering, other
  runtimes, Linux or Windows.

Both libraries were built optimized from public source: Zig from `9ccf435e90`
(`zig build dropin -Doptimize=ReleaseFast`, Zig 0.15.2, SHA-256
`8fa85c56a84b71842f56bfd111906b38cb97ae2f5b18797655f6a7961774c2a4`), C in round 2
from `c98a666a11` (`make -C runtime/c package`, SHA-256
`78341b26f903d80ae1923c0c1f686a958fab442625bc598c949d38f23398dfb9`). To repeat, run
`DOE_WEBGPU_LIB=<library> DOE_SHADER_CACHE_DIR= node bench.mjs <doe-gpu>/src/index.js`
in the order above, save each output as `run-NN-c.json` or `run-NN-z.json`, and run
`node judge.mjs` beside them. [results.json](results.json) holds every process.

The packed `doe-gpu` and `doe-gpu-darwin-arm64` packages, staged from that C build in
a checkout with no `runtime/zig`, also pass the required clean-install test: a new
project loads the C library with the digest above and its shader output matches.

Commits in this folder were renumbered on 2026-12-23, with no file changed:
`9ccf435e90` is now `ec304d749f`, and `c98a666a11` is now `6d34b9a1b6`.
