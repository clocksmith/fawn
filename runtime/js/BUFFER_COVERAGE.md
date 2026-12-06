# JavaScript buffer frontend

Import `requestRawDevice` from `./bun-metal.js` and supply `{ abiPath }` or
`DOE_JS_METAL_ABI`. This opens the independent Bun/Metal provider. Existing
package entry points retain their provider selection. The same buffer workload
can receive the returned device or a device from the Doe C provider.

```js
const source = device.createBuffer({ size: 16, usage: 0x0c });
const result = device.createBuffer({ size: 16, usage: 0x09 });
try {
  device.queue.writeBuffer(source, 0, new Uint32Array([1, 2, 3, 4]));
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(source, 0, result, 0, 16);
  device.queue.submit([encoder.finish()]);
  await result.mapAsync(1);
  try {
    const values = Array.from(new Uint32Array(result.getMappedRange()));
    console.log(values);
  } finally { result.unmap(); }
} finally {
  result.destroy();
  source.destroy();
  device.destroy();
}
```

## Inventory and upstream cases

The links pin the upstream source at revision
`f08551b0fc4d6cfa5ba582a0235b571aa363102d`, the inspected Fawn vendored
CTS checkout. These are references for local test design. The JS provider has
no upstream CTS pass ledger. The local frontend tests run with an injected
driver and cover the following behavior.

| Surface | Implemented and tested locally | Pinned upstream cases |
| --- | --- | --- |
| Buffer allocation | Logical sizes from zero through 64 MiB, mapped-at-creation alignment, buffer ownership, usage validation, destruction | [create: size, limit, usage](https://github.com/gpuweb/cts/blob/f08551b0fc4d6cfa5ba582a0235b571aa363102d/src/webgpu/api/validation/buffer/create.spec.ts) |
| Queue writes | Typed-array element offsets, DataView byte offsets, immediate snapshots and destination alignment | [writeBuffer: array_types, multiple_writes_at_different_offsets_and_sizes](https://github.com/gpuweb/cts/blob/f08551b0fc4d6cfa5ba582a0235b571aa363102d/src/webgpu/api/operation/queue/writeBuffer.spec.ts) |
| Buffer copies | Explicit and implicit sizes, ordered copies, untouched bytes and completed readback | [copyBufferToBuffer: single, copy_order](https://github.com/gpuweb/cts/blob/f08551b0fc4d6cfa5ba582a0235b571aa363102d/src/webgpu/api/operation/command_buffer/copyBufferToBuffer.spec.ts) |
| Submission | Multiple command buffers in order, duplicate/consumed recordings, and consumption on rejected submission | [submit: duplicate_buffers, submit_invalidates, invalid_submit_invalidates](https://github.com/gpuweb/cts/blob/f08551b0fc4d6cfa5ba582a0235b571aa363102d/src/webgpu/api/validation/queue/submit.spec.ts) |
| Mapping | Read, write and mapped-at-creation lifecycle, cancellation, subrange alignment and bounds, disjoint views, detachment on unmap, discarded read-view changes, committed write ranges | [mapping: state, offsetAndSizeAlignment, disjointRanges, unmap](https://github.com/gpuweb/cts/blob/f08551b0fc4d6cfa5ba582a0235b571aa363102d/src/webgpu/api/validation/buffer/mapping.spec.ts) |

The buffer slice accepts `MAP_READ`, `MAP_WRITE`, `COPY_SRC`, `COPY_DST`, and `STORAGE` in
the combinations validated by the core. Read mappings expose copied
ArrayBuffers. WebIDL coercions, transfer restrictions on a live mapped ArrayBuffer, browser adapter
discovery, and full device-loss recovery are open. The device implements
filtered error scopes, uncaptured errors and a loss promise. Consumers should await
`queue.onSubmittedWorkDone()` or `buffer.mapAsync()` for completion.

Run `node --test runtime/js/buffer-device.test.js` from the repository root.

## Vulkan transfer and compute control

`bun-vulkan.js` exports `requestRawDevice({ abiPath, adapterType })`. Specify
`software` for a Vulkan CPU device or `hardware` for a Vulkan integrated or
discrete GPU. The driver records the selected device name, type, IDs, Vulkan
versions and queue family in `device.adapterInfo`. It requires a Vulkan 1.1
compute queue and host-visible coherent memory. Software runs qualify only
the software path.

JavaScript owns device selection, allocations, compute layouts, descriptors,
barriers, command submission and fence completion. The C ABI translates
individual Vulkan calls and structs. The compute driver emits SPIR-V through
the independent WGSL subset compiler. It supports whole storage buffer
bindings, transfer and compute commands on one queue. Render passes,
textures, device-local staging and additional queues remain open.

With a Vulkan SDK, its loader and an explicit software ICD available, build
and exercise the native ABI from the Fawn root. The example uses Homebrew's
macOS arm64 include and library directories. For Linux, compile the same
file with `cc -fPIC -shared -std=c11 -Wall -Wextra -Werror` and link
`-lvulkan` against the host SDK.

```sh
stage="$(mktemp -d)"
cc -std=c11 -dynamiclib -Wall -Wextra -Werror -I/opt/homebrew/include \
  -L/opt/homebrew/lib -Wl,-rpath,/opt/homebrew/lib runtime/js/vulkan-abi.c \
  -lvulkan -o "$stage/libdoe_js_vk.dylib"
export DOE_JS_VULKAN_ABI="$stage/libdoe_js_vk.dylib"
export VK_DRIVER_FILES=/absolute/path/to/vk_swiftshader_icd.json
bun runtime/js/compute-parity.js vulkan-software
bun runtime/js/vulkan-order.js software
```

The SwiftShader CPU control reproduced the 256-byte Metal buffer oracle hash
`ceded48b914b212d108e8cc6fa6a5bb67d884161b4cbe87718e46fcff7b1a582`.
The three shared `f32`, `u32`, and `i32` compute workloads matched their
independent byte oracles. Two additional dispatches with sparse descriptor
groups, ordered across submissions and followed by a GPU copy, returned
`[4, 13, 22, 31, 40]`. Hardware-mode selection rejected this CPU-only ICD.
