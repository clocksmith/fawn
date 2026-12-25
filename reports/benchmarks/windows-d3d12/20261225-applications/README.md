# Seven unchanged applications on Direct3D 12, second run

On a Windows computer with an AMD GPU, by the rule fixed before the run, each Doe
runtime beats Dawn's Node package in three of seven applications: a fluid simulation
(1.77 times as fast with C, 2.10 with JavaScript), MobileNet (1.24 and 1.43) and text
generation (1.37 with both). In two more, both are 5 to 6% faster, less than the rule
asks for. The last two get no verdict, because Dawn differed too much from itself.
Every output is identical to Dawn's.

These are the verdicts of [the first run](../20261224-applications/README.md). What
changed is the start: there the JavaScript runtime took up to 1.84 times as long as
Dawn to its first result, and C up to 1.40 times. Here they take 0.83 to 1.07 times and
0.84 to 1.04 times as long. [The first result](#the-first-result) has the figures.

One of the six wins needs the same caveat as before. On this computer a Node process
with a bare GPU device already counts about 1.5 GB, with every library, so the memory
ratios are closer to 1 than what the applications themselves need. Above that amount
the JavaScript runtime needs 1.17 times Dawn's memory on MobileNet, more than the 1.05
the rule allows. [Memory](#memory) has the figures.

The applications, inputs, sample counts and rule are in version 4 of the contract, which
was published before the run and differs from version 3 only in allowing Linux
(`contract.json` at the commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe
is faster. Brackets hold 95% intervals.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 13.11 | 7.40 | 1.77 (1.741 to 1.804) | 0.49 (0.48 to 0.51) | 0.97 (0.97 to 0.97) | identical | win |
| fluid | JavaScript | 13.11 | 6.23 | 2.10 (2.070 to 2.138) | 0.43 (0.43 to 0.44) | 0.99 (0.99 to 1.00) | identical | win |
| mnist | C | 24.39 | 15.66 | 1.55 (1.477 to 1.635) | 0.64 (0.58 to 0.70) | 0.96 (0.95 to 0.96) | identical | withheld: Dawn differs from itself |
| mnist | JavaScript | 24.39 | 15.20 | 1.59 (1.480 to 1.712) | 0.60 (0.52 to 0.69) | 0.99 (0.99 to 1.00) | identical | withheld: Dawn differs from itself |
| spiking-network | C | 90.05 | 85.60 | 1.05 (1.047 to 1.057) | 0.87 (0.85 to 0.88) | 0.96 (0.96 to 0.97) | identical | faster, bar not met: speedup |
| spiking-network | JavaScript | 90.05 | 84.59 | 1.06 (1.060 to 1.069) | 0.85 (0.84 to 0.86) | 0.96 (0.96 to 0.96) | identical | faster, bar not met: speedup |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 13.09 | 10.54 | 1.24 (1.219 to 1.265) | 0.86 (0.84 to 0.88) | 0.99 (0.99 to 0.99) | identical | win |
| mobilenet | JavaScript | 13.09 | 9.13 | 1.43 (1.397 to 1.470) | 0.77 (0.75 to 0.78) | 1.02 (1.02 to 1.02) | identical | win |
| sentence-embedding | C | 62.48 | 59.44 | 1.05 (1.042 to 1.060) | 0.92 (0.89 to 0.95) | 0.99 (0.98 to 0.99) | identical | faster, bar not met: speedup |
| sentence-embedding | JavaScript | 62.48 | 58.73 | 1.06 (1.055 to 1.073) | 0.90 (0.87 to 0.94) | 1.01 (1.00 to 1.02) | identical | faster, bar not met: speedup |
| umap | C | 423.99 | 280.05 | 1.52 (1.459 to 1.575) | 0.66 (0.63 to 0.69) | 0.91 (0.90 to 0.92) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 423.99 | 286.22 | 1.48 (1.452 to 1.511) | 0.68 (0.66 to 0.69) | 0.93 (0.92 to 0.93) | identical | withheld: Dawn differs from itself |
| text-generation | C | 7821.93 | 5729.09 | 1.37 (1.343 to 1.388) | 0.74 (0.72 to 0.76) | 0.69 (0.69 to 0.70) | identical | win |
| text-generation | JavaScript | 7821.93 | 5719.33 | 1.37 (1.351 to 1.384) | 0.73 (0.72 to 0.75) | 0.83 (0.82 to 0.84) | identical | win |

Dawn against Dawn has to stay inside 0.95 to 1.05. It did not for `mnist` (0.969 to
1.059) and `umap` (0.961 to 1.110). The first run withheld the same two.

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster. The first run's figures are ratios against
Dawn in that run.

| Application | C | JavaScript | C, first run | JavaScript, first run |
| --- | --- | --- | ---: | ---: |
| fluid | 0.99 (0.96 to 1.03) | 1.02 (1.01 to 1.04) | 1.27 | 1.84 |
| mnist | 0.88 (0.85 to 0.92) | 0.91 (0.87 to 0.94) | 1.40 | 1.57 |
| spiking-network | 1.04 (1.02 to 1.06) | 1.07 (1.04 to 1.09) | 1.01 | 1.51 |
| mobilenet | 1.04 (1.00 to 1.09) | 1.05 (1.01 to 1.10) | 1.02 | 1.52 |
| sentence-embedding | 1.01 (0.98 to 1.04) | 1.02 (0.99 to 1.06) | 0.98 | 1.21 |
| umap | 0.98 (0.96 to 1.00) | 0.99 (0.97 to 1.01) | 0.98 | 1.09 |
| text-generation | 0.84 (0.82 to 0.86) | 0.83 (0.81 to 0.85) | 0.87 | 0.89 |

Doe now compiles pipelines on several threads when an application asks for them
asynchronously, and the JavaScript runtime opens the GPU device once instead of twice.
C's first results used its disk cache of translated shaders, which earlier processes had
filled. The JavaScript runtime keeps no such cache.

## Memory

Windows keeps no peak of GPU memory, so the figure is the peak working set plus the GPU
memory held after the last sample. A process that only opens a device counts 1520 MB
with Dawn, 1515 with C and 1507 with JavaScript. Under another program name than
`node.exe` the same C process counts 96 MB, so most of this comes with the name. We
measured it after the run. This is what each application adds to a bare device on
average, in MB:

| Application | Dawn | C | JavaScript | C / Dawn | JavaScript / Dawn |
| --- | ---: | ---: | ---: | ---: | ---: |
| fluid | 336 | 281 | 340 | 0.84 | 1.01 |
| mnist | 1016 | 914 | 1014 | 0.90 | 1.00 |
| spiking-network | 817 | 734 | 746 | 0.90 | 0.91 |
| mobilenet | 259 | 245 | 302 | 0.95 | 1.17 |
| sentence-embedding | 983 | 958 | 1030 | 0.97 | 1.05 |
| umap | 403 | 231 | 274 | 0.57 | 0.68 |
| text-generation | 2399 | 1206 | 1741 | 0.50 | 0.73 |

## Where Doe is behind

- The first result comes 4 to 7% later than with Dawn on `spiking-network`, and 4 to 5%
  later on `mobilenet`.
- The JavaScript runtime's memory on `mobilenet`, as above.

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First sample ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 11.82 | 17.63 | 14.34 | 798.60 | 1857 |
| fluid | C | 7.22 | 8.65 | 5.55 | 795.28 | 1796 |
| fluid | JavaScript | 5.99 | 7.67 | 5.13 | 817.62 | 1847 |
| mnist | Dawn | 23.46 | 33.35 | 30.68 | 1921.67 | 2536 |
| mnist | C | 14.68 | 21.11 | 22.48 | 1703.55 | 2429 |
| mnist | JavaScript | 14.63 | 20.14 | 17.21 | 1745.72 | 2521 |
| spiking-network | Dawn | 88.00 | 112.39 | 106.95 | 1113.36 | 2341 |
| spiking-network | C | 85.44 | 97.29 | 2.91 | 1159.17 | 2250 |
| spiking-network | JavaScript | 84.39 | 95.73 | 2.43 | 1186.03 | 2253 |
| mobilenet | Dawn | 12.42 | 17.59 | 16.32 | 1080.68 | 1776 |
| mobilenet | C | 10.02 | 15.09 | 14.45 | 1127.01 | 1761 |
| mobilenet | JavaScript | 8.63 | 13.49 | 13.70 | 1138.42 | 1809 |
| sentence-embedding | Dawn | 61.98 | 66.35 | 81.93 | 3026.86 | 2504 |
| sentence-embedding | C | 59.33 | 60.86 | 47.87 | 3045.93 | 2473 |
| sentence-embedding | JavaScript | 58.62 | 59.97 | 43.49 | 3091.08 | 2537 |
| umap | Dawn | 423.99 | 423.99 | 4257.90 | 4773.23 | 1923 |
| umap | C | 280.05 | 280.05 | 3761.20 | 4682.92 | 1746 |
| umap | JavaScript | 286.22 | 286.22 | 3801.60 | 4726.41 | 1781 |
| text-generation | Dawn | 7814.15 | 7938.84 | 8544.30 | 12625.51 | 3918 |
| text-generation | C | 5698.62 | 5872.35 | 3578.67 | 10599.90 | 2721 |
| text-generation | JavaScript | 5721.38 | 5828.37 | 3520.30 | 10480.92 | 3248 |

## The run

- AMD Ryzen 7 6800H with its Radeon 680M GPU, driver 32.0.21030.2001, 30.9 GB of memory,
  Windows 11 Pro 10.0.26300, Node 22.23.4, power plan "High performance", 2026-12-25
  03:09 to 04:48 UTC.
- Doe at `33ef00b4c205fcac6a8cddaa81d144781535a74e`, against the `webgpu` package 0.6.2.
  No tracked file was changed; `summary.json` counts four untracked folders in the
  checkout, which the run did not use. It and `processes.jsonl.gz` name each library
  with its SHA-256.
- 373 processes, none failed. No block was dropped or repeated, and no application was
  measured again.
- Other programs were open on the computer during the run. Windows has no load average,
  so the `load` in `processes.jsonl.gz` is always 0.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
