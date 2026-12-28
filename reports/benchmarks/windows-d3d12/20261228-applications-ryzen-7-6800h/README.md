# Seven unchanged applications on Direct3D 12, Ryzen 7 6800H with Radeon Graphics

Both Doe runtimes beat Dawn’s Node package in four of seven applications on this
computer under the [version 5 rule](../../../../bench/external-projects/metal-applications/README.md#rule).
They won the fluid simulation, MobileNet, sentence embedding and text generation.
Fluid was the only win among the three primary applications. The MobileNet verdict
was sensitive to variation between the two Dawn processes. Both sentence-embedding
wins are sensitive to the large working set already present after
the adapter request. See [the memory check](#how-the-memory-reading-affects-sentence-embedding).

For both runtimes, the spiking network ran faster but missed the required margin.
Dawn’s own times varied too much to judge MNIST or UMAP. All seven applications
produced identical output hashes across providers in each of the two phases,
the short correctness check and the timed run.

Each block ran four fresh processes in balanced order, two with Dawn and one with
each Doe runtime. The three primary applications ran 16 blocks each and the others
ran 12. Times are arithmetic means in milliseconds per sample. Ratios are geometric
means of paired block ratios, with 95% intervals in parentheses.

A win requires matching output, a Dawn control interval within 0.95–1.05 and a
lower bound of at least 1.15 for Dawn time divided by Doe time. The upper bounds
for Doe’s p95 and memory ratios must each be at most 1.05. A withheld row shows
the measurements only.

## Primary applications

| Application | Runtime | Dawn ms | Doe ms | Dawn / Doe mean time | Doe / Dawn p95 | Doe / Dawn memory | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| fluid | C | 12.46 | 7.12 | 1.750 (1.734–1.766) | 0.391 (0.382–0.400) | 0.926 (0.924–0.928) | win |
| fluid | JavaScript | 12.46 | 5.74 | 2.170 (2.149–2.192) | 0.319 (0.315–0.324) | 0.947 (0.944–0.950) | win |
| mnist | C | 22.11 | 15.45 | 1.430 (1.349–1.516) | 0.698 (0.628–0.776) | 0.962 (0.962–0.963) | withheld |
| mnist | JavaScript | 22.11 | 15.27 | 1.444 (1.360–1.533) | 0.688 (0.610–0.777) | 1.000 (0.990–1.011) | withheld |
| spiking-network | C | 97.01 | 85.61 | 1.133 (1.128–1.139) | 0.814 (0.803–0.825) | 0.956 (0.955–0.958) | missed speedup |
| spiking-network | JavaScript | 97.01 | 84.80 | 1.144 (1.132–1.156) | 0.804 (0.788–0.821) | 0.952 (0.946–0.959) | missed speedup |

## Other applications

| Application | Runtime | Dawn ms | Doe ms | Dawn / Doe mean time | Doe / Dawn p95 | Doe / Dawn memory | Verdict |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| mobilenet | C | 11.91 | 9.38 | 1.266 (1.221–1.312) | 0.756 (0.725–0.789) | 0.981 (0.980–0.983) | win |
| mobilenet | JavaScript | 11.91 | 7.61 | 1.559 (1.501–1.620) | 0.645 (0.621–0.670) | 0.988 (0.987–0.989) | win |
| sentence-embedding | C | 71.09 | 57.38 | 1.239 (1.227–1.251) | 0.595 (0.578–0.612) | 1.015 (1.011–1.019) | win |
| sentence-embedding | JavaScript | 71.09 | 56.64 | 1.255 (1.242–1.268) | 0.579 (0.563–0.596) | 1.019 (1.014–1.023) | win |
| umap | C | 468.62 | 262.52 | 1.725 (1.437–2.071) | 0.580 (0.483–0.696) | 0.884 (0.866–0.902) | withheld |
| umap | JavaScript | 468.62 | 276.27 | 1.639 (1.369–1.964) | 0.610 (0.509–0.731) | 0.895 (0.878–0.912) | withheld |
| text-generation | C | 4992.38 | 3368.20 | 1.481 (1.429–1.536) | 0.660 (0.630–0.691) | 0.824 (0.818–0.831) | win |
| text-generation | JavaScript | 4992.38 | 3167.24 | 1.575 (1.529–1.623) | 0.620 (0.594–0.647) | 0.846 (0.837–0.854) | win |

## Sensitivity to timing variation

The following checks were made after the run. All verdicts above use every block.

- **MobileNet.** Omitting each neighbouring pair of blocks in turn would withhold
  both wins in 6 of 11 cases because the Dawn control interval then exceeds the
  permitted range. No other application’s verdict changed in this check.
  Both Dawn runs and both Doe runtimes slowed down around 21:19 UTC, before
  background sampling began. Across blocks 0–7, the two Dawn runs took
  10.3–11.3 ms per image, C took 8.2–8.8 ms and JavaScript 6.6–7.4 ms. In blocks
  9–11 those ranges rose to 14.9–15.6, 11.1–11.4 and 8.8–9.2 ms. The cause
  is unknown. The first eight blocks alone still pass for C at 1.252
  (1.212–1.293) and JavaScript at 1.531 (1.476–1.587).
- **MNIST and UMAP.** Across Dawn’s 32 MNIST processes the mean batch time
  ranged from 20.13 to 27.15 ms. In UMAP, 7 of 24 Dawn processes took 284–398 ms
  and the remaining 17 took 531–598 ms. All 24 Doe processes took 259–284 ms.
  The ratio for UMAP depends heavily on the mix of Dawn’s two timing ranges.
- **Text generation.** A resident desktop application used about 302 CPU seconds
  in the 397 seconds from 21:42:47 to 21:49:24 UTC. Excluding the four overlapping
  blocks (5–8) leaves wins for C at 1.470 (1.409–1.534) and JavaScript at
  1.563 (1.512–1.616). The Dawn control for those remaining eight blocks was
  1.020 (1.008–1.033).

## How the memory reading affects sentence embedding

Even the smallest of the 405 process totals was 2.16 GB. Across all four arms and
seven applications, the averages exceeded the corresponding
[Radeon 760M measurements](../20261228-applications-radeon-760m-2/README.md)
by 1.79 to 2.00 GB. The two computers used the same native libraries but different
hardware and drivers.

Two separate checks after the comparison examined what Windows counted. In the
first, each provider started in a fresh Node process. The working set grew by
about 1.9 GB between process startup and the return of `requestAdapter()`, before
the application requested a device. Committed GPU memory was only 1.0 to 2.7 MB
at that point. Creating and writing a 64 MiB storage buffer and waiting for the
queue added about 69 MB to the device’s GPU commitment. The table uses
decimal MB.

| Runtime | Working set at start | Working set after adapter | GPU committed after adapter | GPU committed after device | GPU committed after buffer write |
| --- | ---: | ---: | ---: | ---: | ---: |
| Dawn | 38.1 | 1931.1 | 1.5 | 12.6 | 81.1 |
| Doe C | 38.1 | 1939.5 | 2.7 | 8.4 | 77.1 |
| Doe JavaScript | 38.1 | 1944.1 | 1.0 | 2.7 | 71.2 |

The second check measured the private working set after the adapter request.
It was 1306 MB for Dawn, 1314 MB for C and 1318 MB for JavaScript. This check
created a device without a buffer. After its final reading the Dawn process
exited with an access violation (`0xC0000005`). Both Doe processes and every
process in the first check exited cleanly. Neither check was a timed block.
The readings do not identify the allocator or show how much of that memory
later work reused.

A common cost on both sides pulls memory ratios towards 1. To test how much
that matters, we subtracted the same hypothetical number of bytes from each
process total and recomputed the paired intervals. Only the sentence-embedding
wins crossed the 1.05 memory limit. This calculation changes no recorded
measurement or verdict.

| Amount subtracted from every process | C upper bound | JavaScript upper bound |
| --- | ---: | ---: |
| None, as measured | 1.01877 | 1.02298 |
| 1.70 GB | 1.04591 | 1.05618 |
| 1.80 GB | 1.05017 | 1.06140 |
| 1.85 GB | 1.05262 | 1.06439 |

## Baseline stability and first result

The Dawn control compares mean sample times for two independent Dawn processes in each
block. The last two columns compare the time to the first result, including application
setup after provider installation. A smaller ratio favours Doe. The first result
does not affect the verdict.

| Application | Dawn / Dawn again | First result, C / Dawn | First result, JavaScript / Dawn |
| --- | --- | --- | --- |
| fluid | 0.988 (0.977–0.999) | 0.865 (0.848–0.881) | 0.927 (0.899–0.956) |
| mnist | 0.974 (0.918–1.033) | 0.791 (0.745–0.839) | 0.810 (0.779–0.842) |
| spiking-network | 1.001 (0.993–1.009) | 1.002 (0.981–1.024) | 1.026 (0.997–1.056) |
| mobilenet | 1.013 (0.983–1.044) | 0.709 (0.665–0.756) | 0.721 (0.698–0.746) |
| sentence-embedding | 0.993 (0.981–1.004) | 0.958 (0.913–1.006) | 0.967 (0.927–1.009) |
| umap | 0.876 (0.673–1.140) | 0.978 (0.963–0.994) | 0.991 (0.980–1.003) |
| text-generation | 1.018 (0.996–1.041) | 0.785 (0.761–0.810) | 0.722 (0.700–0.745) |

## Resource use

CPU time is user plus system time per measured sample. Windows memory adds the peak
working set to GPU memory still committed after the last sample. That reading misses
any GPU memory the application had already released. Values are averages over blocks.

| Application | Runtime | p50 ms | p95 ms | CPU ms | First result ms | Memory MB |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| fluid | Dawn | 11.09 | 21.45 | 13.63 | 824.67 | 2367 |
| fluid | C | 6.95 | 8.39 | 5.76 | 713.48 | 2190 |
| fluid | JavaScript | 5.63 | 6.85 | 4.16 | 766.10 | 2242 |
| mnist | Dawn | 20.86 | 28.25 | 26.77 | 2086.68 | 2937 |
| mnist | C | 14.92 | 20.03 | 19.02 | 1650.91 | 2827 |
| mnist | JavaScript | 14.74 | 19.69 | 13.87 | 1687.30 | 2938 |
| spiking-network | Dawn | 95.07 | 119.95 | 104.82 | 1166.44 | 2806 |
| spiking-network | C | 85.38 | 97.61 | 2.69 | 1168.32 | 2684 |
| spiking-network | JavaScript | 84.48 | 96.42 | 2.04 | 1196.91 | 2673 |
| mobilenet | Dawn | 11.68 | 15.09 | 13.37 | 1107.45 | 2207 |
| mobilenet | C | 9.24 | 11.40 | 11.55 | 784.93 | 2165 |
| mobilenet | JavaScript | 7.50 | 9.72 | 10.05 | 796.35 | 2180 |
| sentence-embedding | Dawn | 65.88 | 100.66 | 90.30 | 1998.80 | 2883 |
| sentence-embedding | C | 57.19 | 59.81 | 59.83 | 1919.82 | 2926 |
| sentence-embedding | JavaScript | 56.53 | 58.25 | 49.83 | 1934.12 | 2937 |
| umap | Dawn | 468.62 | 468.62 | 3992.17 | 4492.78 | 2474 |
| umap | C | 262.52 | 262.52 | 3451.92 | 4395.39 | 2186 |
| umap | JavaScript | 276.27 | 276.27 | 3407.58 | 4453.89 | 2214 |
| text-generation | Dawn | 5162.13 | 5243.84 | 5525.17 | 9003.58 | 4184 |
| text-generation | C | 3346.17 | 3460.28 | 2315.08 | 7072.51 | 3449 |
| text-generation | JavaScript | 3142.99 | 3253.46 | 2165.44 | 6498.51 | 3538 |

## Run and evidence

- AMD Ryzen 7 6800H with Radeon Graphics, adapter `AMD Radeon(TM) Graphics`,
  driver 32.0.21030.2001, 30.9 GB of system memory, Windows 11 Pro 10.0.26300,
  High performance power plan, Node 26.15.1 and Dawn’s `webgpu` 0.6.2.
- The clean checkout was `34d7aeaa8a2ba9fc851f40e6d76a15683c6ecbd7`.
  The native libraries matched the Windows builds used at `39e15083fe`.
  Their sources were unchanged. The JavaScript runtime used the shader
  generator from the measured checkout. The
  [contract](../../../../bench/external-projects/metal-applications/contract.json)
  fixes the package versions, model inputs, sample counts and thresholds.
- The single full run was announced in advance and took place on 2026-12-28
  from 20:19:23 to 21:54:22 UTC. A separate six-process check of fluid and
  text generation preceded it. The full run included 21 output checks and 384
  timed processes. All exited successfully. No block was dropped or repeated.
  Windows recorded no new GPU hang report.
- The machine passed an idle check immediately before launch. Process CPU
  snapshots began at 21:30:49 UTC during UMAP. The same desktop application
  used about 72 CPU seconds between 21:31:30 and 21:37:31 and 32 more by
  21:42:47, before its busiest observed interval. The snapshots cannot rule
  out earlier background work or short processes between observations.
- [The process records](processes.jsonl.gz) contain the timestamps, loaded
  library digests, sample times and output hashes. [The summary](summary.json)
  records the machine, source, contract digest, intervals and verdicts.

These results cover the two Node runtimes on this Windows configuration.
Chromium page execution and other machines require separate measurements.
