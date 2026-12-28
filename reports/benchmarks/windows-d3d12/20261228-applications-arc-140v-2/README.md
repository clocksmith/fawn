# Seven unchanged applications on Direct3D 12, Intel Arc 140V, second report

This run gives no win for Doe. Six of seven applications get no verdict on this Windows
laptop, because Dawn differed too much from itself. In the seventh, `umap`, both Doe
runtimes are level with Dawn's Node package.

In the earlier report MNIST training was a win for both. The ratios are about the same
here, but Dawn against itself reached 1.087, and the rule allows 1.05.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 5 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 25.33 | 13.52 | 1.87 (1.802 to 1.947) | 0.43 (0.42 to 0.44) | 0.77 (0.76 to 0.77) | identical | withheld: Dawn differs from itself |
| fluid | JavaScript | 25.33 | 8.93 | 2.85 (2.685 to 3.018) | 0.35 (0.33 to 0.37) | 0.86 (0.85 to 0.86) | identical | withheld: Dawn differs from itself |
| mnist | C | 52.15 | 36.47 | 1.43 (1.360 to 1.506) | 0.86 (0.82 to 0.90) | 0.91 (0.89 to 0.93) | identical | withheld: Dawn differs from itself |
| mnist | JavaScript | 52.15 | 29.17 | 1.79 (1.683 to 1.900) | 0.57 (0.54 to 0.59) | 0.98 (0.97 to 1.00) | identical | withheld: Dawn differs from itself |
| spiking-network | C | 20.29 | 13.94 | 1.43 (1.216 to 1.691) | 0.40 (0.27 to 0.61) | 0.93 (0.91 to 0.96) | identical | withheld: Dawn differs from itself |
| spiking-network | JavaScript | 20.29 | 14.03 | 1.41 (1.216 to 1.625) | 0.43 (0.28 to 0.65) | 0.96 (0.93 to 0.99) | identical | withheld: Dawn differs from itself |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 26.67 | 21.04 | 1.27 (1.210 to 1.323) | 0.84 (0.80 to 0.87) | 0.84 (0.82 to 0.86) | differs by 4.0e-7 | withheld: Dawn differs from itself |
| mobilenet | JavaScript | 26.67 | 14.63 | 1.82 (1.749 to 1.894) | 0.70 (0.68 to 0.72) | 0.87 (0.85 to 0.89) | differs by 4.0e-7 | withheld: Dawn differs from itself |
| sentence-embedding | C | 67.18 | 60.79 | 1.10 (1.013 to 1.187) | 0.62 (0.44 to 0.86) | 1.00 (0.99 to 1.02) | identical | withheld: Dawn differs from itself |
| sentence-embedding | JavaScript | 67.18 | 57.47 | 1.16 (1.072 to 1.255) | 0.59 (0.42 to 0.82) | 1.07 (1.05 to 1.09) | identical | withheld: Dawn differs from itself |
| umap | C | 798.82 | 799.11 | 1.00 (0.981 to 1.019) | 1.00 (0.98 to 1.02) | 0.71 (0.70 to 0.71) | identical | level |
| umap | JavaScript | 798.82 | 785.74 | 1.02 (0.993 to 1.042) | 0.98 (0.96 to 1.01) | 0.71 (0.70 to 0.72) | identical | level |
| text-generation | C | 13647.21 | 7283.22 | 1.87 (1.781 to 1.967) | 0.53 (0.49 to 0.56) | 0.67 (0.67 to 0.68) | identical | withheld: Dawn differs from itself |
| text-generation | JavaScript | 13647.21 | 8059.14 | 1.69 (1.602 to 1.791) | 0.59 (0.55 to 0.63) | 0.71 (0.70 to 0.72) | identical | withheld: Dawn differs from itself |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 1.013 (0.977 to 1.051) |
| mnist | 1.019 (0.956 to 1.087) |
| spiking-network | 1.074 (0.878 to 1.314) |
| mobilenet | 0.955 (0.903 to 1.010) |
| sentence-embedding | 1.082 (1.002 to 1.167) |
| umap | 1.024 (1.007 to 1.042) |
| text-generation | 0.995 (0.941 to 1.052) |

MobileNet's output differs from Dawn's by 4.0e-7, relative. The contract allows 1e-4.
All other outputs are identical.

## How firm the verdicts are

Each verdict was recalculated without two neighbouring blocks, for every such pair. This
check was made after the run and changes no verdict.

- The fluid simulation: Dawn against itself reached 1.051. In 3 of 15 cases it is inside the
  limit, and both runtimes would then win. It stays withheld.
- `umap` with the JavaScript runtime: in 2 of 11 cases the verdict would be "faster, bar
  not met" instead of "level".
- The other verdicts are the same in every case.

## Sentence embedding with the C runtime

The earlier report found C slow here: 70 to 74 ms in every process, where Dawn took 47 to
60. C read and wrote each vector in storage as four separate numbers. `599187e1ab` changes
that. In this run C took 56 to 64 ms, JavaScript 55 to 62, and Dawn 54 to 88. JavaScript and
Dawn were slower than in the earlier run, so the times of the two runs cannot be compared
directly. There is no verdict, but C is no longer behind Dawn in this run.

## Where Doe is behind

- The JavaScript runtime needs 1.07 times Dawn's memory in sentence embedding, more than
  the rule allows.

## Compared with the earlier report

[The earlier report](../20261228-applications-arc-140v/README.md) of the same day used
version 4 of the contract and Doe at `0d83f10be3`.

| Application | Runtime | `0d83f10be3`, version 4 | This run, `39e15083fe`, version 5 |
| --- | --- | --- | --- |
| fluid | C | 1.87, withheld | 1.87, withheld |
| fluid | JavaScript | 3.01, withheld | 2.85, withheld |
| mnist | C | 1.43, win | 1.43, withheld |
| mnist | JavaScript | 1.73, win | 1.79, withheld |
| spiking-network | C | 1.44, withheld | 1.43, withheld |
| spiking-network | JavaScript | 1.32, withheld | 1.41, withheld |
| mobilenet | C | 1.35, withheld | 1.27, withheld |
| mobilenet | JavaScript | 1.92, withheld | 1.82, withheld |
| sentence-embedding | C | 0.73, withheld | 1.10, withheld |
| sentence-embedding | JavaScript | 1.04, withheld | 1.16, withheld |
| umap | C | 0.97, slower | 1.00, level |
| umap | JavaScript | 0.98, level | 1.02, level |

Text generation is left out of this table. It had no verdict in the earlier report, and
version 5 runs a newer Doppler release, 0.3.0 in place of 0.2.16.

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 0.67 (0.61 to 0.73) | 0.86 (0.76 to 0.98) |
| mnist | 0.83 (0.78 to 0.88) | 1.01 (0.97 to 1.06) |
| spiking-network | 1.00 (0.89 to 1.13) | 1.04 (0.96 to 1.12) |
| mobilenet | 0.60 (0.52 to 0.69) | 0.65 (0.59 to 0.71) |
| sentence-embedding | 0.64 (0.59 to 0.68) | 0.75 (0.72 to 0.79) |
| umap | 0.99 (0.98 to 1.00) | 0.99 (0.98 to 1.00) |
| text-generation | 0.65 (0.62 to 0.68) | 0.69 (0.66 to 0.73) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 20.64 | 41.59 | 24.33 | 2053.72 | 615 |
| fluid | C | 13.03 | 17.96 | 12.31 | 1377.28 | 472 |
| fluid | JavaScript | 7.94 | 14.49 | 7.94 | 1799.50 | 527 |
| mnist | Dawn | 49.52 | 75.14 | 52.03 | 4044.00 | 1554 |
| mnist | C | 31.36 | 64.54 | 35.75 | 3368.44 | 1413 |
| mnist | JavaScript | 26.77 | 42.48 | 27.75 | 4098.27 | 1528 |
| spiking-network | Dawn | 13.99 | 59.92 | 19.53 | 2589.23 | 1097 |
| spiking-network | C | 13.41 | 19.53 | 5.40 | 2574.51 | 1024 |
| spiking-network | JavaScript | 13.79 | 20.65 | 4.39 | 2661.59 | 1054 |
| mobilenet | Dawn | 25.47 | 36.43 | 26.67 | 2513.02 | 493 |
| mobilenet | C | 20.45 | 30.45 | 22.20 | 1493.26 | 413 |
| mobilenet | JavaScript | 12.93 | 25.45 | 15.84 | 1615.50 | 427 |
| sentence-embedding | Dawn | 50.59 | 149.60 | 69.92 | 5106.64 | 1160 |
| sentence-embedding | C | 59.95 | 75.51 | 56.06 | 3250.60 | 1166 |
| sentence-embedding | JavaScript | 56.58 | 71.92 | 42.53 | 3822.43 | 1243 |
| umap | Dawn | 798.82 | 798.82 | 9264.42 | 10770.59 | 529 |
| umap | C | 799.11 | 799.11 | 8370.00 | 10650.30 | 373 |
| umap | JavaScript | 785.74 | 785.74 | 8237.08 | 10639.54 | 376 |
| text-generation | Dawn | 13595.72 | 14573.60 | 12619.78 | 24772.85 | 3445 |
| text-generation | C | 7341.59 | 7642.87 | 5109.89 | 15999.26 | 2324 |
| text-generation | JavaScript | 8161.10 | 8542.61 | 4623.36 | 17152.79 | 2450 |

## The run

- Intel Core Ultra 7 256V with its Arc 140V GPU, driver 32.0.101.8331, 16.8 GB of memory,
  Windows 11 Pro 10.0.26300, Node 26.15.1, power plan "Balanced", 2026-12-28 15:57 to
  18:08 UTC.
- Doe at `39e15083fed1fdd45d7605364898a3ede5d1cfdf`, with no changed file.
  `processes.jsonl.gz` names each library with its SHA-256.
- 405 processes, none failed. No block was dropped or repeated, and Windows wrote no new
  GPU hang report.
- This was the only complete run of this version on this computer, and that was announced
  before it started.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
