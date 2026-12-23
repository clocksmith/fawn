# C or JavaScript: choosing the WebGPU runtime

`doe-gpu` can run WebGPU in two ways. The same app runs on either one without a change.

| | C runtime | JavaScript runtime |
| --- | --- | --- |
| Status | The default | Experimental |
| What does the work | A native library in C | JavaScript, with a thin native layer over the graphics API |
| Install | Comes with `doe-gpu` on supported platforms | A second package, not on npm yet, and one build command |

Stay with C unless you want to try or change the JavaScript one.

## Choose

Set a variable:

```sh
DOE_WEBGPU_RUNTIME=js node app.js
```

or say it in code, before the first device:

```js
import { create, providerInfo, setupGlobals } from 'doe-gpu';

const gpu = create({ runtime: 'js' });              // an object of your own
setupGlobals(globalThis, { runtime: 'js' });        // or navigator.gpu and the GPU* globals
console.log(providerInfo().runtime);                // "js"
```

- The option wins over the variable. Without either, C runs.
- One process uses one runtime. Asking for the other one later is an error.
- An unknown name, or a runtime that cannot start, is an error that says what to do. Doe never switches to the other one.
- The choice works the same through `doe-gpu`, `doe-gpu/native`, `doe-gpu/compute` and `doe-gpu/node-webgpu-loader`.
- In a browser, `doe-gpu` always uses the browser's own WebGPU.

Deno has a WebGPU of its own. An app that chose a Doe runtime gets it. An app that chose nothing keeps Deno's, and one line on
the console says so. `setupGlobals(globalThis, { globals: 'replace' })` takes Doe's default runtime instead, and
`{ globals: 'install-missing' }` always keeps Deno's. `providerInfo().navigatorGpu` says whose `navigator.gpu` is: `"doe"`,
`"host"` or `null`.

## Set up the JavaScript runtime

It is the package `@clocksmith/doe-gpu-js-core`, which is not on npm yet. In a source checkout, `doe-gpu` finds it by itself.
For your own project, pack both folders and install them:

```sh
npm pack ./packages/doe-gpu ./runtime/js      # in the checkout
npm install ../fawn/doe-gpu-*.tgz ../fawn/clocksmith-doe-gpu-js-core-*.tgz   # in your project
npx doe-js-build
```

In a checkout the last step is `node runtime/js/build-host-library.js`. One build serves Node, Bun and Deno. It needs:

| Platform | To build | To run |
| --- | --- | --- |
| macOS | Xcode command-line tools | Metal |
| Linux | A C and C++ compiler, the Vulkan headers and loader | A Vulkan 1.3 driver |
| Windows | A Visual Studio developer shell; `DOE_JS_NODE_SDK` set to a folder with `node_api.h` and `node.lib` of your Node version | D3D12, and Microsoft's `dxcompiler.dll` and `dxil.dll` beside the built library or named by `DOE_JS_DXC_DLL` |

It uses a hardware adapter. `DOE_JS_ADAPTER_TYPE=software` selects a CPU one, on Linux and Windows only.

## What works where

The integration tests of this package run on both runtimes, and
[their tables](https://github.com/clocksmith/fawn/tree/main/packages/doe-gpu/test/runtime-scoreboard) show every result with its
reason. A test that cannot run on a machine is listed, not counted as passed.

For the JavaScript runtime:

| | Node | Bun | Deno |
| --- | --- | --- | --- |
| macOS, Metal, on an Apple M3 | Every test that can run there passes | Every test that can run there passes | Every test that can run there passes |
| Linux, Vulkan, on a CPU device | Every test that can run there passes | Every test that can run there passes | Not tested |
| Windows, D3D12 | Only the driver and compute checks were run, with Node 22 | Not tested | Refused with an error |

"Not tested" means just that: it may work. Electron's main process is not tested with the present version.

## What JavaScript still lacks

- **Optional features on Metal.** Eight that C has there: `shader-f16`, `subgroups`, `dual-source-blending`, `clip-distances`,
  `primitive-index`, `bgra8unorm-storage`, `texture-formats-tier1` and `texture-formats-tier2`. On Vulkan both have the same.
- **Some limits are lower.** Read `adapter.limits` and request what you need, as in any WebGPU app.
- **Canvas output** with `createCanvasContext()`, and the other functions that reach into the C library, such as
  `createNativeDirect()`. They throw `DOE_RUNTIME_UNSUPPORTED`.
- **`gpu-recorded` compute programs outside Vulkan.** This is the same in C.
- **Speed of small readbacks on Metal.** A copy, map and read of 4 KiB takes about 0.2 ms, against about 0.01 ms in C. Dispatches,
  draws and uploads are as fast as in C or faster.
  [Measurements](https://github.com/clocksmith/fawn/tree/main/packages/doe-gpu/bench/runtime-speed/results).

## What can differ between the two

- **Writing past the end of an array in a shader.** The write may land on another element of the same array or do nothing, and
  this can differ by runtime. WGSL allows both. Check the index in the shader when it matters.
- **Error messages.** Both report the same kinds of error in the same places, with different words.

## Compare them yourself

In a source checkout, with both runtimes built:

```sh
npm run test:runtimes      # the integration tests on both, side by side
npm run bench:runtimes     # the same measurements on both
```
