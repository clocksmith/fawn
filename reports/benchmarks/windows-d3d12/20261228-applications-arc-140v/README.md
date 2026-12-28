# Seven unchanged applications on Direct3D 12, Intel Arc 140V

On this Windows laptop most applications get no verdict, because Dawn differed too much
from itself. Two do. Both Doe runtimes win MNIST training: C is 1.43 times as fast as
Dawn's Node package and JavaScript 1.73 times. In `umap`, C is 3.5% slower than Dawn and
JavaScript is level with it.

The MNIST wins are narrow in one respect: Dawn against itself reached 1.045, and more
than 1.05 would have withheld them.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 4 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 24.38 | 13.04 | 1.87 (1.813 to 1.922) | 0.42 (0.41 to 0.44) | 0.77 (0.77 to 0.78) | identical | withheld: Dawn differs from itself |
| fluid | JavaScript | 24.38 | 8.10 | 3.01 (2.896 to 3.125) | 0.36 (0.34 to 0.38) | 0.88 (0.87 to 0.88) | identical | withheld: Dawn differs from itself |
| mnist | C | 46.75 | 32.81 | 1.43 (1.370 to 1.483) | 0.75 (0.71 to 0.79) | 0.91 (0.88 to 0.93) | identical | win |
| mnist | JavaScript | 46.75 | 27.08 | 1.73 (1.661 to 1.793) | 0.57 (0.55 to 0.59) | 0.98 (0.97 to 1.00) | identical | win |
| spiking-network | C | 19.37 | 13.25 | 1.44 (1.283 to 1.608) | 0.43 (0.29 to 0.63) | 0.96 (0.96 to 0.97) | identical | withheld: Dawn differs from itself |
| spiking-network | JavaScript | 19.37 | 14.43 | 1.32 (1.153 to 1.517) | 0.48 (0.30 to 0.76) | 0.97 (0.94 to 0.99) | identical | withheld: Dawn differs from itself |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 28.54 | 21.12 | 1.35 (1.268 to 1.434) | 0.78 (0.76 to 0.81) | 0.82 (0.79 to 0.86) | differs by 4.0e-7 | withheld: Dawn differs from itself |
| mobilenet | JavaScript | 28.54 | 14.83 | 1.92 (1.800 to 2.050) | 0.70 (0.66 to 0.75) | 0.89 (0.86 to 0.92) | differs by 4.0e-7 | withheld: Dawn differs from itself |
| sentence-embedding | C | 52.29 | 71.56 | 0.73 (0.672 to 0.787) | 0.93 (0.87 to 0.98) | 0.97 (0.96 to 0.98) | identical | withheld: Dawn differs from itself |
| sentence-embedding | JavaScript | 52.29 | 50.05 | 1.04 (0.974 to 1.110) | 0.65 (0.62 to 0.67) | 1.04 (1.02 to 1.06) | identical | withheld: Dawn differs from itself |
| umap | C | 776.46 | 804.32 | 0.97 (0.946 to 0.985) | 1.04 (1.01 to 1.06) | 0.70 (0.68 to 0.72) | identical | slower |
| umap | JavaScript | 776.46 | 793.43 | 0.98 (0.955 to 1.004) | 1.02 (1.00 to 1.05) | 0.71 (0.69 to 0.72) | identical | level |
| text-generation | both | | | | | | | no verdict: 2 failed processes |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 1.013 (0.966 to 1.061) |
| mnist | 1.004 (0.965 to 1.045) |
| spiking-network | 0.959 (0.789 to 1.165) |
| mobilenet | 1.011 (0.925 to 1.106) |
| sentence-embedding | 0.999 (0.942 to 1.060) |
| umap | 1.001 (0.974 to 1.028) |

MobileNet's output differs from Dawn's by 4.0e-7, relative. The contract allows 1e-4.
All other outputs are identical.

## Where Doe is behind

- `umap` with the C runtime, as above.
- Sentence embedding with the C runtime. It has no verdict, but C took 70 to 74 ms in every
  process, JavaScript 48 to 51, and Dawn 47 to 60. A later diagnosis found that C reads and
  writes each vector in storage as four separate numbers, which costs time on this GPU.
- The JavaScript runtime takes 1.15 times as long as Dawn to the first result of
  `spiking-network`.

## The run before it

A first run at `9c598d8a23` was disturbed by other work on the computer and stopped by hand
during text generation. Every application that it finished was withheld. One repeat was
announced before it started, on the newer version, and this report is that repeat.
[earlier-summary.json](earlier-summary.json) has the first one.

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 0.71 (0.65 to 0.78) | 0.84 (0.77 to 0.91) |
| mnist | 0.82 (0.78 to 0.86) | 0.98 (0.94 to 1.01) |
| spiking-network | 1.08 (0.97 to 1.19) | 1.15 (1.01 to 1.30) |
| mobilenet | 0.57 (0.51 to 0.64) | 0.61 (0.52 to 0.70) |
| sentence-embedding | 0.63 (0.59 to 0.67) | 0.74 (0.69 to 0.79) |
| umap | 1.00 (0.99 to 1.02) | 1.01 (0.99 to 1.03) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 20.09 | 40.76 | 23.51 | 2012.39 | 608 |
| fluid | C | 12.56 | 17.30 | 12.28 | 1439.58 | 469 |
| fluid | JavaScript | 6.65 | 14.73 | 8.13 | 1702.77 | 534 |
| mnist | Dawn | 44.40 | 62.48 | 52.55 | 4054.29 | 1552 |
| mnist | C | 31.32 | 46.90 | 35.54 | 3311.87 | 1411 |
| mnist | JavaScript | 26.44 | 35.53 | 28.47 | 3953.11 | 1524 |
| spiking-network | Dawn | 13.28 | 56.74 | 18.72 | 2338.50 | 1075 |
| spiking-network | C | 13.00 | 19.27 | 5.39 | 2485.89 | 1033 |
| spiking-network | JavaScript | 14.44 | 22.02 | 4.52 | 2651.84 | 1039 |
| mobilenet | Dawn | 26.80 | 38.33 | 28.46 | 2731.09 | 487 |
| mobilenet | C | 20.68 | 30.05 | 22.38 | 1540.39 | 399 |
| mobilenet | JavaScript | 12.91 | 27.00 | 16.49 | 1649.50 | 432 |
| sentence-embedding | Dawn | 44.34 | 92.48 | 56.93 | 5183.10 | 1195 |
| sentence-embedding | C | 71.28 | 85.72 | 57.34 | 3262.25 | 1159 |
| sentence-embedding | JavaScript | 48.97 | 59.83 | 41.64 | 3821.03 | 1238 |
| umap | Dawn | 776.46 | 776.46 | 9309.20 | 10635.91 | 522 |
| umap | C | 804.32 | 804.32 | 8327.80 | 10669.76 | 365 |
| umap | JavaScript | 793.43 | 793.43 | 8220.50 | 10735.05 | 369 |

## The run

- Intel Core Ultra 7 256V with its Arc 140V GPU, driver 32.0.101.8331, 16.8 GB of memory,
  Windows 11 Pro 10.0.26300, Node 26.15.1, power plan "Balanced", 2026-12-28 09:08 to
  11:17 UTC.
- Doe at `0d83f10be3dbec7f6a650408205c16212bfa2de6`, with no changed file.
  `processes.jsonl.gz` names each library with its SHA-256.
- 373 processes. Two failed, both with Dawn in text generation: the harness left a model
  file open and Node 26 stopped the process. `66c0b39c7f` repairs the harness. The two
  rows stay, with the path of the model file shortened, and text generation has no verdict.
- No block was dropped or repeated, and Windows wrote no new GPU hang report.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
