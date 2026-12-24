# Seven unchanged applications on Metal: Doe against Dawn

Three published WebGPU applications ran faster on Doe than on Dawn's Node package
by the rule fixed before the run: a fluid simulation (1.30 times) and a spiking
neural network (2.24 times) with the C runtime, and MNIST training (1.25 times)
with the JavaScript runtime. The other results are level, faster but short of the
rule, or slower. They are all below.

The applications, inputs, sample counts and rule are in
version 1 of [contract.json](../../../../bench/external-projects/metal-applications/contract.json)
(at commit `ea1e72eb4f`),
and what they mean, with their limits, in
[the harness README](../../../../bench/external-projects/metal-applications/README.md).

## Primary comparison

Times are the mean per sample. A ratio above 1 in the fifth column means that Doe
is faster. Brackets hold 95% intervals.

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| fluid | C | 7.82 | 6.02 | 1.30 (1.287 to 1.310) | 0.78 (0.77 to 0.80) | 0.99 (0.98 to 0.99) | identical | win |
| fluid | JavaScript | 7.82 | 5.95 | 1.31 (1.302 to 1.326) | 0.77 (0.75 to 0.79) | 1.28 (1.27 to 1.29) | 6.5e-4 | faster, bar not met: memory |
| mnist | C | 10.49 | 9.00 | 1.17 (1.153 to 1.178) | 0.99 (0.92 to 1.06) | 0.91 (0.88 to 0.93) | identical | faster, bar not met: p95 |
| mnist | JavaScript | 10.49 | 8.37 | 1.25 (1.241 to 1.264) | 0.87 (0.83 to 0.91) | 0.97 (0.94 to 1.00) | identical | win |
| spiking-network | C | 9.48 | 4.24 | 2.24 (2.192 to 2.284) | 0.38 (0.37 to 0.39) | 1.01 (1.01 to 1.01) | identical | win |
| spiking-network | JavaScript | 9.48 | 12.65 | 0.76 (0.691 to 0.835) | 1.37 (1.32 to 1.42) | 1.09 (1.09 to 1.09) | identical | slower |

## The other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn time / Doe time | p95, Doe / Dawn | Peak memory, Doe / Dawn | Output | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- | --- |
| mobilenet | C | 6.28 | 6.53 | 0.96 (0.936 to 0.989) | 1.02 (0.98 to 1.06) | 0.98 (0.98 to 0.99) | identical | slower |
| mobilenet | JavaScript | 6.28 | 6.44 | 0.98 (0.937 to 1.020) | 0.99 (0.93 to 1.05) | 1.55 (1.54 to 1.56) | identical | level |
| sentence-embedding | C | 32.97 | 32.28 | 1.02 (1.007 to 1.036) | 0.97 (0.94 to 1.00) | 1.20 (1.18 to 1.22) | identical | faster, bar not met: speedup, memory |
| sentence-embedding | JavaScript | 32.97 | 32.33 | 1.02 (0.995 to 1.044) | 0.97 (0.93 to 1.02) | 1.18 (1.17 to 1.19) | identical | level |
| umap | C | 157.29 | 144.73 | 1.09 (1.063 to 1.113) | 0.92 (0.90 to 0.94) | 0.80 (0.73 to 0.87) | identical | faster, bar not met: speedup |
| umap | JavaScript | 157.29 | 139.52 | 1.13 (1.111 to 1.144) | 0.89 (0.87 to 0.90) | 0.90 (0.90 to 0.91) | identical | faster, bar not met: speedup |
| text-generation | C | 4053.22 | 3732.08 | 1.09 (1.069 to 1.103) | 0.91 (0.89 to 0.93) | 0.95 (0.90 to 1.00) | identical | faster, bar not met: speedup |

`text-generation` ran only with the C runtime, because the JavaScript runtime had
no half precision at the measured commit. Dawn against Dawn stayed inside 0.95 to 1.05 everywhere:
the lowest bound is 0.972, for `mobilenet`, and the highest 1.039, for
`spiking-network`.

## Where Doe is behind

- The JavaScript runtime takes 1.32 times as long as Dawn on `spiking-network`.
- The C runtime takes 1.04 times as long as Dawn on `mobilenet`.
- The JavaScript runtime's peak memory is 1.55 times Dawn's on `mobilenet` and
  1.28 times on `fluid`, which costs it that win.
- Both runtimes need about 1.2 times Dawn's peak memory on `sentence-embedding`.
- The JavaScript runtime's first sample takes 1.40 times as long on `fluid` and
  1.39 times on `mobilenet`.

## More figures

| Application | Runtime | p50 ms | p95 ms | Processor ms | First sample ms | Peak memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 7.71 | 8.11 | 6.22 | 96.12 | 426 |
| fluid | C | 5.95 | 6.37 | 6.18 | 96.85 | 420 |
| fluid | JavaScript | 5.87 | 6.28 | 5.09 | 134.83 | 544 |
| mnist | Dawn | 9.99 | 13.34 | 12.30 | 409.81 | 1377 |
| mnist | C | 8.27 | 13.26 | 11.77 | 398.35 | 1244 |
| mnist | JavaScript | 7.86 | 11.66 | 10.73 | 466.14 | 1337 |
| spiking-network | Dawn | 9.45 | 12.38 | 2.87 | 944.56 | 532 |
| spiking-network | C | 4.16 | 4.74 | 0.95 | 960.18 | 539 |
| spiking-network | JavaScript | 12.95 | 16.97 | 3.90 | 981.77 | 580 |
| mobilenet | Dawn | 5.95 | 8.98 | 6.20 | 152.61 | 335 |
| mobilenet | C | 6.07 | 9.15 | 6.59 | 139.37 | 329 |
| mobilenet | JavaScript | 6.17 | 8.91 | 7.01 | 211.96 | 519 |
| sentence-embedding | Dawn | 32.84 | 34.59 | 18.94 | 1196.97 | 983 |
| sentence-embedding | C | 32.11 | 33.50 | 17.74 | 1196.46 | 1179 |
| sentence-embedding | JavaScript | 32.27 | 33.47 | 19.11 | 1264.47 | 1162 |
| umap | Dawn | 157.29 | 157.29 | 2955.92 | 3210.95 | 336 |
| umap | C | 144.73 | 144.73 | 2936.76 | 3188.57 | 269 |
| umap | JavaScript | 139.52 | 139.52 | 2932.87 | 3218.20 | 304 |
| text-generation | Dawn | 4031.45 | 4167.98 | 2211.47 | 5542.23 | 2372 |
| text-generation | C | 3718.35 | 3798.68 | 2013.56 | 5223.74 | 2239 |

"First sample" runs from the start of the application to its first result, so it
includes loading its data and compiling its shaders. It is not part of the rule.

## The run

- Apple M3, 24 GB, macOS 27.2.1 (26B131), Node 22.20.0, mains power, 2026-12-24
  05:19 to 05:52 UTC.
- Doe at `ea1e72eb4f57addf5cc451e9aa36f80aa92203d6` with no changed files, against
  the `webgpu` package 0.6.2. `summary.json` and `processes.jsonl.gz` name each
  library with its SHA-256.
- 362 processes, none failed. No block was dropped or repeated.
- The computer was not idle all the time. Its load rose from about 2.5 to 12.7
  during blocks 8 to 15 of `spiking-network` and was still above 4 in blocks 0 to 3
  of `mobilenet`. The verdicts use every block, as the rule says. Looked at
  afterwards, C on `spiking-network` gives 2.22 in the quiet blocks and 2.25 in the
  others. C on `mobilenet` gives 0.972 (0.926 to 1.021) in the six quiet blocks,
  which alone would not show that it is slower.
- The run was paused once between two processes, for about two and a half minutes
  in block 6 of `spiking-network`, while other work used the computer.

This is one computer and one version of each library. It says nothing about Vulkan,
Direct3D or browsers.
