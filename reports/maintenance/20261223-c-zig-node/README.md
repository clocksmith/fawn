# C against Zig in the Node package on macOS, Linux and Windows, 2026-12-23

The C runtime passes the speed, memory and output rules that
`docs/c-migration/MIGRATION.md` requires before Zig can be retired, on all three
platforms. Parts of the WebGPU conformance suite were then compared on all three. What
passed on Zig only is fixed in C, except limits that Zig reports and cannot use. The Zig
runtime was removed on 2026-12-24. The first version of this report found one thing only
Zig could do: sample one mip level or array layer of a texture while rendering to
another, which is how mipmaps are usually made. C now does it on all three platforms.

Every limit in [CRITERIA.md](CRITERIA.md) was set before the first run and none was
changed. This replaces the withdrawn
[Apple M3 comparison](../20261223-m3-c-zig-node/README.md).

| Rule | Limit | Apple M3, Metal | Radeon 8060S, Vulkan | Radeon laptop GPU, D3D12 |
|---|---|---|---|---|
| All 15 cases, C/Zig geometric mean | 1.10 | 0.942 | 0.863 | 0.271 |
| Uploads | 1.15 | 1.047 | 1.123 | 0.249 |
| Pipeline creation and first use | 1.15 | 0.994 | 0.737 | 0.367 |
| Queue completion | 1.15 | 0.908 | 0.812 | 0.363 |
| Single cases over 1.5x and 20 µs | none | none | none | none |
| Peak memory, C/Zig | 1.10 | 0.750 | 0.843 | 1.073 |
| Wrong outputs, failed processes | 0 | 0 | 0 | 0 |

Below 1 means C is faster or smaller. Each round is eight processes per runtime in
the order C, Zig, Zig, C, with both disk caches off.

## Package tests

All 93 Node integration tests, on both runtimes and the same source:

| | C pass | C fail | Zig pass | Zig fail | Pass on Zig, fail on C |
|---|---|---|---|---|---|
| macOS | 86 | 6 | 54 | 38 | none |
| Linux | 91 | 1 | 86 | 6 | none |
| Windows | 87 | 4 | 25 | 66 | none |

The rest were skipped. With the fixes described below and three new tests, C passes 92
of 96 on macOS, 94 on Linux and 91 on Windows. Nothing that passed before fails now.
This table compares whole test files, so it can hide a
difference inside a file that fails on both. Each of those files was also compared by
where it stops:

- `texture-view-swizzle` on macOS: Zig reads swizzled views correctly and fails later,
  on color attachments. C refused to bind them. It now passes the whole file.
- `3d-color-attachment` on macOS: C refused a valid depth slice. Zig accepts it and
  writes to the wrong slice. C now passes.
- `render-pass-descriptor` on macOS: C got further than Zig, and now passes.
- `c-modules` needs a C program that had not been built, and does not use either
  runtime. Built, it passes on macOS and Linux. It was not repeated on Windows.
- `timestamp-normalization` on Windows lacked a source file. With it, C passes and Zig
  fails.
- `adapter-pci-identity` and `texture-destroy-memory` expect Linux and stop at the same
  line on both runtimes.

A packed `doe-gpu` with its platform package also installs into a clean project, loads
C and gives the right shader output on all three.

## Texture and rendering operations

[operations.mjs](operations.mjs) runs 24 operations on both runtimes through the
package, with expected values taken from the specification. They come from six native
Metal clients that aborted on C, plus close variants:

| Correct out of 24 | C before the fixes | C after | Zig | Works on Zig only |
|---|---|---|---|---|
| Apple M3, Metal | 8 | 24 | 5 | none |
| Radeon 8060S, Vulkan | 20 | 24 | 12 | none |
| Radeon laptop GPU, D3D12 | 19 | 24 | 0 | none |

The first version of this table said 23 operations. The script always had 24, and the
count was wrong. On Metal, the column before the fixes already has the swizzle fix.

The fixes: reading one part of a texture while rendering to another, on all three;
point lists, slices of 3D textures, reading an attached depth or stencil texture,
reading a storage texture after a write, and sample masks without a color target, on
Metal; clamping anisotropy above 16 on Metal and D3D12; and every storage texture
format, including `bgra8unorm`, on all three. They came after the timed
rounds, which were not repeated. No timed case renders or samples a texture.

After the fixes, all 95 native clients that build on macOS pass on the M3, and all 97
Linux GPU clients pass on the Radeon. On Windows, only the 20 clients that cover this
work were run. They pass. Their first runs there found three D3D12 bugs, now fixed:

- FXC refuses a write to an array element with a computed index in a function variable
  (error X3500). Those shaders now go to DXC.
- A pass that followed the creation of its texture directly was refused, if the texture
  had mips or layers.
- Compute shaders that read `subgroup_id` did not compile.

Zig was not tested on these clients.

## Conformance suite

Parts of the WebGPU conformance suite were run on both runtimes, case by case.

`webgpu:api,operation,*` on Linux with software Vulkan:

| 10,010 cases | Pass | Fail | Skip | Crash | Warning |
|---|---|---|---|---|---|
| C | 7,176 | 80 | 2,754 | 0 | 0 |
| Zig | 6,508 | 1,696 | 1,787 | 18 | 1 |

An earlier version of this table counted three spec files without tests as crashes on
both runtimes.

Zig passes 342 cases that C skips. All of them need `texture-formats-tier1`, which
requires blending on the snorm formats. That driver cannot blend them, so C does not
offer the feature. Zig offers it anyway. The cases that need these features were then
run on the Radeon, which has them:

| 1,374 cases, Radeon on Linux | Pass | Fail | Skip |
|---|---|---|---|
| C | 1,039 | 0 | 335 |
| Zig | 415 | 624 | 335 |

Nothing in that list passes on Zig only. All of `webgpu:api,operation,*` was then run on
the Radeon as well:

| 10,010 cases, Radeon on Linux | Pass | Fail | Skip | Timeout | Warning |
|---|---|---|---|---|---|
| C | 8,163 | 57 | 1,790 | 0 | 0 |
| Zig | 6,526 | 1,691 | 1,790 | 2 | 1 |

No case passes on Zig only, and the 57 that fail on C fail on Zig too. Inside three of
them, all `textureGather` on depth formats, 102 subcases first passed on Zig and failed
on C. Run one by one, Zig fails all of them.

Then came 3,652 validation and shader cases on the Radeon: the ones that need the same
format features, and the open ones from the software run.

| 3,652 cases, Radeon on Linux | Pass | Fail | Skip |
|---|---|---|---|
| C | 3,537 | 4 | 111 |
| Zig | 3,434 | 107 | 111 |

One case and two subcases pass on Zig only. They are in the list below.

Zig was still ahead in some places. On software Vulkan, 99 validation and shader cases
passed on Zig and failed on C. On the M3, C refused 53 valid shaders that convert whole
matrices between `f16` and `f32`, and the stencil of some new textures was not cleared
before a copy. All but the cases below are fixed.

Those were closed last:

- The depth that a shader writes is now kept inside the viewport's range, on Metal and on
  Vulkan. Six cases on the M3 showed this.
- Control flow may be nested 127 levels deep. One shader needed it.
- Two pointer arguments may refer to the same variable if the function does not use one of
  them. Two subcases needed it.
- Storage bindings above 4 GB are a limit that Zig reports and cannot use: it keeps the
  length of a binding in 32 bits. C does too, and reports what fits.

The five suite files with these cases pass completely in C on the M3, on software Vulkan
and on an Intel GPU: 767 cases.

C also accepted invalid shaders in 219 subcases where Zig did not. In 96 they used a
language feature that C does not list, and C rejects those now. The other 123 are
constant values for `pow`, `mix` and `textureStore`. There Zig also refuses valid
shaders, so they do not keep it. `textureStore` and `pow` are fixed. `mix` is not.

C had a larger gap of its own on Metal. On the M3, it failed 24,447 of the 94,085
`shader,execution` cases that it passes on Linux, each with a reported error. Nearly all
had one of three causes, fixed since:

| Cases | What C refused |
|---|---|
| 21,444 | shaders with many structs, such as those that sample a texture with an offset |
| 2,735 | cube array textures |
| 142 | subgroup masks |

So far, only 111 of the subgroup cases have been repeated with the conformance suite.
They all pass. Native clients cover the other two causes.
Zig was run on 1,918 of the failing cases, from all 91 tests they belong to, and passed
none.

### Windows

On Windows, Zig ran first, and C then ran the 54,688 cases in which Zig passed anything:

| D3D12, Zig | Cases | Pass | Fail | Skip | Crash |
|---|---|---|---|---|---|
| `api,operation` | 10,010 | 362 | 6,894 | 2,754 | 0 |
| `api,validation` | 43,575 | 15,337 | 15,396 | 12,842 | 0 |
| `shader,validation` | 46,477 | 27,411 | 11,161 | 7,900 | 5 |
| `shader,execution`, 2,400 cases spread evenly | 2,400 | 0 | 1,168 | 1,232 | 0 |

844 subcases passed on Zig only, also when each ran alone, twice:

- 708 ask for more than the default of five limits: sampled and storage textures, uniform
  buffers, vertex buffers and vertex attributes. C offers the defaults. Zig offers more, but
  cannot create a pipeline that uses even two textures, uniform buffers or vertex buffers
  there, with a layout given or not.
- 48 use a filtering sampler with an integer texture, and 54 leave out the name of the entry
  point although the module has several. All are errors that C or the package accepted.
- 32 are `pow` of zero with a constant exponent of zero or less, and two are the pointer
  arguments above.

All but the limit tests pass in C now, and C skips those. C also ran the 2,400
`shader,execution` cases with the same setup: 1,405 pass, 979 are skipped and 16 fail.

## Where C is slower

- A large new shader takes 13 to 18 percent longer to compile and first run on all
  three platforms: 40.4 against 35.0 ms on the M3, 8.4 against 7.4 ms on Linux, 80.6
  against 68.4 ms on Windows.
- Uploads of 64 KiB or less take up to 19 percent longer on Linux and 13 percent on
  the M3. That is 0.6 µs at most.
- Peak memory on Windows is 7 percent higher.

## Rounds that failed or do not count

| Round | Result |
|---|---|
| Linux 1 | Failed: uploads 1.238 and two single cases. One of those was a faulty test shader. |
| Linux 2 | Failed: uploads 1.333 and one single case |
| Linux 3 | Failed: uploads 1.181 |
| Linux 4 | Passed, but does not count |
| macOS 3 | Failed: uploads 1.160 |
| macOS 4, Linux 5 | Passed, then replaced |
| Windows 1 | Failed: peak memory 1.132 |

Zig ignored the setting that turns its disk cache off, so Linux 1 to 4 and macOS 3
compared C against a warm Zig cache. Later rounds turn both caches off through each
runtime's own call and stop if that fails. macOS 4 and Linux 5 ran before a package
fix changed what the upload cases measure, so they were repeated.

The failures led to these changes, all in the measured source: C no longer wakes an
idle progress thread, writes to an idle queue under one lock, and the Node addon
spins by time before it sleeps. `onSubmittedWorkDone` now waits for queue writes,
which it had ignored for both runtimes.

## Limits of this result

- It measures compute, uploads and readback in Node. It does not time rendering, Bun
  or a browser.
- Another feature could still work on Zig and fail on C. The conformance suite does not
  contain the mipmap case above. On Windows, shader execution was compared on a sample; on
  the M3, Zig ran only cases that had failed in C.
- The Mac was shared: its one-minute load was 4 to 15 during the round. The Linux
  machine was idle. No load was recorded on Windows.
- Windows used explicit bind group layouts, because Zig's D3D12 backend rejects
  automatic ones.
- Zig on Windows does not report which adapter it uses. It opens the system default,
  and the test machine has one GPU, so both runtimes used the same hardware.
- On Windows the C library carries no source tree in its results. Its 2,182 source
  files were compared with the measured tree and none differed.

## Repeat it

C, the addon and the package come from Fawn tree
`c2b086da6a11deb2026daf841d7e4cc78e34c397`. Zig comes from `ec304d749f`, built with
Zig 0.15.2: `zig build dropin -Doptimize=ReleaseFast`, plus
`-Dtarget=x86_64-windows` for Windows. Library digests are in each results file.

The repository's commits were renumbered on 2026-12-23, with no file changed.
CRITERIA.md keeps the old numbers: `9ccf435e90` is now `ec304d749f`, and `5a4b4337d6`
is now `edb95f4729`.

Build `nocache.c` as a Node addon, set `NOCACHE` to its path and `DOE_WEBGPU_LIB` to
one library, and on Windows set `EXPLICIT_LAYOUT=1`. Then run
`node bench.mjs <file URL of doe-gpu/src/index.js>` in an empty folder. To check the
published numbers, run `node judge.mjs results-linux.json`.
