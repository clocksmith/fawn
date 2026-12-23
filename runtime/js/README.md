# Doe's JavaScript WebGPU runtime

WebGPU written in JavaScript: validation, the WGSL compiler, command recording and the drivers for Metal, Vulkan and D3D12. Only a
thin layer of C, C++ and Objective-C calls the graphics API. It shares no code with the C runtime, which stays the default of
`doe-gpu`.

To use it in an app, read [C or JavaScript](../../packages/doe-gpu/RUNTIMES.md). This page is for working on it.

## How it fits together

| Part | Files | What it does |
| --- | --- | --- |
| Entry | `provider.js`, `host-library.js`, `build-host-library.js` | Picks the backend, the adapter type and the native library; builds that library |
| Frontend | `gpu-*.js`, `webidl.js` | The WebGPU API: argument conversion, every validation rule, error scopes, object state and the order of work |
| Compiler | `wgsl*.js` | Reads and checks WGSL, and writes MSL, SPIR-V or HLSL. [Interface](WGSL.md) |
| Drivers | `metal-*.js`, `vulkan-*.js`, `d3d12-*.js` | One native device each: memory, barriers, command encoding and completion. [Contract](DRIVER.md) |
| Native layer | `*-abi.*` | A Node-API addon per backend, which Node, Bun and Deno all load |
| C callers | `native-abi*` | Lets a C program that uses `webgpu.h` run on this runtime: buffers and compute only |

Two rules hold it together. Nothing invalid reaches a driver, and nothing unsupported is hidden: it is a typed error that names
the thing.

## Build and test

```sh
node build-host-library.js                 # once per change of a native file
node --test ./*.test.js ./tests/native-abi.test.js
bun test ./*.test.js
```

`DOE_JS_ADAPTER_TYPE=software` selects a CPU device on Linux and Windows; name the Vulkan driver with `VK_DRIVER_FILES`. Tests
that need a device say so when there is none, and are skipped.

These scripts run one workload and check every byte it wrote. The same workload runs on the C runtime with the arguments in the
comments and `DOE_WEBGPU_LIB` set:

```sh
node compute-parity.js vulkan-software     # C: c-vulkan-software. Also metal, d3d12-software, and -hardware
node texture-parity.js vulkan software     # C: c-vulkan software
node render-parity.js software             # C: c-vulkan-software
```

The package's own integration tests run on both runtimes: `npm run test:runtimes` in `packages/doe-gpu`, whose
[tables](../../packages/doe-gpu/test/runtime-scoreboard) say what passes. On Windows, `tests/run-d3d12-windows.ps1` builds the
addon and runs the D3D12 checks.

### Conformance tests

`tests/run-cts.mjs` runs files of the WebGPU conformance suite, each in a process of its own:

```sh
node tests/run-cts.mjs /absolute/webgpu-cts node software            # the chosen files
node tests/run-cts.mjs /absolute/webgpu-cts node software --all      # every file
```

It ends with an error when a case fails, warns or is skipped. `DOE_JS_CTS_WORKERS` and `DOE_JS_CTS_TIMEOUT_MS` set how many files
run at once and how long one may take.

## Style

The code follows the package's [JavaScript style guide](../../packages/doe-gpu/STYLE.md).
