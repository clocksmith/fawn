# Seven unchanged applications on Vulkan, Radeon 8060S

By the rule fixed before the run, the C runtime beats Dawn's Node package in four of seven
applications on this Linux computer: a fluid simulation (1.62 times as fast), MNIST training
(1.50), MobileNet (1.48) and text generation (1.31). It is 5% slower in `umap`.

The JavaScript runtime wins none. It is fast enough in the fluid simulation (1.79),
MNIST (1.40) and MobileNet (1.79), but needs more memory there than the rule allows. In
`umap` it is 5% slower. `spiking-network` gets no verdict, because Dawn differed too much
from itself. Every output is identical to Dawn's.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 4 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 3.32 | 2.05 | 1.62 (1.580 to 1.666) | 0.48 (0.46 to 0.50) | 0.87 (0.87 to 0.87) | identical | win |
| fluid | JavaScript | 3.32 | 1.86 | 1.79 (1.738 to 1.838) | 0.47 (0.45 to 0.49) | 1.45 (1.45 to 1.46) | identical | faster, bar not met: memory |
| mnist | C | 7.20 | 4.82 | 1.50 (1.432 to 1.568) | 0.62 (0.55 to 0.70) | 1.01 (1.00 to 1.02) | identical | win |
| mnist | JavaScript | 7.20 | 5.14 | 1.40 (1.378 to 1.421) | 0.66 (0.65 to 0.68) | 1.05 (1.02 to 1.08) | identical | faster, bar not met: memory |
| spiking-network | C | 45.61 | 30.57 | 1.48 (1.270 to 1.720) | 0.59 (0.51 to 0.68) | 0.93 (0.93 to 0.93) | identical | withheld: Dawn differs from itself |
| spiking-network | JavaScript | 45.61 | 35.24 | 1.29 (1.173 to 1.417) | 0.71 (0.64 to 0.78) | 0.92 (0.91 to 0.92) | identical | withheld: Dawn differs from itself |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 4.51 | 3.04 | 1.48 (1.431 to 1.539) | 0.70 (0.63 to 0.78) | 1.00 (0.97 to 1.03) | identical | win |
| mobilenet | JavaScript | 4.51 | 2.52 | 1.79 (1.729 to 1.850) | 0.62 (0.56 to 0.68) | 1.12 (1.09 to 1.15) | identical | faster, bar not met: memory |
| sentence-embedding | C | 10.67 | 9.83 | 1.09 (1.077 to 1.095) | 0.68 (0.66 to 0.70) | 1.00 (0.98 to 1.01) | identical | faster, bar not met: speedup |
| sentence-embedding | JavaScript | 10.67 | 10.23 | 1.04 (1.031 to 1.055) | 0.73 (0.69 to 0.77) | 1.03 (1.01 to 1.05) | identical | faster, bar not met: speedup |
| umap | C | 76.18 | 79.91 | 0.95 (0.944 to 0.963) | 1.05 (1.04 to 1.06) | 0.77 (0.75 to 0.79) | identical | slower |
| umap | JavaScript | 76.18 | 79.83 | 0.95 (0.934 to 0.976) | 1.05 (1.02 to 1.07) | 0.91 (0.88 to 0.93) | identical | slower |
| text-generation | C | 2725.23 | 2086.71 | 1.31 (1.282 to 1.330) | 0.75 (0.71 to 0.79) | 0.68 (0.67 to 0.70) | identical | win |
| text-generation | JavaScript | 2725.23 | 2313.53 | 1.18 (1.131 to 1.228) | 0.83 (0.76 to 0.89) | 0.77 (0.74 to 0.79) | identical | faster, bar not met: speedup |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 1.007 (0.995 to 1.018) |
| mnist | 1.010 (0.988 to 1.032) |
| spiking-network | 1.024 (0.866 to 1.210) |
| mobilenet | 1.010 (0.982 to 1.039) |
| sentence-embedding | 1.004 (0.995 to 1.013) |
| umap | 0.998 (0.993 to 1.004) |
| text-generation | 1.009 (0.989 to 1.030) |

The MobileNet win is narrow in one respect: without blocks 0 and 1, or 7 and 8, Dawn would
have differed too much from itself. Leaving out any other two neighbouring blocks changes
no verdict of the C runtime.

## Where Doe is behind

- `umap`, with both runtimes and in all three runs. The cause is not known.
- The JavaScript runtime's memory: 1.45 times Dawn's in the fluid simulation, 1.12 in
  MobileNet and 1.05 in MNIST, where the interval reaches 1.08. `3d10ef5865` changes how
  the runtime allocates GPU memory. In a separate check after this run the fluid simulation
  then needed 1.01 times Dawn's memory. That check is not a complete run and gives no
  verdict.
- The JavaScript runtime takes 1.18 times as long as Dawn to the first result of the fluid
  simulation.

## The runs before it

There were two complete runs on the same day with earlier versions. Each repeat ran a
newer version, and all three are reported.

- After the first, `0d83f10be3` made the C runtime send its work to AMD GPUs in groups of
  at most 16.
- After the second, `b073914d45` made it wait between two steps only where they use the
  same data, and
  `66c0b39c7f` repaired the harness, which had failed one Dawn process in text
  generation.

| Application | Runtime | First, `9c598d8a23` | Second, `0d83f10be3` | This run, `66c0b39c7f` |
| --- | --- | --- | --- | --- |
| fluid | C | 1.38, win | 1.63, win | 1.62, win |
| fluid | JavaScript | 1.76, faster, bar not met: memory | 1.72, faster, bar not met: memory | 1.79, faster, bar not met: memory |
| mnist | C | 1.41, win | 1.47, win | 1.50, win |
| mnist | JavaScript | 1.43, faster, bar not met: memory | 1.38, faster, bar not met: memory | 1.40, faster, bar not met: memory |
| spiking-network | C | 0.86, withheld | 0.92, withheld | 1.48, withheld |
| spiking-network | JavaScript | 1.40, withheld | 1.45, withheld | 1.29, withheld |
| mobilenet | C | 1.27, win | 1.48, win | 1.48, win |
| mobilenet | JavaScript | 1.79, faster, bar not met: memory | 1.73, faster, bar not met: memory | 1.79, faster, bar not met: memory |
| sentence-embedding | C | 0.82, slower | 1.04, faster, bar not met: speedup | 1.09, faster, bar not met: speedup |
| sentence-embedding | JavaScript | 1.05, faster, bar not met: speedup | 1.05, faster, bar not met: speedup | 1.04, faster, bar not met: speedup |
| umap | C | 0.92, slower | 0.95, slower | 0.95, slower |
| umap | JavaScript | 0.92, slower | 0.94, slower | 0.95, slower |
| text-generation | C | 1.30, win | no verdict | 1.31, win |
| text-generation | JavaScript | 1.22, win | no verdict | 1.18, faster, bar not met: speedup |

[first-summary.json](first-summary.json) and [second-summary.json](second-summary.json)
have the other two.

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 1.03 (0.97 to 1.08) | 1.18 (1.14 to 1.23) |
| mnist | 1.02 (0.99 to 1.04) | 1.00 (0.97 to 1.02) |
| spiking-network | 0.91 (0.83 to 0.99) | 0.96 (0.89 to 1.03) |
| mobilenet | 0.85 (0.81 to 0.89) | 0.86 (0.82 to 0.91) |
| sentence-embedding | 1.00 (0.98 to 1.02) | 1.02 (1.00 to 1.05) |
| umap | 1.01 (1.00 to 1.02) | 1.01 (1.00 to 1.02) |
| text-generation | 0.85 (0.84 to 0.87) | 0.89 (0.88 to 0.91) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 3.00 | 5.67 | 3.98 | 106.06 | 406 |
| fluid | C | 1.95 | 2.72 | 2.58 | 108.86 | 352 |
| fluid | JavaScript | 1.73 | 2.67 | 2.39 | 125.35 | 589 |
| mnist | Dawn | 6.42 | 10.42 | 10.35 | 615.66 | 849 |
| mnist | C | 4.56 | 6.64 | 8.70 | 625.69 | 858 |
| mnist | JavaScript | 5.01 | 6.89 | 8.18 | 613.29 | 890 |
| spiking-network | Dawn | 46.55 | 58.77 | 50.47 | 666.77 | 618 |
| spiking-network | C | 30.76 | 34.90 | 2.05 | 604.46 | 575 |
| spiking-network | JavaScript | 35.18 | 41.90 | 1.44 | 639.41 | 566 |
| mobilenet | Dawn | 4.35 | 5.62 | 5.40 | 155.70 | 334 |
| mobilenet | C | 2.90 | 3.93 | 4.54 | 132.52 | 335 |
| mobilenet | JavaScript | 2.38 | 3.47 | 3.76 | 134.41 | 374 |
| sentence-embedding | Dawn | 9.95 | 16.50 | 22.70 | 532.44 | 1121 |
| sentence-embedding | C | 9.66 | 11.19 | 19.22 | 534.17 | 1117 |
| sentence-embedding | JavaScript | 10.01 | 12.03 | 16.70 | 545.38 | 1152 |
| umap | Dawn | 76.18 | 76.18 | 2503.10 | 2619.11 | 474 |
| umap | C | 79.91 | 79.91 | 2441.60 | 2640.95 | 365 |
| umap | JavaScript | 79.83 | 79.83 | 2447.09 | 2643.91 | 430 |
| text-generation | Dawn | 2732.70 | 2852.49 | 3128.39 | 4319.70 | 1933 |
| text-generation | C | 2079.98 | 2129.66 | 1470.98 | 3690.16 | 1323 |
| text-generation | JavaScript | 2316.65 | 2350.59 | 1574.09 | 3860.35 | 1481 |

## The run

- AMD Ryzen AI Max+ 395 with its Radeon 8060S GPU, RADV from Mesa 26.0.3, 131.9 GB of
  memory, Ubuntu 26.04, Node 26.15.1, processor governor "powersave", 2026-12-28 09:57 to
  10:34 UTC.
- Doe at `66c0b39c7f19ea2fe4cf041baccfdd6cd37d2186`, with no changed file.
  `processes.jsonl.gz` names each library with its SHA-256.
- 373 processes, none failed. No block was dropped or repeated.
- Another program kept a language model loaded on the same GPU during the run. It answered
  one short prompt every 15 minutes. Leaving out every block near those moments changes no
  verdict.

This is one computer and one version of each library. It says nothing about other GPUs,
Direct3D 12 or browsers.
