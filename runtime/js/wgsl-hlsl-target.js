// What the shared lowering has to know about HLSL for Direct3D 12.
const HLSL_TARGET = Object.freeze({
  name: 'hlsl',
  // Raw buffers have no type, and constant buffers follow packing rules that WGSL layouts do not fit.
  // Workgroup arrays use native dimensions. Whole-array values still travel in structures,
  // so use the existing composite copies when crossing that boundary.
  layout: (space, type) => space === 'workgroup' && type.kind === 'array' ? 'explicit'
    : ({ storage: 'bytes', uniform: 'words', immediate: 'words' })[space] ?? 'direct',
  missing: new Set([
    'floatRemainder',
    'countLeadingZeros',
    'countTrailingZeros',
    'extractBits',
    'insertBits',
    'asinh',
    'acosh',
    'atanh',
    'ldexp',
    'fwidthFine',
    'pack4x8snorm',
    'pack4x8unorm',
    'pack2x16snorm',
    'pack2x16unorm',
    'unpack4x8snorm',
    'unpack4x8unorm',
    'unpack2x16snorm',
    'unpack2x16unorm',
    'pack4xI8',
    'pack4xU8',
    'pack4xI8Clamp',
    'pack4xU8Clamp',
    'unpack4xI8',
    'unpack4xU8',
    'dot4U8Packed',
    'dot4I8Packed',
    'subgroupInclusiveAdd',
    'subgroupInclusiveMul',
  ]),
  clampsTexels: false, // Direct3D reads zero outside a texture and drops writes there.
  writesPadding: false,
  countsRounds: true,
  emulatesDiscard: false, // `discard` keeps the invocation as a helper and drops its writes.
});

export { HLSL_TARGET };
