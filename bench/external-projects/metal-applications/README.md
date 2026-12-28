# Unchanged applications: Doe against Dawn

Seven published WebGPU applications run in Node, on macOS (Metal), Windows
(Direct3D 12) or Linux (Vulkan), once with Dawn's package (`webgpu`) and once with
Doe's (`doe-gpu`), whose C and JavaScript runtimes are measured separately.
[contract.json](contract.json) fixes the applications, their versions and inputs,
the sample counts and the rule. It was committed before the measurement.

| Application | What runs | A sample |
| --- | --- | --- |
| `fluid` | The jax-js fluid simulation page, 1200×800 | One frame, until the GPU has finished |
| `mnist` | The jax-js MNIST page, training its MLP | One batch, until its loss is on the host |
| `spiking-network` | `@holoscript/snn-webgpu`, 10,240 neurons that learn | One step, until its spike count is on the host |
| `mobilenet` | TensorFlow.js, MobileNet v1 | One image, until its probabilities are on the host |
| `sentence-embedding` | ONNX Runtime Web, all-MiniLM-L6-v2, 8×128 tokens | One batch, until its embeddings are on the host |
| `umap` | `umap-gpu`, 20,000 points | The whole optimization on the GPU |
| `text-generation` | Doppler, Gemma 3 270M | One complete answer |

The first three are the primary comparison. The others are reported whatever
they show.

There are two results on Apple silicon, both of 2026-12-24:
[the first run](../../../reports/benchmarks/apple-metal/20261224-applications/README.md),
with version 1 of the contract, and
[the second](../../../reports/benchmarks/apple-metal/20261224-applications-2/README.md),
with version 2 and newer Doe runtimes.

There are two on Windows, with an AMD GPU:
[the first run](../../../reports/benchmarks/windows-d3d12/20261224-applications/README.md)
of 2026-12-24, with version 3, and
[the second](../../../reports/benchmarks/windows-d3d12/20261225-applications/README.md)
of 2026-12-25, with version 4 and newer Doe runtimes.

Three of 2026-12-28 use version 4 on other computers:
[Windows with a Radeon 760M](../../../reports/benchmarks/windows-d3d12/20261228-applications-radeon-760m/README.md),
[Windows with an Intel Arc 140V](../../../reports/benchmarks/windows-d3d12/20261228-applications-arc-140v/README.md) and
[Linux with a Radeon 8060S](../../../reports/benchmarks/amd-vulkan/20261228-applications/README.md).

Three of the same day use version 5 and newer Doe runtimes, on the same computers:
[Windows with the Radeon 760M](../../../reports/benchmarks/windows-d3d12/20261228-applications-radeon-760m-2/README.md),
[Windows with the Intel Arc 140V](../../../reports/benchmarks/windows-d3d12/20261228-applications-arc-140v-2/README.md) and
[Linux with the Radeon 8060S](../../../reports/benchmarks/amd-vulkan/20261228-applications-2/README.md).
Two later runs with version 5 cover `34d7aeaa8a` on
[Linux with the Radeon 8060S](../../../reports/benchmarks/amd-vulkan/20261228-applications-3/README.md) and
[Windows with the Ryzen 7 6800H and Radeon Graphics](../../../reports/benchmarks/windows-d3d12/20261228-applications-ryzen-7-6800h/README.md).

## Rule

A block holds one fresh process of each arm: Dawn, Dawn again, and each Doe
runtime. Over every four blocks each arm takes each place once and follows each
other arm once. The ratios are taken inside a block, and the interval is the 95%
t interval over the blocks: 16 for a primary application, 12 for the others. Doe wins an application only if all of these hold:

- its output matches Dawn's within the tolerance in the contract;
- Dawn against Dawn stays within 0.95 to 1.05;
- Dawn's mean time per sample over Doe's is at least 1.15 at the lower bound;
- Doe's p95 and peak memory are at most 1.05 times Dawn's at the upper bound.

A process that fails or runs longer than ten minutes is recorded as a failure,
even if it printed a result. Its application then gets no verdict.

Earlier runs called `process.exit(0)` after printing the result. In a separate
shutdown check on NVIDIA Tegra Orin (driver 540.4.0), that call crashed after
the expected output in 8 of 20 Dawn processes, 8 of 20 Doe C processes and
3 of 20 Doe JavaScript processes. Each ran 41 steps of `spiking-network`.
The worker now drops its reference to `navigator.gpu` and lets Node finish
native cleanup. All 60 matching shutdown checks then exited cleanly. These
checks tested process lifetime only.

The version 4 worker received a second cleanup repair on 2026-12-28.
`text-generation` left Doppler's Gemma shard readers open. Node 26 could
fail a process when garbage collection closed a reader, even after the worker
printed a result. The worker now retains the model through the CPU, peak
memory and output readings, then awaits `model.unload()` before releasing
the GPU. A generation or measurement error also runs cleanup. An unload
error fails the process. Model loading still precedes the first generation.
The inputs, sample counts, timing boundaries and verdict rule are unchanged.
Earlier failures remain failures.

## What to know about it

- The authors saw exploratory results of these applications before they wrote the
  rule, and chose the primary three because Doe was ahead there. An earlier list
  named Doppler and a three.js scene, where the two were about level.
- The GPU lowers its clock when work reaches it with gaps, and changes it within a
  run. A runtime that leaves shorter gaps therefore gains more than the gap. That
  is what a user gets, but it is not all shader or driver time. It is also why the
  measure is the mean: a median jumps between the two speeds of one run.
- This compares two Node packages, so the time includes each package's JavaScript
  and native binding, not only its GPU work.
- The application code is unchanged. The two jax-js pages run without a browser:
  imports that need the website's build are replaced, and what the page gets from
  Svelte and the browser is supplied as globals. For the libraries, the short
  program that calls them is ours.
- Two applications would load Dawn by themselves over the provider that is already
  installed. The harness refuses that import, and every process checks which GPU
  library it really loaded.
- Dawn's Node package crashes on writes from shared WebAssembly memory. In
  `sentence-embedding` only Dawn gets a copy of those bytes first.
- Version 2 of the contract adds the JavaScript runtime to `text-generation`. In
  version 1 it had no half precision, so Doppler would have used other shaders.
  Nothing else changed. The authors had seen exploratory results of these
  applications with the newer runtimes when they froze it.
- The JavaScript runtime's `fluid` output differs from Dawn's in the last bits,
  which WGSL allows. The simulation makes such differences grow, so outputs are
  compared after 30 frames.
- `umap` leaves out the neighbour graph, which the library builds on the CPU.
- Version 3 allows Windows. The applications, inputs, counts and rule are those of
  version 2. The authors had seen exploratory results on the Windows computer when
  they froze it.
- Version 4 allows Linux. The applications, inputs, counts and rule are again those
  of version 2. The authors had seen exploratory results on the Linux computer when
  they froze it.
- Version 5 moves `text-generation` from DopplerX 0.2.16 to 0.3.0. Do not compare
  its results with those of earlier versions. The balanced orders are new, and the
  applications that are not primary run 12 blocks instead of 10, so that the orders
  come out even. The other applications, the inputs, the samples and the rule are
  those of version 4. The authors had seen the results of version 4 when they froze it.
- From version 5 on, each process records when it started and finished, and the
  digests of its GPU library and of the other libraries that it holds from the same
  folder. For Doe C that includes `doe_compiler`: a comparison of two Doe builds
  once ran with the same compiler in both. A process that finds its shaders in
  Doe's cache may hold no DirectX compiler, so the summary has the digest of `--dxc`.
- Peak memory on macOS is the peak footprint of the whole process, GPU memory
  included. Windows and Linux keep no peak of GPU memory, so there it is the peak
  working set and the GPU memory that the process holds after its last sample.
  GPU memory that was freed earlier is therefore missing.
- On Windows that GPU memory is what was committed, on Linux what is resident. A
  buffer that was made but never used counts on Windows only, so compare the
  providers on one computer, not the figures of two systems.
- Linux reports GPU memory in `/proc/self/fdinfo`, which the i915, xe and amdgpu
  drivers fill in. With another driver, or a software one, the harness stops.

## Prepare a workspace

`WORK` is any empty folder. Copy `package.json`, `package-lock.json` and `dawn/`
into it, run `npm ci --ignore-scripts --omit=optional` in `WORK` and in
`WORK/dawn`, and add the inputs named in the contract: a clone of jax-js at its
commit (on Windows with `-c core.autocrlf=false`), and the `mnist`, `mobilenet`,
`minilm` and `gemma` folders. `compare.mjs` stops if anything differs.

## Run

```sh
node compare.mjs --workspace WORK --doe ../../../packages/doe-gpu \
  --library PATH/libwebgpu_doe_c.dylib --out OUT
```

On Windows the library is `webgpu_doe_c.dll`, and `--dxc PATH/dxcompiler.dll` gives
the JavaScript runtime its shader compiler.

On Linux it is `libwebgpu_doe_c.so`, and the harness needs `vulkaninfo`. If more than
one Vulkan driver is installed, name one in `VK_DRIVER_FILES`, so that every process
uses the same GPU.

`OUT/processes.jsonl` gets every process with its samples, and `OUT/summary.json`
the ratios and verdicts. `--application NAME` and `--blocks N` run a trial, which
`summary.json` marks as one; N is 8, 12, 16 or 20. Keep the computer
otherwise idle.
