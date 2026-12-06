# Parallel JavaScript Doe core

This is an independent, opt-in execution experiment, not another browser
wrapper. Keep the existing C provider as the control and default. The JavaScript
candidate does not call Doe C to implement behavior. Thin platform bindings
translate calling conventions and invoke operating-system or driver entry
points; they do not own WebGPU policy, validation, resource state, or scheduling.

## Core coverage

| Core responsibility | JavaScript candidate today | Open parity work |
| --- | --- | --- |
| 1. Command planning and recording | Device-bound buffer-copy recordings and ordered batches | Compute, render, queries, barriers, and equivalent command semantics |
| 2. Shader and pipeline preparation | None | Independent WGSL frontend/IR/emission and pipeline preparation on each backend |
| 3. Resource and command validation | Usage, ownership, alignment, bounds, recording state and submit-time revalidation | Full descriptors, features, limits, binding rules, and WebGPU error scopes |
| 4. Resource lifetime and mapping | Shared Metal buffers, zero initialization, explicit release and copied readback | Textures, samplers, mapped ranges, imports, asynchronous leases, and loss |
| 5. Submission and completion | Synchronous ordered Metal blit submission and completion check | Nonblocking queue progress, callbacks, cancellation, and device loss |
| 6. Platform backends | Metal buffer allocation, CPU access and GPU blits via ABI-only Objective-C | Full Metal, Vulkan, and D3D12 execution and their platform interop |

`buffer-core.js` owns buffer handles and the command lifecycle.
`metal-buffer-driver.js` owns the native call sequence and verifies completion.
`metal-abi.m` translates individual calls; it does not load Doe C or orchestrate
a workload. No default selector, browser integration, or package export changes.

Grow coverage with shared, independently checked fixtures that exercise the
same behavior through both providers. Every route must identify its actual
provider and backend; unsupported cases stay unsupported, never delegated to C
in the JS arm. Include repeated use, invalid operations, lifetime and completion
in parity, not only shader outputs. A parity entry means a recorded positive and
negative result at the stated scope, not whole-WebGPU or whole-platform parity.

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
