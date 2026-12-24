# Seven unchanged applications on Metal, second run

This repeats [the first run](../20261224-applications/README.md) of the same day with
newer Doe runtimes. By the same rule Doe wins four comparisons: text generation with
the JavaScript runtime (1.51 times as fast as Dawn's Node package), a spiking neural
network with C (2.20 times), and a fluid simulation with both (1.29 times with C, 1.28
with JavaScript).

MNIST training and MobileNet get no verdict this time, because Dawn differed too much
from itself. The win of the JavaScript runtime on MNIST in the first run is therefore
neither confirmed nor refuted here.

The applications, inputs, sample counts and rule are in version 2 of
[contract.json](../../../../bench/external-projects/metal-applications/contract.json),
which was published before the run. It adds the JavaScript runtime to
`text-generation` and changes nothing else.
[The harness README](../../../../bench/external-projects/metal-applications/README.md)
says what the figures mean, with their limits.

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe
is faster. Brackets hold 95% intervals.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 8.69 | 6.78 | 1.29 (1.251 to 1.324) | 0.80 (0.76 to 0.84) | 0.98 (0.97 to 0.99) | identical | win |
| fluid | JavaScript | 8.69 | 6.79 | 1.28 (1.221 to 1.349) | 0.79 (0.74 to 0.85) | 0.91 (0.89 to 0.92) | 6.5e-4 | win |
| mnist | C | 13.83 | 13.86 | 0.99 (0.880 to 1.119) | 1.04 (0.91 to 1.18) | 0.91 (0.88 to 0.94) | identical | withheld: Dawn differs from itself |
| mnist | JavaScript | 13.83 | 12.56 | 1.10 (1.006 to 1.208) | 0.95 (0.83 to 1.08) | 0.93 (0.90 to 0.96) | identical | withheld: Dawn differs from itself |
| spiking-network | C | 9.31 | 4.23 | 2.20 (2.163 to 2.242) | 0.38 (0.37 to 0.39) | 1.01 (1.01 to 1.01) | identical | win |
| spiking-network | JavaScript | 9.31 | 4.72 | 2.01 (1.798 to 2.250) | 0.51 (0.41 to 0.65) | 1.09 (1.09 to 1.09) | identical | faster, bar not met: memory |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 6.38 | 6.00 | 1.06 (1.028 to 1.099) | 0.86 (0.82 to 0.89) | 0.99 (0.98 to 0.99) | identical | withheld: Dawn differs from itself |
| mobilenet | JavaScript | 6.38 | 5.73 | 1.11 (1.069 to 1.157) | 0.73 (0.69 to 0.77) | 0.99 (0.98 to 1.00) | identical | withheld: Dawn differs from itself |
| sentence-embedding | C | 36.27 | 35.30 | 1.03 (0.995 to 1.057) | 0.99 (0.94 to 1.04) | 1.19 (1.17 to 1.21) | identical | level |
| sentence-embedding | JavaScript | 36.27 | 34.53 | 1.05 (1.011 to 1.083) | 0.97 (0.94 to 1.00) | 1.13 (1.12 to 1.14) | identical | faster, bar not met: speedup, memory |
| umap | C | 155.72 | 138.59 | 1.12 (1.089 to 1.159) | 0.89 (0.86 to 0.92) | 0.79 (0.73 to 0.86) | identical | faster, bar not met: speedup |
| umap | JavaScript | 155.72 | 140.20 | 1.11 (1.079 to 1.144) | 0.90 (0.87 to 0.93) | 0.86 (0.85 to 0.86) | identical | faster, bar not met: speedup |
| text-generation | C | 4105.40 | 3548.61 | 1.16 (1.143 to 1.171) | 0.85 (0.83 to 0.87) | 0.95 (0.89 to 1.01) | identical | faster, bar not met: speedup |
| text-generation | JavaScript | 4105.40 | 2715.31 | 1.51 (1.457 to 1.572) | 0.66 (0.63 to 0.69) | 0.98 (0.93 to 1.04) | identical | win |

Dawn against Dawn has to stay inside 0.95 to 1.05. It did not for `mnist` (0.906 to
1.046) and `mobilenet` (0.957 to 1.062). Elsewhere the lowest bound is 0.971, for
`fluid`, and the highest 1.029, for `spiking-network`.

## What changed since the first run

- The JavaScript runtime needs less memory: on `fluid` 0.91 times Dawn's peak, which
  was 1.28, and on `mobilenet` 0.99, which was 1.55.
- On `spiking-network` it went from slower than Dawn to twice as fast. Its peak memory,
  1.09 times Dawn's, still costs it the win.
- The C package creates bind groups in about half the time.

## Where Doe is behind

- Both runtimes need more peak memory than Dawn on `sentence-embedding`: 1.19 times
  with C and 1.13 times with JavaScript.
- The JavaScript runtime's first sample takes 1.52 times as long on `fluid`, 1.37 times
  on `mobilenet` and 1.14 times on `mnist`.

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First sample ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 8.53 | 9.26 | 8.02 | 110.45 | 429 |
| fluid | C | 6.73 | 7.46 | 7.25 | 116.94 | 422 |
| fluid | JavaScript | 6.76 | 7.37 | 5.24 | 167.70 | 389 |
| mnist | Dawn | 13.24 | 17.61 | 18.30 | 606.80 | 1366 |
| mnist | C | 13.08 | 18.06 | 18.95 | 588.25 | 1246 |
| mnist | JavaScript | 11.79 | 16.70 | 14.62 | 692.51 | 1270 |
| spiking-network | Dawn | 9.21 | 12.32 | 2.75 | 949.80 | 532 |
| spiking-network | C | 4.17 | 4.66 | 0.93 | 955.37 | 540 |
| spiking-network | JavaScript | 4.36 | 6.92 | 0.77 | 986.00 | 581 |
| mobilenet | Dawn | 5.97 | 9.20 | 6.34 | 155.99 | 334 |
| mobilenet | C | 5.83 | 7.87 | 6.12 | 141.28 | 329 |
| mobilenet | JavaScript | 5.79 | 6.71 | 5.64 | 213.10 | 330 |
| sentence-embedding | Dawn | 35.46 | 41.51 | 22.52 | 1343.46 | 989 |
| sentence-embedding | C | 34.11 | 40.86 | 19.08 | 1367.43 | 1177 |
| sentence-embedding | JavaScript | 33.78 | 40.05 | 19.38 | 1448.31 | 1117 |
| umap | Dawn | 155.72 | 155.72 | 2931.14 | 3192.59 | 338 |
| umap | C | 138.59 | 138.59 | 2948.82 | 3186.91 | 269 |
| umap | JavaScript | 140.20 | 140.20 | 2931.75 | 3214.07 | 289 |
| text-generation | Dawn | 4103.36 | 4231.45 | 2184.55 | 5467.20 | 2368 |
| text-generation | C | 3543.94 | 3596.47 | 1808.80 | 5060.18 | 2247 |
| text-generation | JavaScript | 2714.98 | 2789.33 | 1170.80 | 4399.51 | 2325 |

"First sample" runs from the start of the application to its first result, so it
includes loading its data and compiling its shaders. It is not part of the rule.

## The run

- Apple M3, 24 GB, macOS 27.2.1 (26B131), Node 22.20.0, mains power, 2026-12-24
  06:53 to 07:28 UTC.
- Doe at `895dfbd73f20af40d884eae1f05aa06fa2d4f56b` with no changed files, against
  the `webgpu` package 0.6.2. `summary.json` and `processes.jsonl.gz` name each
  library with its SHA-256.
- 373 processes, none failed. No block was dropped or repeated, and no application was
  measured again.
- The computer was not idle all the time. For about six minutes another program used
  two to three processor cores. That covers blocks 9 to 15 of `fluid` and nearly all of
  `mnist`, whose times are about 1.3 times those of the first run for Dawn. The verdicts
  use every block, as the rule says. Looked at afterwards, `fluid` gives 1.33 with C and
  1.27 with JavaScript in its quiet blocks, and 1.23 and 1.30 in the others.
- `mobilenet` ran on a quiet computer. Single runs of Dawn still took between 6.05 and
  6.82 ms, and we do not know why.

This is one computer and one version of each library. It says nothing about Vulkan,
Direct3D or browsers.
