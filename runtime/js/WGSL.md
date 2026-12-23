# WGSL compiler interface

`wgsl.js` exports everything below. The source is parsed once. Reflection and all three generators read the
same evaluated entry point, which the module keeps.

## Once per shader module

```js
const module = createWGSLModule(code, { features }); // features: iterable of WebGPU feature names
```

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
generateSPIRV(module, stage)          // { spirv: Uint32Array, entryPoint }
generateMSL(module, stage, { slot })  // { msl, entryPoint, bindings, usesBufferSizes }
generateHLSL(module, stage)           // { hlsl, entryPoint, targetProfile }
```

The returned `entryPoint` is the name in the generated code.

### SPIR-V

`DescriptorSet` is the group and `Binding` the binding. `texture_external` is an ordinary 2D float texture.
Immediates are the push constant block at offset 0.

### Metal

Metal numbers buffers, textures and samplers separately. `slot(group, binding)` returns the index in the table of
that resource's kind. Derive it from the pipeline layout: walk the groups and their sorted entries, and count each
kind from zero. A bind group then keeps its slots across every pipeline with that layout, in both stages. Without
`slot`, the used bindings are numbered the same way. `bindings` in the result is
`{ group, binding, table: 'buffer' | 'texture' | 'sampler', slot }`.

| Buffer slot | Use |
| --- | --- |
| 0 to 19 | Bind group buffers (at most 12 uniform and 8 storage buffers per stage). |
| 28 down to 21 | Suggested for vertex buffers: buffer `i` at `28 - i`. The shader only names attributes. |
| 29 | Immediates. |
| 30 | `constant uint *`: the bound byte size of each buffer, indexed by its buffer slot. Needed only when `usesBufferSizes` is true. |

Vertex input `@location(n)` is `[[attribute(n)]]`.

### HLSL

A resource uses register `b`, `t`, `u` or `s` with the number of its binding, in the space of its group. Vertex input
`@location(n)` has the semantic `TEXCOORDn`.
