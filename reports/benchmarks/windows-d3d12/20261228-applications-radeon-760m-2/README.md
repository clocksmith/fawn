# Seven unchanged applications on Direct3D 12, Radeon 760M, second report

By the rule fixed before the run, each of the two Doe runtimes beats Dawn's Node package in
four of seven applications on this Windows laptop:

- the fluid simulation: C is 1.57 times as fast, JavaScript 1.82 times;
- MNIST training: C 1.23, JavaScript 1.17;
- MobileNet: C 1.26, JavaScript 1.50;
- text generation: C 1.35, JavaScript 1.39.

`spiking-network` is 9 to 11% faster, less than the rule asks for. Sentence embedding is 13
to 15% faster, also not enough, and needs slightly more memory than the rule allows. `umap`
gets no verdict, because Dawn differed too much from itself. Every output is identical to
Dawn's.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 5 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 14.50 | 9.24 | 1.57 (1.539 to 1.604) | 0.44 (0.43 to 0.45) | 0.70 (0.70 to 0.70) | identical | win |
| fluid | JavaScript | 14.50 | 7.98 | 1.82 (1.799 to 1.835) | 0.38 (0.37 to 0.38) | 0.77 (0.77 to 0.77) | identical | win |
| mnist | C | 19.46 | 15.86 | 1.23 (1.215 to 1.238) | 0.75 (0.74 to 0.76) | 0.90 (0.90 to 0.90) | identical | win |
| mnist | JavaScript | 19.46 | 16.66 | 1.17 (1.153 to 1.183) | 0.79 (0.78 to 0.81) | 0.97 (0.97 to 0.97) | identical | win |
| spiking-network | C | 54.97 | 50.25 | 1.09 (1.086 to 1.102) | 0.72 (0.71 to 0.73) | 0.88 (0.88 to 0.89) | identical | faster, bar not met: speedup |
| spiking-network | JavaScript | 54.97 | 49.31 | 1.11 (1.108 to 1.121) | 0.71 (0.70 to 0.72) | 0.88 (0.88 to 0.88) | identical | faster, bar not met: speedup |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 10.83 | 8.62 | 1.26 (1.235 to 1.278) | 0.78 (0.75 to 0.80) | 0.85 (0.85 to 0.85) | identical | win |
| mobilenet | JavaScript | 10.83 | 7.23 | 1.50 (1.474 to 1.523) | 0.66 (0.64 to 0.68) | 0.87 (0.87 to 0.88) | identical | win |
| sentence-embedding | C | 92.87 | 81.93 | 1.13 (1.125 to 1.142) | 0.70 (0.68 to 0.71) | 1.05 (1.04 to 1.06) | identical | faster, bar not met: speedup, memory |
| sentence-embedding | JavaScript | 92.87 | 80.65 | 1.15 (1.143 to 1.160) | 0.69 (0.67 to 0.70) | 1.04 (1.03 to 1.06) | identical | faster, bar not met: speedup, memory |
| umap | C | 660.50 | 349.89 | 1.72 (1.286 to 2.292) | 0.58 (0.44 to 0.78) | 0.55 (0.54 to 0.55) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 660.50 | 359.10 | 1.67 (1.257 to 2.226) | 0.60 (0.45 to 0.80) | 0.55 (0.54 to 0.56) | identical | withheld: Dawn differs from itself |
| text-generation | C | 5361.13 | 3977.06 | 1.35 (1.328 to 1.367) | 0.70 (0.68 to 0.73) | 0.65 (0.64 to 0.65) | identical | win |
| text-generation | JavaScript | 5361.13 | 3865.86 | 1.39 (1.365 to 1.408) | 0.69 (0.67 to 0.71) | 0.66 (0.66 to 0.67) | identical | win |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 1.001 (0.992 to 1.009) |
| mnist | 0.999 (0.991 to 1.007) |
| spiking-network | 1.000 (0.994 to 1.006) |
| mobilenet | 0.994 (0.984 to 1.004) |
| sentence-embedding | 1.000 (0.991 to 1.008) |
| umap | 1.342 (0.921 to 1.956) |
| text-generation | 1.003 (0.984 to 1.022) |

## How firm the verdicts are

Each verdict was recalculated without two neighbouring blocks, for every such pair. This
check was made after the run and changes no verdict.

- MNIST with the JavaScript runtime: in 3 of 15 cases it misses the speed bar. Its lower
  bound in the whole run is 1.153, and the rule asks for 1.15.
- The other verdicts are the same in every case.

## Where Doe is behind

- Sentence embedding needs more memory than Dawn: 1.05 times with C and 1.04 with
  JavaScript, with upper bounds of 1.06. The rule allows 1.05 at the upper bound.
- The JavaScript runtime takes 1.08 times as long as Dawn to the first result of
  `spiking-network`.

## Dawn in `umap`

Dawn's 24 processes took from 337 to 1166 ms for the same work. C took 337 to 360 ms and
JavaScript 347 to 369 ms. Dawn's fastest processes are as fast as C's fastest and slightly
faster than JavaScript's. What makes the others slow is not known, so this is no win for
Doe.

## Compared with the earlier report

[The earlier report](../20261228-applications-radeon-760m/README.md) of the same day used
version 4 of the contract and Doe at `9c598d8a23`.

| Application | Runtime | `9c598d8a23`, version 4 | This run, `39e15083fe`, version 5 |
| --- | --- | --- | --- |
| fluid | C | 1.57, win | 1.57, win |
| fluid | JavaScript | 1.77, win | 1.82, win |
| mnist | C | 1.23, win | 1.23, win |
| mnist | JavaScript | 1.18, faster, bar not met: speedup | 1.17, win |
| spiking-network | C | 1.10, faster, bar not met: speedup | 1.09, faster, bar not met: speedup |
| spiking-network | JavaScript | 1.12, faster, bar not met: speedup | 1.11, faster, bar not met: speedup |
| mobilenet | C | 1.26, withheld | 1.26, win |
| mobilenet | JavaScript | 1.43, withheld | 1.50, win |
| sentence-embedding | C | 1.09, faster, bar not met: speedup, memory | 1.13, faster, bar not met: speedup, memory |
| sentence-embedding | JavaScript | 1.10, faster, bar not met: speedup, memory | 1.15, faster, bar not met: speedup, memory |
| umap | C | 1.45, withheld | 1.72, withheld |
| umap | JavaScript | 1.42, withheld | 1.67, withheld |

Text generation is left out of this table. Version 5 runs a newer Doppler release, 0.3.0
in place of 0.2.16, so its times cannot be compared with those of version 4.

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 0.71 (0.69 to 0.72) | 1.01 (0.98 to 1.04) |
| mnist | 0.74 (0.69 to 0.79) | 0.98 (0.93 to 1.03) |
| spiking-network | 1.02 (0.98 to 1.07) | 1.08 (1.04 to 1.12) |
| mobilenet | 0.52 (0.51 to 0.54) | 0.62 (0.60 to 0.65) |
| sentence-embedding | 0.93 (0.85 to 1.01) | 1.00 (0.96 to 1.04) |
| umap | 1.00 (0.99 to 1.02) | 1.01 (0.99 to 1.03) |
| text-generation | 0.83 (0.82 to 0.85) | 0.80 (0.78 to 0.81) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 12.57 | 23.68 | 17.09 | 437.67 | 518 |
| fluid | C | 9.07 | 10.40 | 5.63 | 308.95 | 362 |
| fluid | JavaScript | 7.85 | 8.98 | 4.40 | 444.11 | 399 |
| mnist | Dawn | 18.32 | 23.90 | 24.96 | 1858.60 | 1110 |
| mnist | C | 15.54 | 17.89 | 19.21 | 1378.65 | 1000 |
| mnist | JavaScript | 16.52 | 18.94 | 14.61 | 1815.88 | 1078 |
| spiking-network | Dawn | 50.86 | 80.97 | 59.05 | 881.43 | 986 |
| spiking-network | C | 49.87 | 58.31 | 3.17 | 905.82 | 871 |
| spiking-network | JavaScript | 48.97 | 57.43 | 2.10 | 955.54 | 870 |
| mobilenet | Dawn | 10.21 | 14.27 | 12.29 | 666.93 | 402 |
| mobilenet | C | 8.28 | 11.07 | 10.64 | 349.67 | 342 |
| mobilenet | JavaScript | 6.91 | 9.42 | 9.63 | 415.75 | 351 |
| sentence-embedding | Dawn | 86.09 | 120.82 | 108.50 | 1879.65 | 1065 |
| sentence-embedding | C | 81.61 | 84.00 | 36.65 | 1746.51 | 1117 |
| sentence-embedding | JavaScript | 80.36 | 82.93 | 28.41 | 1868.47 | 1113 |
| umap | Dawn | 660.50 | 660.50 | 4923.08 | 4880.45 | 687 |
| umap | C | 349.89 | 349.89 | 4161.42 | 4897.46 | 375 |
| umap | JavaScript | 359.10 | 359.10 | 4166.58 | 4929.66 | 377 |
| text-generation | Dawn | 5338.11 | 5707.14 | 6131.94 | 9336.94 | 2331 |
| text-generation | C | 3991.90 | 4013.57 | 3202.72 | 7774.08 | 1508 |
| text-generation | JavaScript | 3858.41 | 3925.32 | 3204.33 | 7446.87 | 1541 |

## The run

- AMD Ryzen 5 7640HS with its Radeon 760M GPU, driver 32.0.23033.1002, 14.8 GB of memory,
  Windows 11 Pro 10.0.26300, Node 26.15.1, power plan "Balanced", 2026-12-28 15:57 to
  17:18 UTC.
- Doe at `39e15083fed1fdd45d7605364898a3ede5d1cfdf`, with no changed file.
  `processes.jsonl.gz` names each library with its SHA-256.
- 405 processes, none failed. No block was dropped or repeated, and Windows wrote no new
  GPU hang report.
- This was the only complete run of this version on this computer, and that was announced
  before it started.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
