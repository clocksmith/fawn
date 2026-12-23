# doe-gpu

`doe-gpu` runs WebGPU outside the browser with **Doe**, a native WebGPU
implementation written in C. One package gives Node, Bun and Electron (Deno is
experimental) the standard WebGPU API, plus a WGSL compiler that targets
SPIR-V, Metal and HLSL/DXIL.

Doe is the GPU component of [Fawn](https://github.com/clocksmith/fawn). It does
not need the Fawn browser.

## Goals

- **Faster than Dawn on unchanged WebGPU code.** Same application, same
  shaders, lower latency, at p50 and p95.
- **One runtime everywhere JavaScript runs.** Node, Bun, Deno and Electron get
  the same API and the same behavior.
- **Portable, inspectable GPU programs.** The WGSL compiler is usable on its
  own, and every run can report exactly which runtime and backend executed it.

## What it does well

- **Drop-in for the `webgpu` npm package.** `doe-gpu/node-webgpu-loader`
  substitutes Doe under existing `webgpu` imports without code changes.
- **Never falls back silently.** If the requested GPU provider isn't there, it
  says so. It doesn't quietly run on another GPU or the CPU.
- **Small, explicit compute helper.** `gpu.bind(device).compute(...)` runs a
  kernel and cleans up its own buffers.
- **Receipts.** A run can emit the exact runtime, backend and output identity,
  so results are reproducible and comparable.

## Performance evidence

The Node package comparison measures cold and warm Gemma 3 270M inference
against Dawn on Windows/D3D12, Linux/Vulkan and macOS/Metal. Results are mixed
and workload-bound (cold win with warm tie on Windows D3D12, small warm
reductions on Linux Vulkan and macOS Metal, and an M3 resident single-token
decode regression), not a general Dawn win. The retained report gives the host,
paired timings and available output checks for each run.
[Read the measurements](https://github.com/clocksmith/fawn/blob/main/reports/benchmarks/c-runtime-20261111/summary.json).

The claim index identifies results qualified for a particular workload and
backend. Diagnostic results can help explain a measurement. Implemented, wired,
enabled by default, and verified on hardware remain distinct states.
[Claim index](https://github.com/clocksmith/fawn/blob/main/reports/claim-index.json) ·
[Evidence definitions](https://github.com/clocksmith/fawn/blob/main/docs/public-claim-boundary.md).

## Install

```bash
npm install doe-gpu
node node_modules/doe-gpu/examples/node-first-kernel.mjs
```

Prebuilt native libraries install automatically on supported platforms. See the
[support matrix](https://github.com/clocksmith/fawn/blob/main/docs/doe-support-matrix.md)
for exact operating system, architecture and backend coverage.

## Quick start

```js
import { gpu, requestDevice } from "doe-gpu";

const device = await requestDevice();
try {
  const output = await gpu.bind(device).compute({
    code: `@group(0) @binding(0) var<storage, read> input: array<f32>;
           @group(0) @binding(1) var<storage, read_write> output: array<f32>;
           @compute @workgroup_size(4)
           fn main(@builtin(global_invocation_id) id: vec3u) {
             if (id.x < 4u) { output[id.x] = input[id.x] * 2.0; }
           }`,
    inputs: [new Float32Array([1, 2, 3, 4])],
    output: { type: Float32Array, size: 16 },
    workgroups: 1,
  });
  console.log(output); // Float32Array [2, 4, 6, 8]
} finally {
  device.destroy();
}
```

Standard WebGPU code (adapters, devices, pipelines and command encoders) works
through the same entry points.

## Entry points

Node, Bun and Electron (main-process) entry points are wired; C (`doe-c`) is
enabled by default on supported host tuples, and hardware verification is
per-tuple (`Deno` remains experimental and unverified on hardware).

| Import | Use it for |
| --- | --- |
| `doe-gpu` | The default runtime for the current host |
| `doe-gpu/js` | Experimental independent JavaScript buffer and compute provider, with its local companion package |
| `doe-gpu/native` | Doe's native provider, explicitly |
| `doe-gpu/node-webgpu-loader` | Running unchanged `webgpu`-package code on Doe |
| `doe-gpu/compute` | The compute helper |
| `doe-gpu/capture` | Recording WebGPU calls without executing them |
| `doe-gpu/browser` | Browser use; forwards to the browser's existing WebGPU, not Doe |
| `doe-gpu/browser-compiler` | Doe's WGSL compiler in a browser Worker (experimental) |

The complete list, the governed-execution and receipt APIs, the `doe-proof-node`
CLI, and build-from-source instructions are in
[REFERENCE.md](https://github.com/clocksmith/fawn/blob/main/packages/doe-gpu/REFERENCE.md).

## Choosing the runtime

Doe has two WebGPU runtimes: one in C, the default, and an experimental one in
JavaScript over a thin native binding. Choose with an environment variable, and
the app stays as it is:

```sh
DOE_WEBGPU_RUNTIME=js node app.js
```

or in code, before the first device:

```js
import { create, providerInfo } from 'doe-gpu';

const gpu = create({ runtime: 'js' });
console.log(providerInfo().runtime); // "js"
```

`setupGlobals(globalThis, { runtime: 'js' })` takes the same option. One process
uses one runtime. An unknown name, or a runtime that cannot start, is an error;
Doe never switches to the other one.

The JavaScript runtime needs Node 20.19 or newer, or Bun, and its companion
package `@clocksmith/doe-gpu-js-core`, which is not published yet. In a source
checkout, build its binding once:

```sh
node runtime/js/build-host-library.js
```

It uses Metal on macOS, Vulkan on Linux and D3D12 on Windows, with a hardware
adapter unless `DOE_JS_ADAPTER_TYPE=software`. D3D12 does not start through this
route yet. Large parts of WebGPU and WGSL are still missing:
[the integration tables](https://github.com/clocksmith/fawn/tree/main/packages/doe-gpu/test/runtime-scoreboard)
list what each runtime passes. `npm run test:runtimes` makes such a table and
`npm run bench:runtimes` times both runtimes on the same work.

## Choosing a native library

`DOE_WEBGPU_LIB` points at a specific Doe library. If it names a missing file,
nothing loads; there is no fallback.

## License

Apache-2.0.
