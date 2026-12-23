# C against Zig on Apple M3, Node package: rules fixed before any run

Written 2026-12-23, before either library was timed. The gate is in docs/c-migration/MIGRATION.md:
keep the M3 Node fallback until current builds retest uploads, pipeline creation and queue completion.

- Same public doe-gpu JavaScript and the same native addon in both arms. Only DOE_WEBGPU_LIB differs.
- Both libraries built today from commit 9ccf435e90, optimized, on this machine.
- Persistent shader caches off in both arms. Each process runs every case for one library.
- Processes alternate C, Zig, Zig, C, ... so drift hits both arms alike.
- Every case checks its output against values computed in JavaScript. A wrong or missing output fails the arm.
- A process's figure for a case is the median of its samples. The arm's figure is the median over processes.

Pass, for the path as a whole:
1. The geometric mean of C/Zig latency over all cases is at most 1.10.
2. In each of the three named groups (upload, pipeline, completion) the geometric mean is at most 1.15.
3. No single case is slower by more than 1.5x, unless the absolute difference is under 20 microseconds.
4. Peak process memory with C is at most 1.10x Zig.

Anything else is a fail and the Zig fallback stays until it is fixed or the owner decides otherwise.
- 14:52: before any timing was read, the large test shader's bare literal 1 became 1.000000, because Zig rejected f32 * 1.
- Also renamed the helper functions: one was called f16, a built-in type name that Zig refuses and C accepts.
- Round 1 (14:49 to 14:52, C at 9ccf435e90) failed rule 3 on both readback cases. Round 2 uses the same rules, script and Zig library; C is c98a666a11 with the direct-copy fix.
