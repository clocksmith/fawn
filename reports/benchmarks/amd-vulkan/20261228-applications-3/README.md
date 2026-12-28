# Seven unchanged applications on Vulkan, Radeon 8060S, third report

By the rule fixed before the run, the C runtime beats Dawn's Node package in four of seven
applications on this Linux computer: a fluid simulation (1.64 times as fast), MNIST training
(1.44), MobileNet (1.43) and text generation (1.36).

The JavaScript runtime wins three: the fluid simulation (2.08), MobileNet (2.05) and text
generation (1.51). In MNIST it is 1.55 times as fast, but its memory is just over what the
rule allows. Sentence embedding is 8 to 9% faster with both, less than the rule asks for.
`spiking-network` and `umap` get no verdict, because Dawn differed too much from itself.
Every output is identical to Dawn's.

The verdicts for MNIST are narrow, and other work disturbed parts of the run. See "How firm
the verdicts are" and "Other work on the computer".

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 5 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 3.31 | 2.03 | 1.64 (1.585 to 1.689) | 0.46 (0.44 to 0.48) | 0.87 (0.87 to 0.88) | identical | win |
| fluid | JavaScript | 3.31 | 1.60 | 2.08 (2.003 to 2.156) | 0.38 (0.36 to 0.40) | 0.92 (0.91 to 0.93) | identical | win |
| mnist | C | 7.34 | 5.16 | 1.44 (1.304 to 1.599) | 0.64 (0.55 to 0.75) | 1.01 (0.99 to 1.02) | identical | win |
| mnist | JavaScript | 7.34 | 4.78 | 1.55 (1.434 to 1.666) | 0.55 (0.50 to 0.60) | 1.03 (1.01 to 1.05) | identical | faster, bar not met: memory |
| spiking-network | C | 51.96 | 37.69 | 1.38 (1.274 to 1.493) | 0.64 (0.59 to 0.70) | 0.94 (0.93 to 0.94) | identical | withheld: Dawn differs from itself |
| spiking-network | JavaScript | 51.96 | 36.65 | 1.42 (1.238 to 1.618) | 0.68 (0.61 to 0.76) | 0.81 (0.81 to 0.82) | identical | withheld: Dawn differs from itself |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 4.43 | 3.10 | 1.43 (1.376 to 1.492) | 0.76 (0.71 to 0.82) | 1.02 (0.99 to 1.04) | identical | win |
| mobilenet | JavaScript | 4.43 | 2.17 | 2.05 (1.990 to 2.105) | 0.55 (0.52 to 0.59) | 1.01 (1.00 to 1.02) | identical | win |
| sentence-embedding | C | 10.62 | 9.72 | 1.09 (1.080 to 1.105) | 0.66 (0.63 to 0.68) | 1.00 (0.99 to 1.01) | identical | faster, bar not met: speedup |
| sentence-embedding | JavaScript | 10.62 | 9.83 | 1.08 (1.070 to 1.090) | 0.65 (0.63 to 0.68) | 0.97 (0.96 to 0.98) | identical | faster, bar not met: speedup |
| umap | C | 75.90 | 79.91 | 0.95 (0.944 to 0.956) | 1.05 (1.05 to 1.06) | 0.76 (0.75 to 0.77) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 75.90 | 77.72 | 0.98 (0.964 to 0.990) | 1.02 (1.01 to 1.04) | 0.78 (0.76 to 0.81) | identical | withheld: Dawn differs from itself |
| text-generation | C | 1840.97 | 1353.91 | 1.36 (1.345 to 1.375) | 0.63 (0.62 to 0.65) | 0.71 (0.70 to 0.72) | identical | win |
| text-generation | JavaScript | 1840.97 | 1219.83 | 1.51 (1.500 to 1.518) | 0.57 (0.56 to 0.57) | 0.75 (0.74 to 0.76) | identical | win |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 0.992 (0.978 to 1.006) |
| mnist | 0.995 (0.953 to 1.039) |
| spiking-network | 1.076 (0.964 to 1.200) |
| mobilenet | 0.986 (0.968 to 1.005) |
| sentence-embedding | 1.006 (0.999 to 1.013) |
| umap | 0.966 (0.893 to 1.045) |
| text-generation | 0.999 (0.991 to 1.007) |

## How firm the verdicts are

Each verdict was recalculated without two neighbouring blocks, for every such pair. This
check was made after the run and changes no verdict.

- MNIST: in 13 of 15 cases both runtimes lose their verdict, because Dawn then differs too
  much from itself.
- MobileNet with the C runtime: in 3 of 11 cases it misses the memory bar.
- `umap`: one of Dawn's 24 processes took 116 ms, the others 75 to 77. Without that block
  both runtimes would be slower than Dawn.
- The other verdicts are the same in every case.

## Other work on the computer

Test suites ran on the computer's processor during parts of the run. This became known only
after the report was first published, and this section was added then. The suites used no GPU
and ran at low priority, with up to about 31 processes at once by their default; the number
was not measured. They fell into these times (UTC):

- 20:14:08 to 20:15:01, during MNIST, blocks 4 to 9 of 0 to 15
- 20:22:25 to 20:25:51, during `spiking-network`, blocks 4 to 7 of 0 to 15
- 20:42:43 to 20:43:30, during `umap`, block 11, and text generation, block 0, of 0 to 11

Before that, until 20:13:24, a single light process ran during the fluid simulation. MobileNet
and sentence embedding were not affected.

The verdicts above stay as the rule gave them. Recalculated without the blocks named here:

- MNIST: C still wins, 1.48 (1.35 to 1.63). JavaScript would win, 1.56 (1.52 to 1.61), because
  its upper bound for memory falls from 1.052 to 1.044. Processor load is not known to change
  a process's memory, so this does not show that the bar is met.
- `umap`: both runtimes would be slower than Dawn, C with 0.949 (0.943 to 0.956) and
  JavaScript with 0.978 (0.964 to 0.992). Dawn's process of 116 ms ran during the last suite.
- `spiking-network` stays withheld, and text generation stays a win for both.

## Where Doe is behind

- `umap` has no verdict here, but C took 1.05 times and JavaScript 1.02 times as long as
  Dawn.
- The JavaScript runtime's memory in MNIST: 1.03 times Dawn's, with an upper bound of 1.052.
  The rule allows 1.05.
- The first result of the fluid simulation takes the JavaScript runtime longer than Dawn. See
  "The first result".

## Compared with the second report

[The second report](../20261228-applications-2/README.md) of the same day used the same
contract and Doe at `39e15083fe`. Since then `9c2c0ef39c` changed how the JavaScript
runtime waits for the GPU on Vulkan: a wait could block the program for 2 to 3 ms. The C
runtime has not changed, and its library is the same file.

| Application | Runtime | `39e15083fe` | This run, `34d7aeaa8a` |
| --- | --- | --- | --- |
| fluid | C | 1.58, win | 1.64, win |
| fluid | JavaScript | 1.79, win | 2.08, win |
| mnist | C | 1.53, win | 1.44, win |
| mnist | JavaScript | 1.41, win | 1.55, faster, bar not met: memory |
| spiking-network | C | 1.44, withheld | 1.38, withheld |
| spiking-network | JavaScript | 1.60, withheld | 1.42, withheld |
| mobilenet | C | 1.47, win | 1.43, win |
| mobilenet | JavaScript | 1.88, faster, bar not met: memory | 2.05, win |
| sentence-embedding | C | 1.09, faster, bar not met: speedup | 1.09, faster, bar not met: speedup |
| sentence-embedding | JavaScript | 1.08, faster, bar not met: speedup | 1.08, faster, bar not met: speedup |
| umap | C | 0.95, withheld | 0.95, withheld |
| umap | JavaScript | 0.97, withheld | 0.98, withheld |
| text-generation | C | 1.34, win | 1.36, win |
| text-generation | JavaScript | 1.53, win | 1.51, win |

These are two separate runs, so a difference between the columns also holds what differed
between them. The C runtime shows how much that can be: with the same file, its MNIST ratio
went from 1.53 to 1.44.

The change itself was measured before this run, with both versions in one run of 12 rounds on
this computer: fluid 1.12 times as fast as before (1.06 to 1.18), MNIST 1.12 (1.09 to 1.15),
MobileNet 1.11 (1.06 to 1.17), and no clear difference in the other four. That run had no
Dawn in it. In `spiking-network` the new version uses about 0.4 ms more processor time per step.

Peak memory of the JavaScript runtime over Dawn's:

| Application | `39e15083fe` | This run, `34d7aeaa8a` |
| --- | --- | --- |
| fluid | 1.009 (1.006 to 1.013) | 0.923 (0.912 to 0.934) |
| mnist | 1.021 (0.995 to 1.047) | 1.028 (1.006 to 1.052) |
| spiking-network | 0.815 (0.813 to 0.816) | 0.813 (0.810 to 0.816) |
| mobilenet | 1.036 (1.014 to 1.060) | 1.007 (0.996 to 1.019) |
| sentence-embedding | 0.965 (0.953 to 0.978) | 0.971 (0.960 to 0.983) |
| umap | 0.770 (0.749 to 0.792) | 0.784 (0.756 to 0.812) |
| text-generation | 0.752 (0.737 to 0.766) | 0.749 (0.735 to 0.763) |

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 1.01 (0.97 to 1.06) | 1.15 (1.13 to 1.18) |
| mnist | 1.03 (0.97 to 1.10) | 1.00 (0.95 to 1.05) |
| spiking-network | 1.01 (0.87 to 1.19) | 0.93 (0.81 to 1.08) |
| mobilenet | 0.86 (0.82 to 0.90) | 0.86 (0.83 to 0.89) |
| sentence-embedding | 1.01 (0.99 to 1.03) | 1.02 (0.99 to 1.05) |
| umap | 1.00 (0.99 to 1.00) | 1.00 (0.99 to 1.00) |
| text-generation | 0.88 (0.87 to 0.89) | 0.84 (0.83 to 0.85) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 3.00 | 5.78 | 3.97 | 103.50 | 406 |
| fluid | C | 1.94 | 2.66 | 2.57 | 104.98 | 354 |
| fluid | JavaScript | 1.50 | 2.21 | 2.22 | 119.32 | 374 |
| mnist | Dawn | 6.56 | 10.65 | 10.57 | 621.61 | 850 |
| mnist | C | 4.87 | 7.11 | 9.07 | 643.30 | 855 |
| mnist | JavaScript | 4.77 | 5.87 | 7.85 | 621.21 | 874 |
| spiking-network | Dawn | 52.56 | 64.15 | 57.52 | 637.32 | 617 |
| spiking-network | C | 39.09 | 41.50 | 2.17 | 646.81 | 578 |
| spiking-network | JavaScript | 36.70 | 43.56 | 1.80 | 592.99 | 501 |
| mobilenet | Dawn | 4.33 | 5.34 | 5.33 | 155.67 | 335 |
| mobilenet | C | 2.95 | 4.10 | 4.59 | 133.62 | 341 |
| mobilenet | JavaScript | 2.04 | 2.95 | 3.52 | 134.07 | 337 |
| sentence-embedding | Dawn | 9.89 | 16.55 | 22.71 | 528.87 | 1119 |
| sentence-embedding | C | 9.59 | 10.87 | 19.23 | 533.12 | 1117 |
| sentence-embedding | JavaScript | 9.78 | 10.81 | 17.23 | 538.90 | 1087 |
| umap | Dawn | 75.90 | 75.90 | 2487.34 | 2636.10 | 483 |
| umap | C | 79.91 | 79.91 | 2441.78 | 2627.21 | 366 |
| umap | JavaScript | 77.72 | 77.72 | 2437.54 | 2627.29 | 378 |
| text-generation | Dawn | 1690.38 | 2181.49 | 2101.57 | 3241.71 | 1992 |
| text-generation | C | 1353.88 | 1382.38 | 1181.63 | 2849.54 | 1419 |
| text-generation | JavaScript | 1218.05 | 1233.35 | 988.07 | 2722.53 | 1493 |

## The run

- AMD Ryzen AI Max+ 395 with its Radeon 8060S GPU, RADV from Mesa 26.0.3, 131.9 GB of
  memory, Ubuntu 26.04, Node 26.15.1, processor governor "powersave", 2026-12-28 20:12 to
  20:51 UTC.
- Doe at `34d7aeaa8a2ba9fc851f40e6d76a15683c6ecbd7`, with no changed file.
  The C libraries were built from `39e15083fe` with the release recipe (zig, glibc 2.34);
  their sources are the same in both commits. `processes.jsonl.gz` names each library with
  its SHA-256.
- 405 processes, none failed. No block was dropped or repeated. This was announced before the
  start as the only complete run of this version on this computer.
- Another program kept a language model loaded on the same GPU during the run, and a check
  can reach it every 15 minutes. Leaving out every block near those moments changes one thing:
  MNIST would then get no verdict with either runtime.
- The desktop's file indexer failed and restarted once a second during this run, as it did
  during the second report's.

This is one computer and one version of each library. It says nothing about other GPUs,
Direct3D 12 or browsers.
