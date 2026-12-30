# Driver contract

One WebGPU frontend drives every backend. The frontend owns the WebGPU API: argument conversion, all
validation, error scopes, object state, and the order of work. A driver owns one native device: memory,
native objects, barriers, native command recording, and completion. This file lists every call the frontend
makes. [`driver-contract.js`](driver-contract.js) holds the opcodes, error codes and the checks both sides
import. `checkAdapter` and `checkDriver` run once per adapter and device.

The rule that shapes everything else: **nothing invalid reaches a driver.** Sizes, offsets, usages, formats,
limits, features, object state and usage conflicts have been checked. A driver does not repeat those checks.
It throws only for what the frontend cannot know: allocation failure, a native error, a lost device, or
something this backend cannot do yet (`DOE_JS_UNSUPPORTED`, with a message that names the thing).

## Host module

`provider.js` selects one host module from the backend and the JavaScript host. It exports:

```js
openAdapter(options) // -> adapter, null when no matching adapter exists, or a promise of either
```

`options` holds `adapterType`, `powerPreference` and `abiPath`, as `createGPU` settled them.

| Adapter member | Meaning |
| --- | --- |
| `info` | `{ backend, adapterType: 'software' \| 'hardware', vendor, architecture, device, description, subgroupMinSize, subgroupMaxSize }`. Extra fields are allowed. |
| `features` | Array of WebGPU feature names the backend really implements. |
| `limits` | Plain object with every WebGPU limit name, each at least as good as the WebGPU default. |
| `openDevice({ features, limits, onLost })` | Returns a driver, or a promise of one. `features` is a `Set` and `limits` a full object, both already checked against the adapter. Called at most once. |
| `close()` | Called once if no device was opened. After `openDevice` succeeds, the driver owns the native library and instance. |

`onLost(message, cause)` reports device loss. Call it at most once, from any driver call or from a completion.
A submission that the driver cannot record or submit, for no fault of the application, loses the device: the commands
are gone, so later results would be wrong. `cause` is then the error of that submission, which the application gets
before the loss. Accepted work still ends, and `close()` waits for it.
After that the frontend only calls `destroy*`, `release*` and `close`.

An adapter may also have a `shaderStore`, which keeps the compiler's results for the next start. `provider.js` sets it. Only the
Direct3D 12 driver uses it itself, for the code that DXC makes.

## Rules for every driver call

* **Synchronous.** Methods return their result directly. Only `mapBuffer`, `onSubmittedWorkDone`, `close` and the
  optional `…Async` methods return promises.
* **Errors.** Throw `DriverError(DRIVER_ERROR.X, message)`. Any other exception counts as internal. A failed create
  call must leave nothing behind. A throw from `submit`, `writeBuffer` or `writeTexture` must not leave half the work
  recorded. `X` decides what the app gets:

  | `X` | Becomes |
  | --- | --- |
  | `VALIDATION` | `GPUValidationError` |
  | `OUT_OF_MEMORY` | `GPUOutOfMemoryError` |
  | `INTERNAL`, `UNSUPPORTED` | `GPUInternalError`; `UNSUPPORTED` says that this driver cannot do it yet |
  | `DEVICE_LOST` | device loss, as after `onLost` |

* **Descriptors are complete.** Every default is filled in. Absent optional parts are `null`, not `undefined`.
  Enum values are the WebGPU strings. Sizes and offsets are JavaScript numbers.
* **Descriptors are borrowed.** Read or copy them during the call. The frontend may reuse them.
* **Byte arguments are borrowed.** `bytes` and `source` arguments are `Uint8Array` views of the app's memory. Copy
  them before returning. They are never views of a `SharedArrayBuffer`.
* **Handles are opaque.** A create call returns any object. The frontend stores it and passes it back.
* **Labels** are debug names. A driver may ignore them.

### Ownership

The frontend calls the matching `destroy*` or `release*` exactly once per object and never passes the object again.
It may do so while submitted work still uses the object: the driver must keep native memory alive until that work
completes. Objects are released in **any order**. A layout can go before the pipeline or bind group made from it, and
a texture before its views. Keep plain JavaScript references for what a child needs from its parent.
A driver leaves out `releaseBindGroupLayout`, `releasePipelineLayout` or `releaseBindGroup` when that object holds
nothing native. An object without a release costs less memory: garbage collection can take it early.
`close()` frees everything still alive.

### Ordering

Queue calls (`writeBuffer`, `writeTexture`, `submit`) take effect in call order. Each command sees the results of all
earlier commands, in the same submission or before it. The driver inserts whatever barriers and layout
transitions its API needs.

### Contents start at zero

Buffers and textures read as zero until written. This includes mips and layers that a copy or a pass only partly
covered, and attachments whose store operation was `discard`. Clearing lazily, right before first use, is allowed.

## Traits

`driver.name` is the backend name. `driver.traits` is an object with:

| Trait | Meaning |
| --- | --- |
| `timestampPeriod` | Nanoseconds per timestamp tick. When it is not 1, the frontend appends a compute pass after `RESOLVE_QUERY_SET` that converts the values. |
| `checksIndirectDispatch` | `true` when an indirect dispatch above `maxComputeWorkgroupsPerDimension` already does nothing. |
| `checksIndirectDraw` | `true` when out-of-range index reads in an indirect indexed draw are already safe, and a nonzero `firstInstance` without the `indirect-first-instance` feature already draws nothing. |

`driver.wgslTarget` is optional: the target object from `wgsl.js` that the driver generates code for, such as
`MSL_TARGET`. The frontend makes every shader module with it. Without it, reflection prepares the module for SPIR-V, and
a driver for another language makes the compiler do that work twice.

When a check trait is `false`, the frontend inserts its own compute pass and hands the driver a checked copy of the
arguments. For that it adds usages to buffers: `usage` in `createBuffer` can contain `STORAGE` for a buffer that
the app created with only `INDIRECT` or `QUERY_RESOLVE`.

## Buffers

| Method | Contract |
| --- | --- |
| `createBuffer({ label, size, usage, mappedAtCreation })` | `size` can be zero. `mappedAtCreation` means `writeMapped` or `writeBuffer` follows at once. Throw `OUT_OF_MEMORY` when allocation fails. |
| `destroyBuffer(buffer)` | See Ownership. |
| `createRange(size)` | Optional, with `releaseRange`. An `ArrayBuffer` of zeros for a very large mapped range, or `null`. It is memory of its own, and stays valid wherever the app moves it. |
| `releaseRange(range)` | Detach such a range and give its memory back to the system at once. `false`, and nothing done, for any other `ArrayBuffer`. Both also work after `close()`. |
| `mapBuffer(buffer, mode, offset, size)` | Promise. `mode` is 1 (read) or 2 (write). Resolves when all earlier queue work that uses the buffer has completed and its writes are visible to `readMapped`. Rejects only when the device is lost. |
| `readMapped(buffer, offset, target)` | Fill the `Uint8Array` `target` from the mapped buffer. |
| `writeMapped(buffer, offset, source)` | Write bytes into a mapped buffer, or into a new `mappedAtCreation` buffer that has `MAP_READ` or `MAP_WRITE`. |
| `unmapBuffer(buffer)` | Ends the mapping. Later queue work sees the written bytes. Also called for a mapping the app cancelled after `mapBuffer` resolved. |
| `writeBuffer(buffer, offset, bytes)` | Queue-ordered write. `offset` and length are multiples of four. The frontend also uses it for `mappedAtCreation` contents of buffers without a map usage, so `COPY_DST` may be missing from `usage`. |

The extra copy per mapping is deliberate: a range over live device memory would let writes to a `READ` mapping change
the buffer, and a range moved to another owner would outlive its memory. Do not hand out device memory instead.

The frontend gives the app its own `ArrayBuffer`s for mapped ranges and moves the bytes with `readMapped` and
`writeMapped`. A driver never detaches anything.

## Textures, views and samplers

| Method | Contract |
| --- | --- |
| `createTexture({ label, dimension, format, width, height, depthOrArrayLayers, mipLevelCount, sampleCount, usage, viewFormats })` | `viewFormats` is an array of the other formats views may use. `usage` can contain `TRANSIENT_ATTACHMENT` (0x20). |
| `destroyTexture(texture)` | See Ownership. |
| `createTextureView(texture, { label, format, dimension, aspect, usage, baseMipLevel, mipLevelCount, baseArrayLayer, arrayLayerCount, swizzle })` | `aspect` is `all`, `depth-only` or `stencil-only`. `swizzle` is four letters, `rgba` by default. |
| `releaseTextureView(view)` | See Ownership. |
| `createSampler({ label, addressModeU, addressModeV, addressModeW, magFilter, minFilter, mipmapFilter, lodMinClamp, lodMaxClamp, compare, maxAnisotropy })` | `compare` is `null` for a non-comparison sampler. Clamp anisotropy to what the device can do. |
| `releaseSampler(sampler)` | See Ownership. |

## Bindings

`createBindGroupLayout({ label, entries })`. Entries are sorted by `binding`. Every entry has `binding`,
`visibility` (1 vertex, 2 fragment, 4 compute) and `kind`, plus:

| `kind` | Fields |
| --- | --- |
| `buffer` | `type` (`uniform`, `storage`, `read-only-storage`), `hasDynamicOffset`, `minBindingSize` |
| `sampler` | `type` (`filtering`, `non-filtering`, `comparison`) |
| `texture` | `sampleType`, `viewDimension`, `multisampled` |
| `storage-texture` | `access` (`write-only`, `read-only`, `read-write`), `format`, `viewDimension` |

A driver never sees an external texture: the frontend lowers it to a filterable float `texture`.

`createPipelineLayout({ label, bindGroupLayouts, immediateSize })`. `bindGroupLayouts` is an array of driver
layouts, with `null` for unused slots. `immediateSize` is in bytes.

`createBindGroup({ label, layout, entries })`. `entries` is parallel to the layout's sorted entries. Each is
`{ binding, buffer, offset, size, sampler, view }` with `null` in the fields its kind does not use. `size` is resolved
and never zero. Uniform and storage offsets are multiples of the device's alignment limits. A storage `size` is a
multiple of four. A bind group can hold a buffer or texture that the app destroys later. The frontend then rejects
the submission, so the driver never uses that group again.

Two layouts with equal entries are interchangeable. The driver must accept a bind group made from one with a
pipeline layout made from the other.

Reads and writes through a binding stay inside its `offset`/`size` range, or touch other bytes of the same buffer.
They must never reach other memory. Use the compiler's bounds checks unless the hardware guarantees this.
`arrayLength()` comes from the bound `size`.

## Shader stages and pipelines

A stage is `{ stage, module, entryPoint, constants, reflection, wgslCompiler }`. [`WGSL.md`](WGSL.md) describes the compiler.

* `stage` is `vertex`, `fragment` or `compute`.
* `module` is what `createWGSLModule` returned. It is always valid. Hand the whole stage to the backend's generator:
  `generateSPIRV(module, stage)`, `generateMSL(module, stage, { slot })` or `generateHLSL(module, stage)`. A driver may
  cache by the identity of `module`.
* `wgslCompiler` is the compiler that made `module`, and the only one that can use it. It is optional. The D3D12 driver calls its
  `generateHLSL(module, stage, options)` if it has one. The other drivers support only the compiler of the process.
* `entryPoint` is always a resolved name.
* `constants` is an object without a prototype, keyed by override name or by the decimal override id.
* `reflection` is what `reflectWGSL` returned: workgroup size, bindings, inputs and outputs after override
  evaluation. Bindings of kind `external-texture` are `texture` entries in the driver's layout.

### Where resources live in the generated code

**Vulkan.** Descriptor set = group, binding = binding. Immediates are the push constant block at offset 0.

**Metal.** Buffers, textures and samplers have separate tables, and each shader stage has its own set of tables. The
driver supplies `slot(group, binding)` to the generator. For one stage, walk the groups of the pipeline layout and
their sorted entries, skip entries whose `visibility` does not include that stage, and count each kind from zero.
Count per stage, not once for the whole layout: WebGPU limits resources per stage, so a valid layout can hold 24
uniform buffers or 32 samplers across two stages, more than one Metal table has room for.

| Metal buffer slot | Use |
| --- | --- |
| 0 to 21 | Bind group buffers: at most 12 uniform and 10 storage buffers per stage. |
| 29 down to 22 | Vertex buffer `i` at `29 - i`. |
| 30 | `constant uint *`: the bound byte size of each buffer, indexed by its buffer slot in that stage. The immediates start at byte 128. |

The uniform, storage and vertex buffers of one stage must stay within 30 slots.

Where a group starts depends on the groups before it in the pipeline's layout. A group that stays set while another
pipeline uses its slots must be bound again.

**D3D12.** Register = binding, space = group. Hidden constants use space 7: `b0` the workgroup count, `b1` the first
vertex and first instance, `b3` immediates. `maxBindGroups` must therefore stay at 7 or less.

### Creating pipelines

| Method | Contract |
| --- | --- |
| `createComputePipeline({ label, layout, compute })` | `compute` is a stage. |
| `createRenderPipeline({ label, layout, vertex, primitive, depthStencil, multisample, fragment })` | See below. |
| `createComputePipelineAsync`, `createRenderPipelineAsync` | Optional. Same argument, returns a promise. Without them the frontend calls the synchronous method from a later task. The native drivers compile on other threads, see `native-jobs.js`. |
| `releaseComputePipeline(pipeline)`, `releaseRenderPipeline(pipeline)` | See Ownership. |

```js
vertex:       { stage /* the object above */, buffers: [{ arrayStride, stepMode, attributes: [{ format, offset, shaderLocation }] } | null] }
primitive:    { topology, stripIndexFormat /* or null */, frontFace, cullMode, unclippedDepth }
depthStencil: null | { format, depthWriteEnabled, depthCompare, stencilFront, stencilBack, stencilReadMask,
                       stencilWriteMask, depthBias, depthBiasSlopeScale, depthBiasClamp }
              // stencilFront, stencilBack: { compare, failOp, depthFailOp, passOp }
multisample:  { count, mask, alphaToCoverageEnabled }
fragment:     null | { stage, targets: [{ format, writeMask, blend: null | { color, alpha } } | null] }
              // color, alpha: { operation, srcFactor, dstFactor }
```

`depthWriteEnabled` is a boolean and `depthCompare` a string even when the format has no depth aspect; they are then
`false` and `always`. A color target the fragment shader does not write has `writeMask: 0`. The layout may contain
bindings the shader does not use.

## Queries

`createQuerySet({ label, type, count })` with `type` `occlusion` or `timestamp` and `count` at least 1, and
`destroyQuerySet(querySet)`.
A query that was never written resolves to zero. Occlusion results are zero or any nonzero number.

## Queue

| Method | Contract |
| --- | --- |
| `writeBuffer(buffer, offset, bytes)` | See Buffers. |
| `writeTexture(destination, bytes, { offset, bytesPerRow, rowsPerImage })` | `destination` is a texture region without the buffer fields (see `copy` below). `offset` is any byte offset into `bytes`. |
| `submit(commandBuffers)` | Array of `{ label, commands, items }`. Run them in order. `items` counts the dispatches and draws. While the GPU is busy a driver may hold the work back, but only until something waits for it or the turn of the program ends. If the work cannot run after that, the driver reports it with `onLost`. |
| `onSubmittedWorkDone()` | Promise. Resolves when all queue work issued before the call has completed. Rejects only when the device is lost. |
| `close()` | Promise. Waits for the GPU, then frees everything. The last call. |
| `releaseRenderBundle(bundle)` | Optional. See `EXECUTE_BUNDLE`. |
| `recordCommands(commandBuffers)` | Optional, with the next two. Compile the commands once for many runs, and return an opaque recording. Throw `UNSUPPORTED` for commands it cannot compile that way; never fall back to encoding them again. |
| `submitRecording(recording)` | Run it in queue order, like `submit`. An earlier run may still be pending. The frontend has checked the resources again. |
| `releaseRecording(recording)` | See Ownership. Runs already submitted still complete. |
| `diagnostics()` | Optional. Counters for tests. |

Completion promises (`mapBuffer`, `onSubmittedWorkDone`) resolve in the order their work completes. Those that wait
for the same work resolve in the order they were requested.

### Behind a fence

A device whose adapter has `isSwitchable: true` calls its driver through `driver-fence.js`. No adapter sets it yet. While the
fence is up, `submit*`, `writeBuffer`, `writeTexture`, `unmapBuffer`, `destroy*`, `release*`, `mapBuffer`,
`onSubmittedWorkDone` and the asynchronous pipelines wait in the fence. All other calls still arrive at once. A driver needs
no code for this, but it sees these differences:

* Objects can arrive that belong to queue work which comes later.
* The held calls arrive together, in the order of the application. An error goes to the error scopes that were open at the
  application's call.
* When the application was told that a submission is taken (`submitRecorded`, `submitRecording`), the driver can no longer refuse
  it: any error then loses the device. A scope that the application popped before gets the error first. A scope that is still
  open gives `null`, like all scopes after a loss. The message of the loss has the reason in both cases.
* After a loss the held calls never arrive, `destroy*` and `release*` included. `close()` frees those objects.

## Commands

`commands` is one flat array: an opcode from `COMMAND`, its operands, the next opcode. There is no object per command.
`commandLength(commands, i)` gives the length of the command at `i`. The array and the objects in it are borrowed
until `submit` returns, except bundles, which stay unchanged for their whole life.

```js
for (let i = 0; i < commands.length;) {
  switch (commands[i]) {
  case DISPATCH: dispatch(commands[i + 1], commands[i + 2], commands[i + 3]); i += 4; break;
  // …
  }
}
```

### Outside passes

| Command | Operands |
| --- | --- |
| `CLEAR_BUFFER` | `buffer, offset, size` |
| `COPY_BUFFER_TO_BUFFER` | `source, sourceOffset, destination, destinationOffset, size`. The buffers differ. |
| `COPY_BUFFER_TO_TEXTURE`, `COPY_TEXTURE_TO_BUFFER` | `copy` = `{ texture, mipLevel, aspect, x, y, z, width, height, depth, buffer, offset, bytesPerRow, rowsPerImage }` |
| `COPY_TEXTURE_TO_TEXTURE` | `copy` = `{ source, destination, width, height, depth }`, both sides `{ texture, mipLevel, aspect, x, y, z }` |
| `RESOLVE_QUERY_SET` | `querySet, firstQuery, queryCount, destination, destinationOffset`. Writes one 64-bit value per query, timestamps in ticks. |

`x`, `y`, `width` and `height` are texels. `z` and `depth` count array layers, or slices of a 3D texture.
`rowsPerImage` counts rows of blocks. `bytesPerRow` and `rowsPerImage` are always set. In buffer copies
`bytesPerRow` is a multiple of 256; `offset` is only a multiple of the block size. For compressed formats at small
mips, `width` and `height` are the physical, block-aligned size. Empty copies and clears are dropped by the frontend.

### Compute passes

`BEGIN_COMPUTE_PASS pass` with `pass` = `{ label, timestampWrites }`, then `END_COMPUTE_PASS`.
`timestampWrites` is `null` or `{ querySet, beginningOfPassWriteIndex, endOfPassWriteIndex }`, with -1 for no write.

| Command | Operands |
| --- | --- |
| `SET_COMPUTE_PIPELINE` | `pipeline` |
| `DISPATCH` | `x, y, z`, none zero |
| `DISPATCH_INDIRECT` | `buffer, offset` |

Each dispatch is a synchronization scope of its own: it sees the writes of the dispatch before it.

### Render passes

`BEGIN_RENDER_PASS pass`, then `END_RENDER_PASS`:

```js
pass = {
  label, width, height, sampleCount,
  colorAttachments: [{ view, depthSlice, resolveTarget, loadOp, storeOp, clearValue } | null],
  depthStencilAttachment: null | { view, depthLoadOp, depthStoreOp, depthClearValue, depthReadOnly,
                                   stencilLoadOp, stencilStoreOp, stencilClearValue, stencilReadOnly },
  timestampWrites,          // as for compute passes
  occlusionQuerySet,        // or null
  occlusionQueries: [],     // query indices this pass writes, in order
  bindGroups: [],           // every distinct bind group set in this pass, bundles included
  buffers: [],              // every distinct vertex, index and indirect buffer in it, bundles and checked arguments included
}
```

`width` and `height` are the size of the attached mip level. `depthSlice` is a slice of a 3D view, otherwise 0.
`resolveTarget` is a view or `null`. `clearValue` is `[r, g, b, a]` in numbers, already converted for the format's
sample type. Load and store operations of an absent or read-only aspect are `null`. The whole pass is one
synchronization scope with no conflicts, so `bindGroups` and `buffers` allow all barriers and lazy clears to happen
before the native pass begins.

| Command | Operands |
| --- | --- |
| `SET_RENDER_PIPELINE` | `pipeline`, compatible with the pass |
| `SET_VERTEX_BUFFER` | `slot, buffer, offset, size`. `buffer` is `null` to unset the slot. |
| `SET_INDEX_BUFFER` | `buffer, format, offset, size` |
| `DRAW` | `vertexCount, instanceCount, firstVertex, firstInstance` |
| `DRAW_INDEXED` | `indexCount, instanceCount, firstIndex, baseVertex, firstInstance` |
| `DRAW_INDIRECT`, `DRAW_INDEXED_INDIRECT` | `buffer, offset` |
| `SET_VIEWPORT` | `x, y, width, height, minDepth, maxDepth`. Width or height can be zero; nothing is drawn then. |
| `SET_SCISSOR_RECT` | `x, y, width, height`. Can be empty. |
| `SET_BLEND_CONSTANT` | `r, g, b, a` |
| `SET_STENCIL_REFERENCE` | `reference` |
| `BEGIN_OCCLUSION_QUERY` | `queryIndex` |
| `END_OCCLUSION_QUERY` | none |
| `EXECUTE_BUNDLE` | `bundle` |

At the start of a pass the viewport covers the attachment with depth 0 to 1, the scissor covers the attachment, the
blend constant and stencil reference are zero, and nothing is bound. Vertex and instance counts of direct draws
stay inside the bound vertex buffers. Values read from an index buffer do not: fetches they cause must be bounds-safe.
Draws with a zero count are dropped by the frontend.

`bundle` is `{ commands, bindGroups, buffers, native }`. `commands` has only pipeline, binding, buffer, draw and debug
commands. Pipeline, bind group, vertex, index and immediate state are unset before and after each bundle. Viewport,
scissor, blend constant and stencil reference carry through. `native` starts as `null` and belongs to the driver, for
example for a translated copy of the commands. The frontend calls `releaseRenderBundle` when the bundle is dropped.

### In either kind of pass

| Command | Operands |
| --- | --- |
| `SET_BIND_GROUP` | `index, bindGroup, offsetCount`, then `offsetCount` dynamic offsets in binding order. `bindGroup` is `null` to unset the slot. |
| `SET_IMMEDIATES` | `offset, words`: a byte offset and a `Uint32Array` |

A set command can repeat the current state. Bind groups stay bound across pipeline changes, as in WebGPU, also when
the new layout differs. At each draw or dispatch the groups the pipeline layout needs are bound and compatible.

`PUSH_DEBUG_GROUP label`, `POP_DEBUG_GROUP` and `INSERT_DEBUG_MARKER label` appear anywhere and are balanced inside
each pass and command buffer. A driver may skip them.

## Speed

`submit` runs once per frame or more, and the command loop is the hot path.

* Translate the stream into one typed array of native calls and make one native call to replay it, rather than one
  foreign-function call per command. `vulkan-abi.c` shows the pattern: the native side is a loop that forwards one GPU
  API call per record and decides nothing.
* Keep no per-command objects or closures. Reuse scratch arrays across submissions.
* Build descriptors in `createBindGroup`, not at draw time.
* Reuse upload memory. A small `writeBuffer` should cost a copy, not an allocation.
* Let small buffers share memory. On D3D12 a buffer with memory of its own takes about 0.45 ms to create, and one
  placed in a shared block 0.01 ms.
* On D3D12, `MAP_WRITE` buffers use write-back system memory, because `getMappedRange` also reads them. The GPU does not
  read them more slowly than an upload heap on an integrated Radeon, for copies of 1, 16 and 128 MiB. This has not been
  measured on a discrete GPU, where such reads may cost more: no machine of the project has one. To measure it, fill the
  mapped buffer before each `copyBufferToBuffer` and time the copy with timestamp queries, with both kinds of heap.
