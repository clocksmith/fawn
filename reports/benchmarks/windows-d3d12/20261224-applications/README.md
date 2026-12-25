# Seven unchanged applications on Direct3D 12

[A second run](../20261225-applications/README.md) with newer Doe runtimes comes to the
same verdicts, and there Doe no longer starts much more slowly than Dawn.

On a Windows computer with an AMD GPU, by the rule fixed before the run, each Doe
runtime beats Dawn's Node package in three of seven applications: a fluid simulation
(1.78 times as fast with C, 2.09 with JavaScript), MobileNet (1.23 and 1.47) and text
generation (1.38 and 1.37). In two more, both are 5 to 7% faster, less than the rule
asks for. The last two get no verdict, because Dawn differed too much from itself.
Every output is identical to Dawn's.

One of these six wins needs a caveat. On this computer a Node process with a bare GPU
device already counts about 1.5 GB, with every library, so the memory ratios are closer
to 1 than what the applications themselves need. Above that amount the JavaScript
runtime needs 1.18 times Dawn's memory on MobileNet, more than the 1.05 the rule
allows. [Memory](#memory) has the figures.

The applications, inputs, sample counts and rule are in version 3 of the contract, which
was published before the run and differs from version 2 only in allowing Windows
(`contract.json` at the commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe
is faster. Brackets hold 95% intervals.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 13.25 | 7.45 | 1.78 (1.748 to 1.810) | 0.50 (0.48 to 0.51) | 0.96 (0.96 to 0.97) | identical | win |
| fluid | JavaScript | 13.25 | 6.36 | 2.09 (2.020 to 2.157) | 0.45 (0.42 to 0.47) | 0.99 (0.99 to 1.00) | identical | win |
| mnist | C | 22.53 | 14.71 | 1.53 (1.455 to 1.604) | 0.64 (0.59 to 0.69) | 0.96 (0.95 to 0.96) | identical | withheld: Dawn differs from itself |
| mnist | JavaScript | 22.53 | 14.73 | 1.52 (1.448 to 1.606) | 0.62 (0.56 to 0.69) | 0.99 (0.98 to 1.00) | identical | withheld: Dawn differs from itself |
| spiking-network | C | 90.96 | 85.96 | 1.06 (1.052 to 1.064) | 0.85 (0.84 to 0.87) | 0.96 (0.96 to 0.96) | identical | faster, bar not met: speedup |
| spiking-network | JavaScript | 90.96 | 85.18 | 1.07 (1.061 to 1.075) | 0.84 (0.83 to 0.85) | 0.99 (0.98 to 0.99) | identical | faster, bar not met: speedup |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 13.14 | 10.65 | 1.23 (1.207 to 1.262) | 0.84 (0.80 to 0.87) | 0.99 (0.98 to 0.99) | identical | win |
| mobilenet | JavaScript | 13.14 | 8.95 | 1.47 (1.439 to 1.497) | 0.74 (0.71 to 0.77) | 1.02 (1.01 to 1.02) | identical | win |
| sentence-embedding | C | 62.12 | 59.39 | 1.05 (1.039 to 1.053) | 0.92 (0.88 to 0.96) | 1.01 (1.00 to 1.02) | identical | faster, bar not met: speedup |
| sentence-embedding | JavaScript | 62.12 | 58.70 | 1.06 (1.053 to 1.063) | 0.91 (0.88 to 0.95) | 1.01 (1.00 to 1.02) | identical | faster, bar not met: speedup |
| umap | C | 430.50 | 279.13 | 1.53 (1.405 to 1.671) | 0.65 (0.60 to 0.71) | 0.91 (0.90 to 0.92) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 430.50 | 286.11 | 1.49 (1.365 to 1.636) | 0.67 (0.61 to 0.73) | 0.92 (0.92 to 0.93) | identical | withheld: Dawn differs from itself |
| text-generation | C | 7865.54 | 5684.45 | 1.38 (1.369 to 1.399) | 0.72 (0.70 to 0.74) | 0.69 (0.69 to 0.69) | identical | win |
| text-generation | JavaScript | 7865.54 | 5748.66 | 1.37 (1.343 to 1.394) | 0.73 (0.70 to 0.77) | 0.83 (0.83 to 0.83) | identical | win |

Dawn against Dawn has to stay inside 0.95 to 1.05. It did not for `mnist` (0.934 to
1.042) and `umap` (0.898 to 1.132). For those two we can only describe the samples: the
slowest process of either Doe runtime was faster than the fastest of Dawn, 17.7 against
21.2 ms on `mnist` and 297.9 against 315.9 ms on `umap`.

## Memory

Windows keeps no peak of GPU memory, so the figure is the peak working set plus the GPU
memory held after the last sample. A process that only opens a device counts 1504 MB
with Dawn, 1501 with C and 1492 with JavaScript. Under another program name than
`node.exe` the same C process counts 112 MB, so most of this comes with the name. We
measured it after the run. This is what each application adds to a bare device on average, in MB:

| Application | Dawn | C | JavaScript | C / Dawn | JavaScript / Dawn |
| --- | ---: | ---: | ---: | ---: | ---: |
| fluid | 337 | 274 | 339 | 0.81 | 1.01 |
| mnist | 1018 | 914 | 1004 | 0.90 | 0.99 |
| spiking-network | 824 | 734 | 806 | 0.89 | 0.98 |
| mobilenet | 259 | 243 | 306 | 0.94 | 1.18 |
| sentence-embedding | 986 | 1006 | 1024 | 1.02 | 1.04 |
| umap | 405 | 231 | 273 | 0.57 | 0.67 |
| text-generation | 2402 | 1198 | 1750 | 0.50 | 0.73 |

## Where Doe is behind

- Doe starts more slowly. The first sample takes the JavaScript runtime 1.84 times as
  long as Dawn on `fluid`, 1.57 on `mnist`, 1.52 on `mobilenet`, 1.51 on
  `spiking-network`, 1.21 on `sentence-embedding` and 1.09 on `umap`. It takes C 1.40
  times as long on `mnist` and 1.27 on `fluid`.
- C's first samples used its disk cache of translated shaders, which earlier processes
  had filled. The JavaScript runtime keeps no such cache.
- The JavaScript runtime's memory on `mobilenet`, as above.

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First sample ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 11.97 | 17.93 | 14.72 | 826.84 | 1842 |
| fluid | C | 7.24 | 8.88 | 5.57 | 1057.10 | 1775 |
| fluid | JavaScript | 6.08 | 8.03 | 5.24 | 1521.56 | 1831 |
| mnist | Dawn | 21.65 | 30.20 | 28.80 | 1773.94 | 2522 |
| mnist | C | 13.82 | 19.17 | 20.67 | 2512.01 | 2415 |
| mnist | JavaScript | 14.27 | 18.79 | 16.26 | 2778.19 | 2496 |
| spiking-network | Dawn | 88.78 | 115.39 | 108.03 | 1145.42 | 2327 |
| spiking-network | C | 85.64 | 98.32 | 3.07 | 1161.23 | 2235 |
| spiking-network | JavaScript | 84.94 | 97.10 | 2.45 | 1731.75 | 2298 |
| mobilenet | Dawn | 12.50 | 18.08 | 16.46 | 1091.47 | 1767 |
| mobilenet | C | 10.14 | 15.14 | 14.91 | 1111.28 | 1744 |
| mobilenet | JavaScript | 8.39 | 13.36 | 13.34 | 1660.78 | 1798 |
| sentence-embedding | Dawn | 61.62 | 65.83 | 82.61 | 2949.77 | 2484 |
| sentence-embedding | C | 59.28 | 60.55 | 45.52 | 2889.76 | 2507 |
| sentence-embedding | JavaScript | 58.56 | 60.04 | 41.91 | 3573.05 | 2516 |
| umap | Dawn | 430.50 | 430.50 | 4662.30 | 4816.89 | 1909 |
| umap | C | 279.13 | 279.13 | 4096.80 | 4702.11 | 1732 |
| umap | JavaScript | 286.11 | 286.11 | 4014.10 | 5256.83 | 1765 |
| text-generation | Dawn | 7819.69 | 8052.32 | 8553.10 | 12541.94 | 3908 |
| text-generation | C | 5668.88 | 5797.71 | 3617.70 | 10861.99 | 2699 |
| text-generation | JavaScript | 5724.76 | 5911.25 | 3569.83 | 11163.16 | 3242 |

"First sample" runs from the start of the application to its first result, so it
includes loading its data and compiling its shaders. It is not part of the rule.

## The run

- AMD Ryzen 7 6800H with its Radeon 680M GPU, driver 32.0.21030.2001, 30.9 GB of memory,
  Windows 11 Pro 10.0.26300, Node 22.23.4, power plan "High performance", 2026-12-24
  22:06 to 23:46 UTC.
- Doe at `649d601bfe1225d514e05e3120e67f8e56f97471`, against the `webgpu` package 0.6.2.
  No tracked file was changed; `summary.json` counts four untracked folders in the
  checkout, which the run did not use. It and `processes.jsonl.gz` name each library
  with its SHA-256.
- 373 processes, none failed. No block was dropped or repeated, and no application was
  measured again.
- Other programs were open on the computer during the run. Windows has no load average,
  so the `load` in `processes.jsonl.gz` is always 0.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
