# Seven unchanged applications on Direct3D 12, Radeon 760M

By the rule fixed before the run, the C runtime beats Dawn's Node package in two of seven
applications on this Windows laptop: a fluid simulation (1.57 times as fast) and MNIST
training (1.23). The JavaScript runtime also wins two: the fluid simulation (1.77) and text
generation (1.28). MobileNet and `umap` get no verdict, because Dawn differed too much from
itself. In everything else Doe is 9 to 18% faster, less than the rule asks for, and sentence
embedding also needs more memory than the rule allows. Every output is identical to Dawn's.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe is
faster. Brackets hold 95% intervals. The applications, inputs, sample counts and rule are
in version 4 of the contract, which was published before the run (`contract.json` at the
commit below).
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 14.57 | 9.28 | 1.57 (1.542 to 1.599) | 0.45 (0.44 to 0.47) | 0.69 (0.69 to 0.70) | identical | win |
| fluid | JavaScript | 14.57 | 8.24 | 1.77 (1.737 to 1.803) | 0.40 (0.39 to 0.41) | 0.80 (0.80 to 0.81) | identical | win |
| mnist | C | 19.77 | 16.05 | 1.23 (1.207 to 1.254) | 0.74 (0.72 to 0.76) | 0.90 (0.89 to 0.92) | identical | win |
| mnist | JavaScript | 19.77 | 16.78 | 1.18 (1.143 to 1.211) | 0.77 (0.74 to 0.80) | 0.98 (0.97 to 0.99) | identical | faster, bar not met: speedup |
| spiking-network | C | 55.26 | 50.31 | 1.10 (1.092 to 1.105) | 0.71 (0.71 to 0.72) | 0.89 (0.89 to 0.89) | identical | faster, bar not met: speedup |
| spiking-network | JavaScript | 55.26 | 49.33 | 1.12 (1.113 to 1.127) | 0.70 (0.69 to 0.71) | 0.89 (0.89 to 0.89) | identical | faster, bar not met: speedup |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 11.07 | 8.78 | 1.26 (1.194 to 1.332) | 0.76 (0.69 to 0.84) | 0.85 (0.84 to 0.86) | identical | withheld: Dawn differs from itself |
| mobilenet | JavaScript | 11.07 | 7.77 | 1.43 (1.347 to 1.508) | 0.70 (0.63 to 0.77) | 0.90 (0.88 to 0.91) | identical | withheld: Dawn differs from itself |
| sentence-embedding | C | 93.06 | 85.35 | 1.09 (1.084 to 1.096) | 0.72 (0.71 to 0.73) | 1.07 (1.05 to 1.08) | identical | faster, bar not met: speedup, memory |
| sentence-embedding | JavaScript | 93.06 | 84.24 | 1.10 (1.095 to 1.115) | 0.72 (0.70 to 0.74) | 1.06 (1.03 to 1.09) | identical | faster, bar not met: speedup, memory |
| umap | C | 575.94 | 352.29 | 1.45 (1.031 to 2.054) | 0.69 (0.49 to 0.97) | 0.56 (0.54 to 0.57) | identical | withheld: Dawn differs from itself |
| umap | JavaScript | 575.94 | 360.61 | 1.42 (1.009 to 2.002) | 0.70 (0.50 to 0.99) | 0.56 (0.54 to 0.58) | identical | withheld: Dawn differs from itself |
| text-generation | C | 8421.60 | 7303.30 | 1.15 (1.127 to 1.179) | 0.86 (0.82 to 0.90) | 0.52 (0.52 to 0.53) | identical | faster, bar not met: speedup |
| text-generation | JavaScript | 8421.60 | 6568.80 | 1.28 (1.244 to 1.322) | 0.77 (0.73 to 0.81) | 0.61 (0.61 to 0.61) | identical | win |

## Dawn against itself

This has to stay inside 0.95 to 1.05, or the application gets no verdict.

| Application | Dawn / Dawn again |
| --- | --- |
| fluid | 0.999 (0.985 to 1.014) |
| mnist | 0.987 (0.964 to 1.011) |
| spiking-network | 0.987 (0.976 to 0.999) |
| mobilenet | 0.992 (0.948 to 1.038) |
| sentence-embedding | 0.996 (0.986 to 1.006) |
| umap | 1.213 (0.829 to 1.774) |
| text-generation | 1.016 (0.996 to 1.037) |

## Where Doe is behind

- Sentence embedding needs more memory than Dawn: 1.07 times with C and 1.06 with
  JavaScript. The rule allows 1.05 at the upper bound.
- The JavaScript runtime takes 1.29 times as long as Dawn to the first result of
  `spiking-network`.

## The run before it

A first complete run at `7a1a6e9cf1` found that the JavaScript runtime's outputs in
`mnist`, `mobilenet` and sentence embedding differed from Dawn's by more than the
contract allows. Its shader cache had taken one of the random numbers that the harness
seeds, so these applications computed with other data than Dawn. `9c598d8a23` repairs
that. The whole comparison was run again, and that second run is this report. [earlier-summary.json](earlier-summary.json) has the first one.

| Application | Runtime | First run, `7a1a6e9cf1` | This run, `9c598d8a23` |
| --- | --- | --- | --- |
| fluid | C | 1.56, win | 1.57, win |
| fluid | JavaScript | 1.76, win | 1.77, win |
| mnist | C | 1.23, win | 1.23, win |
| mnist | JavaScript | 1.19, wrong output | 1.18, faster, bar not met: speedup |
| spiking-network | C | 1.11, faster, bar not met: speedup | 1.10, faster, bar not met: speedup |
| spiking-network | JavaScript | 1.14, faster, bar not met: speedup | 1.12, faster, bar not met: speedup |
| mobilenet | C | 1.27, win | 1.26, withheld |
| mobilenet | JavaScript | 1.46, wrong output | 1.43, withheld |
| sentence-embedding | C | 1.09, faster, bar not met: speedup, memory | 1.09, faster, bar not met: speedup, memory |
| sentence-embedding | JavaScript | 1.11, wrong output | 1.10, faster, bar not met: speedup, memory |
| umap | C | 1.25, withheld | 1.45, withheld |
| umap | JavaScript | 1.24, withheld | 1.42, withheld |
| text-generation | C | 1.20, withheld | 1.15, faster, bar not met: speedup |
| text-generation | JavaScript | 1.35, withheld | 1.28, win |

## The first result

This is the time from the start of an application to its first result, over Dawn's. It
includes loading the application's data and compiling its shaders, and it is not part of
the rule. Below 1 means that Doe is faster.

| Application | C | JavaScript |
| --- | --- | --- |
| fluid | 0.70 (0.67 to 0.72) | 0.98 (0.93 to 1.04) |
| mnist | 0.80 (0.74 to 0.85) | 0.92 (0.86 to 0.98) |
| spiking-network | 0.97 (0.89 to 1.06) | 1.29 (1.15 to 1.45) |
| mobilenet | 0.52 (0.51 to 0.53) | 0.65 (0.63 to 0.67) |
| sentence-embedding | 0.99 (0.93 to 1.05) | 0.97 (0.87 to 1.07) |
| umap | 1.00 (0.94 to 1.06) | 1.00 (0.97 to 1.03) |
| text-generation | 0.84 (0.82 to 0.86) | 0.80 (0.78 to 0.81) |

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First result ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 12.62 | 23.52 | 16.98 | 442.20 | 514 |
| fluid | C | 9.05 | 10.64 | 5.68 | 308.54 | 357 |
| fluid | JavaScript | 8.11 | 9.43 | 5.10 | 434.85 | 413 |
| mnist | Dawn | 18.77 | 24.61 | 25.21 | 1930.51 | 1103 |
| mnist | C | 15.75 | 18.25 | 18.88 | 1537.76 | 998 |
| mnist | JavaScript | 16.68 | 18.95 | 14.76 | 1769.73 | 1079 |
| spiking-network | Dawn | 51.08 | 81.90 | 59.46 | 953.68 | 969 |
| spiking-network | C | 49.97 | 58.50 | 2.99 | 913.35 | 860 |
| spiking-network | JavaScript | 48.96 | 57.56 | 2.18 | 1216.81 | 860 |
| mobilenet | Dawn | 10.38 | 14.74 | 12.83 | 669.57 | 388 |
| mobilenet | C | 8.45 | 11.25 | 10.59 | 346.79 | 330 |
| mobilenet | JavaScript | 7.36 | 10.28 | 10.60 | 435.55 | 349 |
| sentence-embedding | Dawn | 86.16 | 120.85 | 109.19 | 1857.95 | 1037 |
| sentence-embedding | C | 85.02 | 87.18 | 34.19 | 1827.43 | 1106 |
| sentence-embedding | JavaScript | 83.92 | 86.57 | 33.18 | 1802.59 | 1098 |
| umap | Dawn | 575.94 | 575.94 | 5039.00 | 5022.95 | 660 |
| umap | C | 352.29 | 352.29 | 4401.80 | 5031.15 | 366 |
| umap | JavaScript | 360.61 | 360.61 | 4170.50 | 5011.02 | 370 |
| text-generation | Dawn | 8407.76 | 8658.09 | 9889.57 | 12825.56 | 2562 |
| text-generation | C | 7327.18 | 7435.07 | 8142.67 | 10758.42 | 1341 |
| text-generation | JavaScript | 6565.60 | 6663.38 | 4340.10 | 10194.13 | 1569 |

## The run

- AMD Ryzen 5 7640HS with its Radeon 760M GPU, driver 32.0.23033.1002, 14.8 GB of memory,
  Windows 11 Pro 10.0.26300, Node 26.15.1, power plan "Balanced", 2026-12-28 04:38 to
  06:02 UTC.
- Doe at `9c598d8a23c83ec0c4c4f459e57bcd88bdf62fbe`, with no changed file.
  `processes.jsonl.gz` names each library with its SHA-256.
- 373 processes, none failed. No block was dropped or repeated, and Windows wrote no new
  GPU hang report.

This is one computer and one version of each library. It says nothing about other GPUs,
Vulkan or browsers.
