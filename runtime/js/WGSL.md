# WGSL compiler interface

`wgsl.js` exports everything below. The source is parsed once. Reflection and all three generators read the
same evaluated entry point, which the module keeps.

## Once per shader module

```js
const module = createWGSLModule(code, { features, target, store }); // features: iterable of WebGPU feature names
```

`target` is the language the driver will generate: `SPIRV_TARGET` (the default), `SPIRV_ROBUST_TARGET`, `MSL_TARGET` or
`HLSL_TARGET`. Reflection then lowers each entry point once, in the form the generator needs. A module still works with
every generator, but another target lowers the entry point again.

`store` is optional: a `ShaderStore` of `shader-store.js`, or anything with its `entry(kind, texts)` and `save(entry)`. Results then
come from there when they are known, and go there when they are new. The compiler itself reads no files.

| Field | Contents |
| --- | --- |
| `code` | The original text. |
| `valid` | `false` when any message is an error. The call itself does not throw for bad WGSL. |
| `messages` | `{ type: 'error' \| 'warning' \| 'info', message, line, column, offset, length }`. Line and column start at 1. `offset` and `length` count UTF-16 code units. |
| `entryPoints` | `{ name, stage }` in source order, with `stage` `vertex`, `fragment` or `compute`. |
| `overrides` | `{ name, id, type, hasDefault }`. `id` is `null` without `@id`. `type` is `bool`, `i32`, `u32`, `f32` or `f16`. |

## Once per pipeline stage

`stage` is `{ stage, entryPoint, constants }`. `constants` maps an override name, or its decimal `@id`, to a number.

```js
const reflection = reflectWGSL(module, stage);
```

It throws `WGSLError` for an invalid module, an unknown entry point, or an unknown, missing or out-of-range constant.

| Field | Contents |
| --- | --- |
| `name`, `stage` | The entry point. |
| `workgroupSize` | `[x, y, z]`, or `null` outside compute. Device limits are the caller's to check. |
| `workgroupMemorySize` | Bytes of `var<workgroup>` the entry point uses, each variable rounded up to 16. |
| `bindings` | Resources the entry point statically uses, sorted by group and binding. |
| `samplingPairs` | `[textureIndex, samplerIndex]` pairs used together, as indices into `bindings`. |
| `inputs`, `outputs` | Flattened stage interface. |
| `immediateSize` | Bytes of `var<immediate>` the entry point uses. |
| `immediateMask` | Unsigned 32-bit number. Bit `n` is set when 4-byte word `n` of the immediate data must be set before a draw or dispatch. |

`immediateMask` covers every word of the immediate variable the entry point statically uses, even when it reads only
one member. Padding between members and at the end of structures is left out, so the mask can have gaps and can be
shorter than `immediateSize`. For `struct { a: vec3u, @align(32) b: vec2u }` the size is 64 and the mask is `0x307`.
A pipeline needs the OR of the masks of its stages. The SPIR-V and Metal generators support `var<immediate>`; the HLSL
generator does not yet. Its type may be a scalar, vector, matrix or structure of those, but not hold an array, as WGSL
requires.

Every binding has `group`, `binding`, `name` and `kind`, plus the layout fields of [`DRIVER.md`](DRIVER.md):

| `kind` | Fields |
| --- | --- |
| `buffer` | `type` (`uniform`, `storage`, `read-only-storage`), `minBindingSize` |
| `sampler` | `type` (`filtering`, `comparison`) |
| `texture` | `sampleType`, `viewDimension`, `multisampled`. An `f32` texture is `float` when a sampler reads it, otherwise `unfilterable-float`, which is the rule for default layouts. |
| `storage-texture` | `access` (`write-only`, `read-only`, `read-write`), `format`, `viewDimension` |
| `external-texture` | none |

An interface item is `{ builtin, type }` or `{ location, type, interpolation, sampling, blendSrc }`. Types are
spelled `f32`, `vec4f`, `vec2u`, `vec3h`. `interpolation` (`perspective`, `linear`, `flat`) and `sampling` (`center`,
`centroid`, `sample`, `first`, `either`) are filled in with their defaults between stages, and `null` for vertex
inputs and fragment outputs. `blendSrc` is `null`, 0 or 1.

## Generators

```js
generateSPIRV(module, stage)                      // { spirv: Uint32Array, entryPoint }
generateMSL(module, stage, { slot, sampleMask, depthRangeSlot })
                                                  // { msl, entryPoint, bindings, usesBufferSizes, usesDepthRange }
generateHLSL(module, stage, { interstageMask, snorm10Mask })
                                                  // { hlsl, entryPoint, targetProfile, needs16BitTypes }
```

The returned `entryPoint` is the name in the generated code.

| Option | Stage | Default |
| --- | --- | --- |
| `sampleMask` | `fragment` | `0xffffffff` |
| `depthRangeSlot` | `fragment` | `frag_depth` is not clamped |
| `interstageMask` | `vertex` | every output |
| `snorm10Mask` | `vertex` | 0 |

All are unsigned 32-bit numbers. Passing one for another stage, or a value that is not one, throws `TypeError`.
None changes `reflectWGSL`, which describes the WGSL interface.

### SPIR-V

`DescriptorSet` is the group and `Binding` the binding. `texture_external` is an ordinary 2D float texture.
Immediates are the push constant block at offset 0.

Every index is kept inside its array. A module made for `SPIRV_ROBUST_TARGET` leaves out one of those checks: the index
of a runtime-sized array, whose length depends on the buffer binding. Use it only when the device has
`robustBufferAccess2` enabled and `robustStorageBufferAccessSizeAlignment` is at most 4. Vulkan then reads zero and drops
stores past the end of the binding, which WGSL allows. Fixed-size arrays, vectors, matrices and all other memory keep
their checks.

WGSL's fragment `position` is the pixel center. Vulkan gives the location of the sample instead when a shader runs once
per sample, which `sample_index` and `@interpolate(…, sample)` cause. Such a shader moves `position` back: depth and 1/w
are linear on the screen, so their derivatives give the exact change. Metal gives the pixel center already.

### Metal

Metal numbers buffers, textures and samplers separately, and separately again for each shader stage.
`slot(group, binding)` returns the index in the table of that resource's kind, for the stage being generated. For one
stage, walk the groups of the pipeline layout and their entries sorted by binding, skip entries that stage cannot
see, and count each kind from zero. A bind group then keeps its slots in that stage across every pipeline with the
same layout. Do not count once over the whole layout: WebGPU limits resources per stage, so a valid render layout can
hold 32 samplers while Metal has 16 sampler slots in each stage.

Without `slot`, the same count runs over the bindings the entry point uses. That differs from the rule above when an
explicit layout makes more entries visible than the shader uses. `bindings` in the result is
`{ group, binding, table: 'buffer' | 'texture' | 'sampler', slot }`.

| Buffer slot | Use |
| --- | --- |
| 0 to 21 | Bind group buffers: at most 12 uniform and 10 storage buffers per stage. |
| 29 down to 22 | Vertex buffer `i` at `29 - i`. The shader only names attributes. |
| 30 | `constant uint *`: the bound byte size of each buffer, indexed by its buffer slot. The sizes are needed only when `usesBufferSizes` is true, which is when the stage uses the length of a runtime-sized array. The immediates start at byte 128. |

Vertex input `@location(n)` is `[[attribute(n)]]`.

`textureStore` on a `read_write` storage texture is followed directly by `texture.fence()`. WGSL lets an invocation
read back its own store, and Metal does not promise that without the fence: on an Apple M3 a `textureLoad` after a `textureStore` returned `0,0,0,1`. A `write` texture
needs no fence, because it cannot be read.

`sampleMask` is WebGPU's `multisample.mask`, which a Metal pipeline descriptor cannot hold. The generated fragment
function runs the whole shader, then ANDs the mask into its `sample_mask` output, or adds that output when the shader
has none. A mask of 0 still runs the shader, so its storage writes happen. A pipeline without a fragment stage has no
function to carry the mask, so the driver must handle or reject that case itself.

WebGPU clamps `frag_depth` to the depth range of the viewport. Metal only clamps it to 0 and 1, so the shader must do
it. `depthRangeSlot` is a free buffer slot of the fragment stage, for example 28, which only vertex stages use. When
`usesDepthRange` is true, bind two floats there, `minDepth` and `maxDepth`, and bind them again after each
`setViewport`. SPIR-V and HLSL have no such option. A Vulkan pipeline needs `depthClampEnable`, and Direct3D always
clamps.

### HLSL

A resource uses register `b`, `t`, `u` or `s` with the number of its binding, in the space of its group. Vertex input
`@location(n)` has the semantic `TEXCOORDn`. Compile with DXC `-HV 2021`, and `-enable-16bit-types` when
`needs16BitTypes` is true. The profile is then Shader Model 6.2 instead of 6.0.

| Resource | HLSL | View |
| --- | --- | --- |
| `var<uniform>` | `cbuffer` of `uint4` rows | CBV |
| `var<storage, read>` | `ByteAddressBuffer` | raw SRV: `R32_TYPELESS`, stride 0 |
| `var<storage, read_write>` | `RWByteAddressBuffer` | raw UAV: `R32_TYPELESS`, stride 0 |
| `texture_2d`, `texture_depth_2d`, `texture_storage_2d` | `Texture2DArray`, `RWTexture2DArray` | array view, layer 0 is read |
| `texture_cube`, `texture_depth_cube` | `TextureCubeArray` | array view, cube 0 is read |
| other textures | the type of the same shape | that shape |

Storage textures with `read` access are SRVs, the others are UAVs. A raw view starts at a multiple of 16 bytes and its
size is a multiple of 4, both of which WebGPU offsets already meet.

Space 7 holds hidden constants, so `maxBindGroups` must stay at 7 or less. The shader declares each only when it needs
it.

| Register | Content |
| --- | --- |
| `b0` | `num_workgroups`, three words |
| `b1` | first vertex (the base vertex of an indexed draw), then first instance |
| `b3` | immediates |

HLSL has no `subgroup_id` and `num_subgroups`. The shader works them out at its start, with two group barriers, and numbers the
subgroups by their lowest `local_invocation_index`, so the numbers are the same in every run. This takes one bit of
workgroup memory for each invocation. Where the shader's own variables leave no room for that, it takes 4 bytes and three
barriers for every 32 invocations. A shader that leaves less than 4 bytes does not compile.

Bit `n` of `snorm10Mask` is set when the attribute at `@location(n)` has the format `snorm10-10-10-2`, which DXGI does
not have. The shader then takes the bits as `uint4`, so bind the attribute as `R10G10B10A2_UINT`.

D3D12 matches vertex outputs to fragment inputs by register, so both stages declare the same fields in the same order.

- Vertex outputs and fragment inputs are declared by ascending location, then builtins. This does not depend on the
  option.
- Bit `n` of `interstageMask` is set when the fragment stage reads `@location(n)`, taken from the `inputs` of its
  reflection. The vertex stage leaves out user outputs whose bit is clear. Builtins always stay, and 0 is valid.
- The shader still computes its complete return value. Only the declared outputs change.
- With the option, an output location above 31 throws `WGSLError`. Without it, every output is declared.
- Compile both stages with DXC `-pack-prefix-stable`, so that a builtin after the user fields does not move them.

## Uniformity

`wgsl-uniformity.js` refuses barriers, derivatives and subgroup operations that invocations may not reach together, as
the WGSL section "Uniformity" describes. Subgroup operations are checked for one subgroup and the others for the whole
workgroup or draw, which is the language feature `subgroup_uniformity`. A module without such calls skips the analysis.

## Loops

Metal and Direct3D compilers may assume that every loop ends. An Apple M3 ran `while (i >= 4) {}` and then `t[i] = 1`
on an array of 4 with `i` 9. The compiler dropped the loop, concluded that `i < 4`, removed the bounds check and stored
past the end of the array. So in MSL and HLSL a loop that may never end stops after almost 2^64 rounds, which keeps the
check.

`wgsl-loop-bounds.js` finds the loops that must end, and those are not counted: one variable changes by a constant in
every round and a comparison with it ends the loop. Where only a limit near the end of the integer range could make such
a loop endless, the limit is lowered a little instead, unless the loop has another way out: then it may end after its
counter has wrapped. A function that returns only from inside a counted loop gets a return of a zero value after it.

The other loops get a 32-bit counter, inside a second loop that holds the upper half of the count. Added time on an
Apple M3, from the fastest of 25 to 30 runs:

| Loop | One 64-bit counter | Two nested loops |
| --- | --- | --- |
| Counts to a limit | not counted | not counted |
| Binary search in a buffer | 1 to 5% | none measured |
| Linked list in a buffer | none measured | none measured |
| Tree walk with a stack | 6 to 8% | 1% |
| Ray march | 31 to 38% | 19 to 20% |
| Collatz, three operations a round | 85% | 18% |

Other ways to do this were slower or unsafe:

- Two 32-bit counters in one loop, the second touched only when the first wraps: 9 to 11% in the binary search, 114 to
  123% in the Collatz loop.
- Reading a `volatile` variable every round: 23% and 126%. WebKit also found wrong results with it after a `discard`.
- An empty `asm`: WebKit found that it crashes the Metal compiler when shader validation is on.
- No counter where no bounds check follows the loop: an endless loop without effects is undefined behavior in Metal's
  language, so nothing limits what the compiler may do with the rest of the shader.
- Proving that a binary search ends: `(lo + hi) / 2` can wrap, and then the range grows again. A proof needs a limit on
  the first `hi`, which is more than a small rule, and there is no cost left to save.

## Known gaps

- On Metal, `frag_depth` is clamped to the viewport's depth range only when the driver passes `depthRangeSlot`.
- On software Vulkan, `position.w` is off in shaders that run per sample. That driver moves x, y and z to the sample but
  leaves w at the pixel center, so moving it back is wrong for w alone.
