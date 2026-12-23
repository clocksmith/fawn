# Parallel JavaScript Doe core

Doe JS is an independent, opt-in WebGPU execution experiment. Doe C remains
the default provider and the comparison control. JavaScript owns command and
resource selection and submission order. The standalone Vulkan driver accepts
typed bindings and records draws. The JS WebGPU frontend compiles a subset of
vertex and fragment WGSL to SPIR-V and submits it through that driver.
Some descriptor conversion and range checks still live in the native bindings.
The full ABI boundary audit remains open.

The [acceptance ledger](acceptance/README.md) inventories the frontend, compiler, ABI and conformance obligations and records the evidence for each exercised host and backend.

## Core coverage

| Responsibility | Implemented in JavaScript | Remaining work |
| --- | --- | --- |
| 1. Command planning and recording | Buffer copies and clears, 2D RGBA8 transfers, single-color render pass load/clear/store/discard, compute passes, dispatch snapshots and one-shot command streams. Vulkan lowers a mixed stream to one native submit. The public Vulkan path records direct and GPU-validated indirect draws and replays single-color render bundles. Indexed indirect support depends on the host binding and adapter. | Remaining encoding and bundle compatibility rules, depth and multisample bundle replay, and queries. |
| 2. Shader and pipeline preparation | A typed WGSL subset with compute builtins, typed functions, vectors, local and workgroup arrays, pipeline overrides, and vertex-to-fragment interfaces. JavaScript emits MSL, SPIR-V and HLSL. Native compute pipeline creation for Metal, Vulkan and D3D12. D3D12 uses HLSL and an explicitly selected DXC finalizer. | Remaining WGSL operations, stage interfaces and feature gates, full specialization coverage, and independent DXIL emission. |
| 3. Validation | Buffer usage, ranges, ownership, explicit and automatic buffer binding layouts, compute pass state and submit-time validity. Scope filtering and invalid objects on supported operations. | WebIDL, adapter negotiation, full WebGPU validation, security boundary qualification and pinned CTS. |
| 4. Lifetime and mapping | Opaque buffer and texture identity, sampler retirement, queued-work retention, zero initialization, read and write mapping, mapped-at-creation and detached mapped ranges. | Complete texture and sampler families, external resources, canvas and surface ownership, cross-host lifecycle qualification. |
| 5. Queues, completion and errors | Queue ordering, asynchronous fence progress, deferred release, error scopes, uncaptured events and a device-loss promise on the scoped frontend. | All error/loss timelines, cancellation and shutdown races across hosts, real device loss and recovery. |
| 6. Backend execution | Metal shared buffers, blits and compute encoding. Vulkan buffer transfers, compute and graphics, including the public WGSL bundle and indirect draw fixtures measured on Radeon. D3D12 staging, copies, compute dispatch, transitions and fences, including nine measured Radeon and WARP compute kernels. | Physical qualification of new paths, full graphics and presentation, platform interop, native caller and Chromium integration. |

An app runs on this core through any `doe-gpu` entry with `DOE_WEBGPU_RUNTIME=js`.
`node runtime/js/build-host-library.js` builds the binding for this machine, which
is then found by itself. The lower-level entry is `doe-gpu/js`, where the caller
names the backend. Both resolve the local `@clocksmith/doe-gpu-js-core` companion. Bun uses the platform ABI library. Node Vulkan uses a
Node-API addon. Deno Vulkan uses its path-scoped FFI permission. The [buffer and Vulkan guide](BUFFER_COVERAGE.md) includes
runnable fixtures and pinned upstream test cases. The implementation follows
the package's [JavaScript style guide](../../packages/doe-gpu/STYLE.md).

### Evidence by route

* **Public Vulkan graphics.** On a physical AMD Radeon, Node replayed render bundles with GPU-generated indirect arguments and matched two independent 1,024-byte readbacks. [Windows hardware evidence](acceptance/observations.json)
  The [WGSL application](tests/webgpu-render.js) creates
  synchronous and asynchronous pipelines, sets viewport and scissor, draws and reads back.
  Node and Bun on SwiftShader each matched 1,024 expected bytes using a position-based
  fragment shader and again using an interpolated vertex output.
* **Standalone Vulkan graphics.** [The graphics comparison](vulkan-graphics-parity.js)
  runs JavaScript with prebuilt SPIR-V and Doe C with WGSL. It exercises direct,
  indexed and indirect draws. [The recorded run](https://github.com/clocksmith/fawn/commit/db82baef914e6c4e97ce0e16a3778afb894905b7)
  reports that both providers matched all 9,216 bytes of the independent CPU
  oracle on llvmpipe and Intel UHD (TGL GT2). General WGSL graphics compilation
  in JavaScript and unchanged-app Chromium integration remain open.
* **Vulkan software control.** Four WGSL kernels covered floating-point, signed and unsigned operations
  and a loop-based dot product on SwiftShader. The policy fixture checks
  A→B→rejected candidate→A on one device. The four runs issued 4, 1, 1 and 4
  native queue submissions. Each produced the same 16 words. The workload
  reused its three buffers and uploaded its input once.
* **Metal.** The historical physical buffer-copy control is described below.
  Apple’s offline compiler accepted generated MSL. On the current host the JS
  and C compute runs both failed during Metal compiler-service initialization,
  before dispatch.
* **D3D12.** Bun on a physical AMD Radeon checked six buffer frames totaling
  1,536 bytes. Both the Radeon and WARP then ran nine compute kernels twice.
  The uniform buffer case read back `[74, 134]` with deliberate nonzero padding
  between array elements. JavaScript emitted HLSL and Microsoft DXC produced
  the driver shader. [Physical and WARP observations](acceptance/observations.json)
* **CTS.** Node and Bun each passed 687 cases across 37 complete release-pinned
  suite files on SwiftShader. The full 681-file Bun sweep at `a77ebc98bc` passed every case in
  44 files, up from 23. [All results](acceptance/cts-bun-swiftshader.json) [Gate and reproduction](BUFFER_COVERAGE.md#release-pinned-buffer-cts).
* **Hosts.** Node, Bun and Deno ran the same four compute shaders and read back
  the same 1,024 texture bytes on SwiftShader. An unchanged native C consumer
  exercised 24 buffer-related ABI functions through the Node-hosted JS engine.
  An installed Electron main-process consumer checked 87 words on Linux Mesa Vulkan.
  The Electron renderer, remaining native ABI, Chromium and full CTS remain open.
  Software execution and cross-compilation do not establish physical parity.

## Reproduce the first matched physical control

On macOS arm64 with Bun, Node, the Apple SDK, and an explicitly selected Doe C
library plus its supported Node addon:

```sh
node runtime/js/buffer-core.test.js
stage="$(mktemp -d)"
clang -fno-objc-arc -Wall -Wextra -Werror -dynamiclib \
  -framework Metal -framework Foundation runtime/js/metal-abi.m \
  -o "$stage/libdoe_js_metal_abi.dylib"
DOE_JS_METAL_ABI="$stage/libdoe_js_metal_abi.dylib" bun runtime/js/metal-parity.js js
DOE_WEBGPU_LIB=/absolute/libwebgpu_doe_c.dylib node runtime/js/metal-parity.js c
```

Both arms check a 256-byte independent oracle containing two offset GPU copies
and untouched zero bytes. On the same Apple Silicon Mac, both returned SHA-256
`ceded48b914b212d108e8cc6fa6a5bb67d884161b4cbe87718e46fcff7b1a582`.
The C control library SHA-256 was
`902bc33ad2b9a922c3f07fc0f1d90730f1e3863da2f1010209e13099f05c17db`.
The negative lifecycle tests use an injected driver and make no hardware claim.
This is a correctness control for one operation family, not a speed claim.
