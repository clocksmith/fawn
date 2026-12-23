// What the shared lowering has to know about the Metal Shading Language.
const MSL_TARGET = Object.freeze({
  name: 'msl',
  layout: () => 'direct',
  missing: new Set([
    'sign',
    'firstLeadingBit',
    'firstTrailingBit',
    'extractBits',
    'insertBits',
    'smoothstep',
    'radians',
    'degrees',
    'ldexp',
    'pack4xI8',
    'pack4xU8',
    'pack4xI8Clamp',
    'pack4xU8Clamp',
    'unpack4xI8',
    'unpack4xU8',
    'dot4U8Packed',
    'dot4I8Packed',
  ]),
  clampsTexels: true,
  emulatesDiscard: true, // `discard_fragment` lets the invocation go on, with its writes undefined.
  writesPadding: true,
  countsRounds: true,
});

export { MSL_TARGET };
