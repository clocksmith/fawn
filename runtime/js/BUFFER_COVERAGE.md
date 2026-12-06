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
CTS checkout. The local frontend tests use an injected driver. The complete
upstream `webgpu:api,validation,buffer,mapping:*` selection also ran on the
SwiftShader Vulkan CPU adapter. All 35 cases passed on Bun 1.3.10 and on
Node 22.20.0, with zero warnings, failures or skips in either run. Node used
TypeScript 6.0.2 to transpile the original CTS source. The table maps local
checks to upstream cases.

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
the independent WGSL subset compiler. Compute bindings may select an aligned storage or uniform buffer range. The
driver binds that range directly and preserves prefix and suffix bytes. Transfer
and compute commands execute in queue order. Node, Bun and Deno
can also record single-color render passes on graphics-capable Vulkan queues.
[Render-pass readback and C control](acceptance/README.md)

Run `tests/compute-binding-ranges.js vulkan-software` from `runtime/js` with Node
or Bun to check partial storage and uniform bindings, runtime array length,
disjoint writes and untouched bytes. The same fixture accepts `d3d12-warp` or
`d3d12-hardware`. D3D12 rejects an interior uniform range when rounding the
constant buffer view to 256 bytes would expose data beyond the selected range.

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

## Node Vulkan transport

On Node, the same provider entry selects a Vulkan-specific Node-API addon.
`requestRawDevice({ backend: 'vulkan', adapterType: 'software', abiPath })`
expects the absolute path of a compiled `.node` file. The environment
default is `DOE_JS_VULKAN_NODE_ABI`. Adapter selection, WGSL lowering,
memory-type choice, ordering, resource lifetime and fence polling use the
same JavaScript driver as Bun. The addon checks typed-array lengths, handle
ownership and mapped ranges. Readback copies into ordinary JS storage.

The public JavaScript render pass accepts GPU-produced indirect draw buffers. A compute
pass checks the first instance and the bound vertex, instance, or index ranges before
the driver reads the argument block. The Node addon enables indexed indirect draws on
devices offering `VK_EXT_robustness2` with `robustBufferAccess2`. It checks the device
feature again at the native entry point. Node on Mesa llvmpipe and Bun on SwiftShader
each matched a 1,024-byte pixel and padding oracle with `webgpu-render.js --indexed-indirect`.
On SwiftShader without robustness2, the Node control uses `--expect-no-indexed-indirect`
to check the rejection and still exercises ordinary indirect draws.

On Windows, Node 22.23.4 ran `tests/webgpu-render.js --hardware --bundled
--indexed-indirect` on a physical AMD Radeon (PCI `1002:1681`, driver
`32.0.21030.2001`). Both the position-based and `--interpolated` fixtures matched
all 1,024 expected bytes, including untouched padding. Both retained their output
after the submitted resources were destroyed. At readback, the 54 loaded modules
included the Node binding, Vulkan loader and AMD driver. The observation lists
module names, provider and ABI identities, and both output hashes for integrated
revision `a77ebc98bc`. [Hardware evidence](acceptance/observations.json)

With the macOS Vulkan SDK and the headers matching the Node executable,
build the addon alongside the existing C shim from the Fawn root.

```sh
stage="$(mktemp -d)"
node_headers="$(node -p "require('node:path').resolve(require('node:path').dirname(process.execPath), '../include/node')")"
clang -std=c11 -fPIC -Wall -Wextra -Werror -I/opt/homebrew/include \
  -c runtime/js/vulkan-abi.c -o "$stage/vulkan-abi.o"
clang++ -std=c++17 -bundle -undefined dynamic_lookup -Wall -Wextra -Werror \
  -I"$node_headers" -I/opt/homebrew/include runtime/js/node-vulkan-abi.cpp \
  "$stage/vulkan-abi.o" -L/opt/homebrew/lib -Wl,-rpath,/opt/homebrew/lib \
  -lvulkan -o "$stage/doe_vulkan.node"
export DOE_JS_VULKAN_NODE_ABI="$stage/doe_vulkan.node"
export VK_DRIVER_FILES=/absolute/path/to/vk_swiftshader_icd.json
node --test runtime/js/node-vulkan-abi.test.js
node runtime/js/compute-parity.js vulkan-software
node runtime/js/vulkan-order.js software
```

Node 22.20.0 and Bun 1.3.10 returned identical bytes for the three compute
kernels, the 256-byte copy check and the chained sparse-group dispatch on
the same SwiftShader software adapter. Each executable loaded its own
transport. Electron main also ran the installed compute fixture on Linux Mesa Vulkan.
Physical Vulkan and Electron renderer qualification remain open.

## D3D12 compute

In an x64 Windows developer shell, use the DXC headers and the matching x64
`dxcompiler.dll` and `dxil.dll` from the same Microsoft DXC release. Build
the shim in a scratch directory with `cl /std:c++17 /O2 /LD`, add the DXC
include directory and link `d3d12.lib` and `dxgi.lib`. The Windows job pins the
package and supplies the full build command. [Windows WARP gate](../../.github/workflows/doe-js-core.yml).

From the repository root in PowerShell:

```powershell
$env:DOE_JS_D3D12_ABI = 'C:\path\to\doe_js_d3d12.dll'
$env:DOE_JS_DXC_DLL = 'C:\path\to\x64\dxcompiler.dll'
bun runtime/js/compute-parity.js d3d12-warp
```

The JS compiler emits HLSL with reflected register spaces. The DXC COM
finalizer returns DXIL for a shader-model 6.0 compute PSO. Each test dispatches,
copies to staging, waits on a D3D12 fence, and checks every returned byte
against predetermined floating-point, unsigned or signed results. The
`d3d12-hardware` option selects hardware explicitly. On Windows, two runs on an
AMD Radeon integrated GPU (PCI `1002:1681`) returned the same eight compute
digests and the same 1,536 buffer bytes. Both recorded the JS ABI, DXC and DXIL
library hashes at readback. [Physical results](acceptance/observations.json)

For an independent numerical check of the HLSL on a Node Vulkan host, use
the Node-API bridge and software ICD from the previous section. Install
glslang and SPIRV-Tools, set `DOE_JS_GLSLANG` if the executable has a
different name from `glslangValidator`, and run:

```sh
node runtime/js/compute-parity.js hlsl-vulkan-software
```

This control uses the same kernels and expected bytes. Its finalizer is
glslang and its execution API is Vulkan.

## WGSL draws through the public Vulkan frontend

A graphics-capable Vulkan device supports `createRenderPipeline` and
`createRenderPipelineAsync` for one single-sampled `rgba8unorm`, `bgra8unorm` or `rgba32float` target, an
automatic or empty layout and vertex/fragment shaders within the JS compiler
profile. The encoder records `setPipeline`, `setVertexBuffer`, `setIndexBuffer`,
`draw`, `drawIndexed` and `drawIndirect`. Bun Vulkan also supports `drawIndexedIndirect`
with GPU-checked argument and index ranges. Shader resources, depth, multisampling and the other
standalone Vulkan draw features still require public frontend integration.

With the Vulkan environment above, run
`bun runtime/js/tests/webgpu-render.js` or `node runtime/js/tests/webgpu-render.js`.
The unchanged WebGPU workload uses a mixed shader module, selects each stage,
draws with both pipeline creation paths, changes viewport and scissor state,
and checks all 1,024 bytes of readback
including untouched padding. Its negative controls exercise missing vertex
attributes, a missing vertex buffer and invalid stage selection. Append
`--interpolated` to exercise a vertex output structure linked to a fragment
input structure. On Bun, add `--indexed-indirect` to also check a GPU-generated
index offset and the rejection of an overlong index range. Both indirect fixtures
check readback after destroying the submitted draw buffers. The pinned dynamic-state validation suite covers viewport,
scissor, blend constant and stencil reference.

## Color texture transfers

Bun/Metal exposes single-mip, single-layer `rgba8unorm` 2D textures up to
4096 × 4096. The public Vulkan frontend also supports uncompressed 4-, 8- and
16-byte color texels, 1D and 3D textures, 2D arrays, mip subresources and
same-format views. The JS provider limits each texture's texel storage to 64 MiB.
Queue uploads and encoder transfers preserve mip, origin, padded rows and image
stride. Vulkan rendering currently accepts one mip and one layer for the three
color formats above. Use `--format=bgra8unorm` or `--format=rgba32float` with
the public draw fixture to check channel order, component width and row padding. Both backends create
samplers with address modes, minification, magnification and mipmap filters,
LOD clamps, comparisons and implementation-clamped anisotropy. The implemented operations are `createTexture`, `createView`,
`createSampler`, `queue.writeTexture`, `copyBufferToTexture` and
`copyTextureToBuffer`. `copyTextureToTexture` copies between compatible color
subresources through a queue-ordered GPU transfer buffer. A submission reuses
one buffer sized for its largest copy and releases it at completion. Texture usage accepts copy source (1), copy destination
(2) and texture binding (4). Node, Bun and Deno Vulkan also accept render attachment
(16) on graphics-capable queues. One `rgba8unorm` color attachment supports
clear, load, store and discard. See the public WGSL draw scope above. Sampling, additional
formats and D3D12 textures remain open.

The fixture uploads a three-by-two region into a five-by-three texture, sets the last pixel in the first row using a separate encoded copy, and reads all pixels
into a sentinel-filled buffer. It compares all 1024 bytes, including zeroed
untouched texels and unchanged row padding. The texture and upload buffer are
destroyed before readback completes, exercising queued resource retention.

With the corresponding ABI and ICD variables from the Vulkan build instructions:

```sh
bun runtime/js/texture-parity.js vulkan software
node runtime/js/texture-parity.js vulkan software
node --test runtime/js/texture-device.test.js
```

Both hosts selected SwiftShader (vendor 6880, device 49374) on this Mac and
returned `0378230c18cbeec73ae915c3511e192302cd2b7977c8d7ecf32d3acb44850195`.
The Vulkan subresource test runs with `bun runtime/js/tests/texture-subresources.js software`
or `node runtime/js/tests/texture-subresources.js software`. It checks 2,048 bytes
including untouched texels and padding in mip level one of a 2D array and a 3D
texture. A strict Apple SDK build of the Metal shim succeeded. The Metal fixture
(`bun runtime/js/texture-parity.js metal`) exited with SIGABRT on the current
host. Physical Metal texture parity and hardware Vulkan texture parity remain
unverified.

### Running the mapping CTS on Node

Use the upstream `tools/run_node` when the checkout has its declared Node
dependencies. When only TypeScript is available, the optional
`tests/cts-node-register.cjs` loader resolves the checkout's relative
`.js` imports to their TypeScript sources and transpiles them as loaded.
The command below runs upstream's original CLI and expectations. Set
`CTS_TYPESCRIPT` to the absolute compiler module path if the CTS checkout
has no installed `typescript` package.

```sh
provider="$PWD/runtime/js/tests/cts-provider.js"
loader="$PWD/runtime/js/tests/cts-node-register.cjs"
cd bench/vendor/dawn/third_party/webgpu-cts
node -r "$loader" src/common/runtime/cmdline.ts --gpu-provider "$provider" \
  --gpu-provider-flag adapterType=software 'webgpu:api,validation,buffer,mapping:*'
```

## Release-pinned buffer CTS

The [release CTS revision](https://github.com/gpuweb/cts/tree/09fdb847d90d0b5bfe57068ce2eb9283cb77fc7f)
supplies an independent oracle. The runner checks the upstream source tree,
runs 37 complete suite files in separate processes and fails on any failure,
warning, skip or empty result. A Vulkan software adapter on macOS passed all
687 cases on each host, covering adapter selection and identity, buffers, queues,
samplers, error scopes, basic command buffers, dynamic render state and WGSL
override specialization in compute and render pipelines.

```sh
node runtime/js/tests/run-cts.mjs /absolute/release-cts bun software
node runtime/js/tests/run-cts.mjs /absolute/release-cts node software
```

Append `--all` to run every suite file in the release inventory. Redirect stdout to
a JSON file. The command returns a nonzero status if any suite fails, skips
cases, emits warnings, times out, or exits without a complete summary.
`DOE_JS_CTS_WORKERS` and `DOE_JS_CTS_TIMEOUT_MS` set parallelism and each
suite's time limit. Defaults are three workers and 30 seconds. The report
includes these settings, the host and adapter identity and the ABI library hash.

Deno uses the same Vulkan ABI library as Bun. The Deno host copies mapped data
through the library so the fixture can grant FFI access to that file alone.

```sh
deno run --no-config --no-npm --allow-read=runtime/js --allow-env=DOE_JS_VULKAN_ABI \
  --allow-ffi="$DOE_JS_VULKAN_ABI" runtime/js/compute-parity.js vulkan-software
```

## Native C caller

The in-process Node host executes the unchanged
`runtime/c/native/tests/readback_placement.c` against
`runtime/vendor/webgpu-headers/webgpu.h`. The compiler renames its `main`
symbol for the Node host. Its native assertions, ABI declarations, expected
bytes and operations are unchanged. The consumer object references 24 public
`wgpu*` symbols. A test-only shim marshals their arguments over a private
socketpair to the JavaScript provider on the same process's event loop.

The native caller checked zero initialization, an offset GPU copy after early
release of its source, zero prefix and suffix, mapped-at-creation writes and
asynchronous readback through its own callback and wait. Node 22.20.0 on
macOS arm64 submitted one GPU command and returned four mapped ranges from
the SwiftShader CPU adapter. C caller SHA-256 is
`d0d0a3c2ba427a6042f84cf44b7aaf3476fe408b390493dadb237e435c5c77f6`.
The pinned header SHA-256 is
`0314dc40d4641dfe9638ae82071926c0a4136a4bf525c54098b58be345e9b4ed`.

With the same `DOE_JS_VULKAN_NODE_ABI` and `VK_DRIVER_FILES` used for the
Node software control, run `bash runtime/js/tests/c-consumer/run.sh`.
The host compiles the fixture and shim in a temporary directory. The scope
is one native main hosted by Node, CPU Vulkan, one queue, a single pending
wait-only map future and at most 64 KiB per transfer. A general-purpose
standalone C provider, dynamic procedure lookup, arbitrary descriptor
chains, compute and render pipelines, textures, multiple-device concurrency
and remaining callback modes require separate implementations and tests.
