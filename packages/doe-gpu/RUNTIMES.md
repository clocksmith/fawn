# C or JavaScript: choosing the WebGPU runtime

`doe-gpu` can run WebGPU in two ways. The same app runs on either one without a change, unless it uses
something [JavaScript still lacks](#what-javascript-still-lacks).

| | C runtime | JavaScript runtime |
| --- | --- | --- |
| Status | The default | Experimental |
| What does the work | A native library in C | JavaScript, with a thin native layer over the graphics API |
| Install | Comes with `doe-gpu` on supported platforms | From a source checkout, with one build command |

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

It is not on npm yet, so it comes from a source checkout. To try it without a project of your own, build it there and run an
example:

```sh
git clone https://github.com/clocksmith/fawn
cd fawn
node runtime/js/build-host-library.js
DOE_WEBGPU_RUNTIME=js node packages/doe-gpu/examples/node-first-kernel.mjs
```

For your own project, install both packages from the checkout, then build. `--install-links` copies them, so the project does not
depend on the checkout afterwards:

```sh
cd my-app
npm install --install-links ../fawn/packages/doe-gpu ../fawn/runtime/js
npx doe-js-build
DOE_WEBGPU_RUNTIME=js node app.js
```

One build serves Node, Bun and Deno. It needs:

| Platform | To build | To run |
| --- | --- | --- |
| macOS | Xcode command-line tools | Metal |
| Linux | A C and C++ compiler, the Vulkan headers and loader | A Vulkan 1.3 driver |
| Windows | A Visual Studio developer shell; `DOE_JS_NODE_SDK` set to a folder with `node_api.h` and `node.lib` of your Node version | D3D12, and Microsoft's `dxcompiler.dll` and `dxil.dll` beside the built library or named by `DOE_JS_DXC_DLL` |

It uses a hardware adapter. `DOE_JS_ADAPTER_TYPE=software` selects a CPU one, on Linux and Windows only.

Like C, it keeps compiled shaders on disk for the next start.
[Where, and how to switch it off](https://github.com/clocksmith/fawn/blob/main/packages/doe-gpu/README.md#files-it-writes). Deno
needs the permission to read and write that folder; without it there is no cache, and no question.

## What works where

The integration tests of this package run on both runtimes, and
[their tables](https://github.com/clocksmith/fawn/tree/main/packages/doe-gpu/test/runtime-scoreboard) show every result with its
reason. A test that cannot run on a machine is listed, not counted as passed.

For the JavaScript runtime:

| | Node | Bun | Deno |
| --- | --- | --- | --- |
| macOS, Metal, on an Apple M3 | Every test that can run there passes | Every test that can run there passes | Every test that can run there passes |
| Linux, Vulkan, on a CPU device | Every test that can run there passes | Every test that can run there passes | Not tested |
| Windows, D3D12, on an AMD GPU and a CPU device | The driver's own tests pass; the integration tests were not run | Not tested | Refused with an error |

"Not tested" means just that: it may work. Electron's main process is not tested with the present version.

## What JavaScript still lacks

- **Optional features on Metal and D3D12.** Eight that C can offer there, and JavaScript never does: `shader-f16`, `subgroups`,
  `dual-source-blending`, `clip-distances`, `primitive-index`, `bgra8unorm-storage`, `texture-formats-tier1` and
  `texture-formats-tier2`. On Vulkan, both offered the same features on the CPU device we compared.
- **Some limits are lower.** Storage buffer offsets must be multiples of 256 bytes on Metal and D3D12, for example, where C
  allows 32. Read `adapter.limits` and request what you need, as in any WebGPU app.
- **Canvas output** with `createCanvasContext()`, and the other functions that reach into the C library, such as
  `createNativeDirect()`. They throw `DOE_RUNTIME_UNSUPPORTED`.
- **Doe's own additions to WebGPU objects**, apart from `adapter.destroy()`: `destroy()` on shader modules, command buffers and
  render bundles, `writeTimestamp()`, `assertMappedPrefixF32()`, and `backendType` and `driverVersion` in the adapter info.
- **Mapped ranges under Bun.** Transferring one to a worker with `postMessage` should fail. Node refuses it; under Bun it goes
  through, and what is written there never reaches the buffer. Copy the bytes first.
- **`gpu-recorded` compute programs outside Vulkan.** This is the same in C.
- **Speed of small readbacks on Metal.** This is the known slower case: a copy, map and read of 4 KiB takes about 0.18 ms, against
  about 0.01 ms in C. Mapping a buffer to write 1 MiB takes two to three times as long as in C. Dispatches, draws and small
  uploads are faster than in C.
  [Measurements](https://github.com/clocksmith/fawn/tree/main/packages/doe-gpu/bench/runtime-speed/results).

## What can differ between the two

- **Writing past the end of an array in a shader.** The write may land on another element of the same array or do nothing, and
  this can differ by runtime. WGSL allows both. Check the index in the shader when it matters.
- **Error messages.** Both report the same kinds of error in the same places, with different words.

## Compare them yourself

The same tests and measurements run on both from a source checkout, once the JavaScript library above and the C runtime are built.
[Build the C library](https://github.com/clocksmith/fawn/blob/main/runtime/c/README.md), then in `packages/doe-gpu`:

```sh
npm run build:addon
export DOE_WEBGPU_LIB=/path/to/stage/lib/libwebgpu_doe_c.so      # .dylib on macOS
npm run test:runtimes      # the integration tests on both, side by side
npm run bench:runtimes     # the same measurements on both
```
