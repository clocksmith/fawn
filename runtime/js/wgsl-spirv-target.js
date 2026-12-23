// What the shared lowering has to know about SPIR-V for Vulkan 1.1.
const WORDS_STRIDE = 16;

/**
 * Whether Vulkan can declare a uniform buffer with this layout. Without an optional feature it wants array
 * strides and structure alignment in multiples of 16, which WGSL does not promise.
 */
function fitsUniformRules(type, offset = 0) {
  switch (type.kind) {
    case 'array':
      return (
        offset % WORDS_STRIDE === 0 && type.stride % WORDS_STRIDE === 0 && fitsUniformRules(type.element)
      );
    case 'matrix':
      return offset % WORDS_STRIDE === 0 && type.stride % WORDS_STRIDE === 0;
    case 'struct':
      return (
        offset % WORDS_STRIDE === 0 &&
        type.members.every((member, i) => {
          // A member may not start inside the 16-byte block that ends a structure or array before it.
          const previous = type.members[i - 1];
          const nested = previous && (previous.type.kind === 'struct' || previous.type.kind === 'array');
          if (
            nested &&
            member.offset < previous.offset + Math.ceil(previous.type.size / WORDS_STRIDE) * WORDS_STRIDE
          )
            return false;
          return fitsUniformRules(member.type, member.offset);
        })
      );
    default:
      return true;
  }
}
/** How the shared lowering reads memory for this target. */
function spirvLayout(space, type) {
  if (space === 'uniform') return fitsUniformRules(type) ? 'explicit' : 'words';
  return space === 'storage' || space === 'immediate' ? 'explicit' : 'direct';
}

const SPIRV_TARGET = Object.freeze({
  name: 'spirv',
  layout: spirvLayout,
  missing: new Set([
    'countLeadingZeros',
    'countTrailingZeros',
    'extractBits',
    'insertBits',
    'smoothstep',
    'pack4xI8',
    'pack4xU8',
    'pack4xI8Clamp',
    'pack4xU8Clamp',
    'unpack4xI8',
    'unpack4xU8',
    'dot4U8Packed',
    'dot4I8Packed',
    'ldexp',
  ]),
  clampsTexels: true,
  countsRounds: false, // SPIR-V does not let a compiler assume that a loop ends.
  emulatesDiscard: true, // Vulkan 1.1 can only end the invocation, which breaks derivatives.
});

export { SPIRV_TARGET };
