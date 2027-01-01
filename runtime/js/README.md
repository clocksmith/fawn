# Doe's JavaScript WebGPU runtime

Native transports and ABI sources follow the [shared C style rules](../c/STYLE.doc.jsonl#mechanically-enforced-rules).
Run `make -C runtime/c check-style` from the repository root. Link
`native-abi.c` and `native-resources-abi.c` together for the POSIX host bridge.

WebGPU written in JavaScript: validation, the WGSL compiler, command recording and the drivers for Metal, Vulkan and D3D12. Only a
thin layer of C, C++ and Objective-C calls the graphics API. It shares no code with the C runtime, which stays the default of
`doe-gpu`.

To use it in an app, read [C or JavaScript](../../packages/doe-gpu/RUNTIMES.doc.jsonl). This page is for working on it.

## How it fits together

| Part | Files | What it does |
| --- | --- | --- |
| Entry | `provider.js`, `host-library.js`, `build-host-library.js` | Picks the backend, the adapter type and the native library; builds that library |
| Frontend | `gpu-*.js`, `webidl.js` | The WebGPU API: argument conversion, every validation rule, error scopes, object state and the order of work |
| Compiler | `wgsl*.js` | Reads and checks WGSL, and writes MSL, SPIR-V or HLSL. [Interface](WGSL.doc.jsonl) |
| Compiler thread | `compiler-*.js` | Runs a compiler from another folder in a thread, for one GPU object on Direct3D 12. Experimental: no package option reaches it, and it does not use the shader cache on disk for WGSL |
| Fence | `driver-fence.js` | Holds back the queue work of a device for a moment and then runs it in order. For replacing the compiler of a running device, which is not possible yet: nothing raises a fence outside the tests |
| Shader cache | `shader-store*.js` | Keeps the compiler's results on disk for the next start |
| Drivers | `metal-*.js`, `vulkan-*.js`, `d3d12-*.js` | One native device each: memory, barriers, command encoding and completion. [Contract](DRIVER.doc.jsonl) |
| Native layer | `*-abi.*` | A Node-API addon per backend, which Node, Bun and Deno all load |
| C callers | `native-abi*`, `native-*-abi.*` | Lets a C program that uses `webgpu.h` run on this runtime: buffers and compute only |

Two rules hold it together. Nothing invalid reaches a driver, and nothing unsupported is hidden: it is a typed error that names
the thing.

## Shader cache

`provider.js` gives every adapter a store, and `wgsl-module.js` asks it before it compiles. An entry has all that one shader
module led to: its entry points and overrides, and for up to 16 stages the reflection and the generated code. With an entry the
WGSL is not even parsed, unless something is asked that the entry lacks, such as a new constant.

- **What it never does.** It never changes a result or a message. A shader with an error, a warning or an info is not stored, so
  its messages always come from the compiler. A damaged file, a full disk or a folder without write access means that the shader
  is compiled again. After the first failed write a process stops trying.
- **On Direct3D 12** the driver keeps the code that DXC made too, one entry for each stage. DXC is loaded only when some code is
  missing. An entry names the file of DXC and not its version, so another copy of it starts anew.
- **When it writes.** A second after the turn that made a pipeline, so that a first start does not wait for it, one file at a time on
  Node's threads. What is still waiting when the program ends is written then. Many programs call `process.exit()` as soon as they
  have their result. A signal within that second, or `terminate()` on a worker, loses what waits.
- **Names.** A file is named by a digest of the WGSL, the target, the features, the versions of the engine, and the source files of
  the compiler. `shader-store-identity.js` reads those files once per process. If one of them, or the folder, may have changed since
  the process loaded it, the process uses no cache: it could store old results under the new name. So there is none in the first
  start within ten seconds of an edit or an installation. A network drive whose clock is far behind could hide such a change.
- **A new source file** of the compiler must be named `wgsl-*.js`, and may import only others like it. A test checks that.
- **Folder and size.** Both are shared with the C runtime, and `shader-store-limit.js` cleans up by the same rules.
  [What they are](../c/native/README.md).

`DOE_SHADER_CACHE_DIR` names another folder, and an empty value switches the cache off, as the tests here do.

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

Without `--all`, any case that fails, warns or is skipped is an error. With it, the failed cases are compared with two lists, and
only two things are an error: a failure on neither list, and a file that did not finish.

| List | What it holds |
| --- | --- |
| [`outdated.json`](../c/integration/cts/outdated.json) | Cases where the suite itself is wrong. Both runtimes share it. |
| [`cts-expected.json`](tests/cts-expected.json) | Cases that a graphics driver or a host makes fail |

Each group has a reason, and a condition where it applies only to some machines. A listed case still counts as a failure in the
totals, never as a pass.

`--match <regex>` picks files. `--revision <commit>` runs another revision of the suite; the lists don't apply there, so every
failure is reported. `DOE_JS_CTS_WORKERS` and `DOE_JS_CTS_TIMEOUT_MS` set how many files run at once and how long one may take.

### Speed

```sh
DOE_WEBGPU_LIB=/absolute/libwebgpu_doe_c.so node tests/first-pipelines.js   # start-up, in new processes
npm run bench:runtimes                                                      # in packages/doe-gpu: a running app
```

Both take turns between the C and JavaScript runtimes, so that a busy machine slows both.

## Style

The code follows the package's [JavaScript style guide](../../packages/doe-gpu/STYLE.doc.jsonl).
