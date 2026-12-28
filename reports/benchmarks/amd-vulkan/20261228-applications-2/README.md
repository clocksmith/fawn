# Seven unchanged applications on Vulkan, Radeon 8060S, second report

By the rule fixed before the run, the C runtime beats Dawn's Node package in four of seven
applications on this Linux computer: a fluid simulation (1.58 times as fast), MNIST training
(1.53), MobileNet (1.47) and text generation (1.34).

The JavaScript runtime wins three: the fluid simulation (1.79), MNIST (1.41) and text
generation (1.53). In MobileNet it is 1.88 times as fast, but its memory is just over what
the rule allows. Sentence embedding is 8 to 9% faster with both, less than the rule asks
for. `spiking-network` and `umap` get no verdict, because Dawn differed too much from
itself. Every output is identical to Dawn's.

The wins in text generation, and the JavaScript runtime's win in MNIST, are narrow. See
"How firm the verdicts are".

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 5 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 3.30 | 2.09 | 1.58 (1.531 to 1.639) | 0.48 (0.45 to 0.50) | 0.87 (0.87 to 0.87) | identical | win |
| fluid | JavaScript | 3.30 | 1.84 | 1.79 (1.757 to 1.827) | 0.46 (0.45 to 0.47) | 1.01 (1.01 to 1.01) | identical | win |
| mnist | C | 7.11 | 4.65 | 1.53 (1.496 to 1.567) | 0.60 (0.57 to 0.63) | 1.01 (1.00 to 1.02) | identical | win |
| mnist | JavaScript | 7.11 | 5.06 | 1.41 (1.383 to 1.429) | 0.64 (0.62 to 0.66) | 1.02 (1.00 to 1.05) | identical | win |
| spiking-network | C | 53.18 | 37.30 | 1.44 (1.323 to 1.558) | 0.62 (0.56 to 0.68) | 0.93 (0.93 to 0.93) | identical | withheld: Dawn differs from itself |
| spiking-network | JavaScript | 53.18 | 33.46 | 1.60 (1.477 to 1.724) | 0.58 (0.54 to 0.62) | 0.81 (0.81 to 0.82) | identical | withheld: Dawn differs from itself |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 4.47 | 3.03 | 1.47 (1.444 to 1.500) | 0.75 (0.72 to 0.78) | 1.00 (0.98 to 1.03) | identical | win |
| mobilenet | JavaScript | 4.47 | 2.38 | 1.88 (1.810 to 1.952) | 0.60 (0.56 to 0.64) | 1.04 (1.01 to 1.06) | identical | faster, bar not met: memory |
| sentence-embedding | C | 10.64 | 9.76 | 1.09 (1.077 to 1.103) | 0.66 (0.62 to 0.69) | 1.00 (0.99 to 1.01) | identical | faster, bar not met: speedup |
| sentence-embedding | JavaScript | 10.64 | 9.82 | 1.08 (1.069 to 1.099) | 0.65 (0.62 to 0.67) | 0.97 (0.95 to 0.98) | identical | faster, bar not met: speedup |
| umap | C | 75.95 | 80.32 | 0.95 (0.935 to 0.956) | 1.06 (1.05 to 1.07) | 0.76 (0.75 to 0.77) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 75.95 | 78.07 | 0.97 (0.962 to 0.984) | 1.03 (1.02 to 1.04) | 0.77 (0.75 to 0.79) | identical | withheld: Dawn differs from itself |
| text-generation | C | 1891.38 | 1410.19 | 1.34 (1.296 to 1.389) | 0.65 (0.63 to 0.68) | 0.70 (0.69 to 0.72) | identical | win |
| text-generation | JavaScript | 1891.38 | 1233.74 | 1.53 (1.506 to 1.559) | 0.57 (0.55 to 0.59) | 0.75 (0.74 to 0.77) | identical | win |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 0.997 (0.985 to 1.009) |
| mnist | 0.997 (0.981 to 1.013) |
| spiking-network | 1.072 (0.945 to 1.216) |
| mobilenet | 1.000 (0.979 to 1.022) |
| sentence-embedding | 1.002 (0.994 to 1.010) |
| umap | 0.949 (0.850 to 1.060) |
| text-generation | 0.985 (0.954 to 1.018) |

## How firm the verdicts are

Each verdict was recalculated without two neighbouring blocks, for every such pair. This
check was made after the run and changes no verdict.

- Text generation: in 8 of 11 cases both runtimes lose their verdict, because Dawn then
  differs too much from itself. Its lower bound in the whole run is 0.954.
- MNIST with the JavaScript runtime: in 9 of 15 cases it misses the memory bar. Its upper
  bound in the whole run is 1.047, and the rule allows 1.05.
- MobileNet with the JavaScript runtime: in 2 of 11 cases it would win.
- `umap`: one of Dawn's 24 processes took 139 ms, the others 75 to 77. Without that block
  both runtimes would be slower than Dawn, as in the earlier report.
- The other verdicts are the same in every case.

## Where Doe is behind

- `umap` has no verdict here, but C took 1.06 times and JavaScript 1.03 times as long as
  Dawn. Both were slower in all three runs of the earlier report. The cause is not known.
- The JavaScript runtime's memory in MobileNet: 1.04 times Dawn's, with an upper bound
  of 1.06.
- The JavaScript runtime takes 1.16 times as long as Dawn to the first result of the fluid
  simulation.

## Compared with the earlier report

[The earlier report](../20261228-applications/README.md) of the same day used version 4 of
the contract and Doe at `66c0b39c7f`. Since then `f0c1aaa782` reduced the
JavaScript runtime's temporary objects, and `3d10ef5865` changed how it allocates GPU
memory. The C runtime's changes since then concern Direct3D 12 and the HLSL compiler.

| Application | Runtime | `66c0b39c7f`, version 4 | This run, `39e15083fe`, version 5 |
| --- | --- | --- | --- |
| fluid | C | 1.62, win | 1.58, win |
| fluid | JavaScript | 1.79, faster, bar not met: memory | 1.79, win |
| mnist | C | 1.50, win | 1.53, win |
| mnist | JavaScript | 1.40, faster, bar not met: memory | 1.41, win |
| spiking-network | C | 1.48, withheld | 1.44, withheld |
| spiking-network | JavaScript | 1.29, withheld | 1.60, withheld |
| mobilenet | C | 1.48, win | 1.47, win |
| mobilenet | JavaScript | 1.79, faster, bar not met: memory | 1.88, faster, bar not met: memory |
| sentence-embedding | C | 1.09, faster, bar not met: speedup | 1.09, faster, bar not met: speedup |
| sentence-embedding | JavaScript | 1.04, faster, bar not met: speedup | 1.08, faster, bar not met: speedup |
| umap | C | 0.95, slower | 0.95, withheld |
| umap | JavaScript | 0.95, slower | 0.97, withheld |

Text generation is left out of this table. Version 5 runs a newer Doppler release, 0.3.0
in place of 0.2.16, so its times cannot be compared with those of version 4.

Peak memory of the JavaScript runtime over Dawn's:

| Application | Runtime | `66c0b39c7f`, version 4 | This run, version 5 |
| --- | --- | --- | --- |
| fluid | JavaScript | 1.453 (1.448 to 1.458) | 1.009 (1.006 to 1.013) |
| mnist | JavaScript | 1.047 (1.019 to 1.076) | 1.021 (0.995 to 1.047) |
| spiking-network | JavaScript | 0.917 (0.914 to 0.921) | 0.815 (0.813 to 0.816) |
| mobilenet | JavaScript | 1.117 (1.087 to 1.148) | 1.036 (1.014 to 1.060) |
| sentence-embedding | JavaScript | 1.028 (1.010 to 1.046) | 0.965 (0.953 to 0.978) |
| umap | JavaScript | 0.908 (0.885 to 0.932) | 0.770 (0.749 to 0.792) |

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 1.02 (0.98 to 1.07) | 1.16 (1.12 to 1.20) |
| mnist | 0.96 (0.94 to 0.98) | 0.98 (0.95 to 1.01) |
| spiking-network | 1.07 (0.93 to 1.23) | 0.94 (0.84 to 1.06) |
| mobilenet | 0.83 (0.81 to 0.86) | 0.83 (0.80 to 0.86) |
| sentence-embedding | 1.00 (0.98 to 1.03) | 1.02 (1.00 to 1.03) |
| umap | 1.00 (0.99 to 1.01) | 1.00 (1.00 to 1.01) |
| text-generation | 0.89 (0.86 to 0.91) | 0.83 (0.81 to 0.86) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 3.00 | 5.66 | 3.98 | 108.15 | 406 |
| fluid | C | 2.00 | 2.70 | 2.66 | 110.63 | 353 |
| fluid | JavaScript | 1.75 | 2.60 | 2.35 | 125.31 | 409 |
| mnist | Dawn | 6.37 | 10.15 | 10.22 | 635.79 | 847 |
| mnist | C | 4.44 | 6.06 | 8.46 | 609.87 | 859 |
| mnist | JavaScript | 4.98 | 6.54 | 7.96 | 620.43 | 866 |
| spiking-network | Dawn | 54.42 | 65.97 | 58.79 | 612.76 | 618 |
| spiking-network | C | 37.50 | 41.56 | 2.06 | 652.62 | 576 |
| spiking-network | JavaScript | 34.07 | 38.50 | 1.28 | 573.38 | 504 |
| mobilenet | Dawn | 4.34 | 5.46 | 5.35 | 159.37 | 335 |
| mobilenet | C | 2.89 | 4.09 | 4.53 | 132.37 | 337 |
| mobilenet | JavaScript | 2.23 | 3.29 | 3.63 | 132.18 | 348 |
| sentence-embedding | Dawn | 9.88 | 16.50 | 22.58 | 531.50 | 1118 |
| sentence-embedding | C | 9.62 | 10.85 | 19.40 | 533.37 | 1115 |
| sentence-embedding | JavaScript | 9.79 | 10.66 | 16.72 | 541.60 | 1079 |
| umap | Dawn | 75.95 | 75.95 | 2498.64 | 2631.38 | 485 |
| umap | C | 80.32 | 80.32 | 2433.73 | 2629.51 | 368 |
| umap | JavaScript | 78.07 | 78.07 | 2441.51 | 2634.51 | 374 |
| text-generation | Dawn | 1761.00 | 2217.87 | 2152.85 | 3310.48 | 1972 |
| text-generation | C | 1408.48 | 1451.14 | 1241.84 | 2934.99 | 1388 |
| text-generation | JavaScript | 1225.18 | 1263.89 | 1011.80 | 2755.54 | 1483 |

## The run

- AMD Ryzen AI Max+ 395 with its Radeon 8060S GPU, RADV from Mesa 26.0.3, 131.9 GB of
  memory, Ubuntu 26.04, Node 26.15.1, processor governor "powersave", 2026-12-28 15:02 to
  15:41 UTC.
- Doe at `39e15083fed1fdd45d7605364898a3ede5d1cfdf`, with no changed file.
  The C libraries were built from that commit with the release recipe (zig, glibc 2.34).
  `processes.jsonl.gz` names each library with its SHA-256.
- 405 processes, none failed. No block was dropped or repeated. This was the only complete
  run of this version on this computer. That was announced as it started, before any
  application had finished.
- Another program kept a language model loaded on the same GPU during the run. It answered
  one short prompt every 15 minutes. Leaving out every block near those moments changes one
  thing: `umap` would then be slower with both runtimes instead of withheld.

This is one computer and one version of each library. It says nothing about other GPUs,
Direct3D 12 or browsers.
