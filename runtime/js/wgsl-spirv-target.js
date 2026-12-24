// What the shared lowering has to know about SPIR-V for Vulkan 1.1.
import { F16, elementOf } from './wgsl-type-system.js';

const WORDS_STRIDE = 16;

function containsHalf(type) {
  if (type.kind === 'struct') return type.members.some(member => containsHalf(member.type));
  return type.kind === 'array' ? containsHalf(type.element) : elementOf(type) === F16;
}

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
/**
 * How the shared lowering reads memory for this target. Mesa's Intel driver takes the wrong half of a word when it moves
 * the load of an f16 from a uniform buffer or an immediate into a multiply-add, so those are read as whole words.
 */
function spirvLayout(space, type) {
  if (space === 'storage') return 'explicit';
  if (space !== 'uniform' && space !== 'immediate') return 'direct';
  return containsHalf(type) || (space === 'uniform' && !fitsUniformRules(type)) ? 'words' : 'explicit';
}

const COMMON = Object.freeze({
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

/**
 * The target for one kind of device.
 *
 * `boundsBuffers` is for devices with `robustBufferAccess2`, which read zero and drop stores past the end of a storage
 * buffer binding. Only the index of a runtime-sized array goes unchecked, because only that depends on the size of the
 * binding.
 *
 * `positionAtSample` names the coordinates of FragCoord that are at the sample, and not at the center of the pixel, in a
 * shader that runs per sample: 'XY', 'XYZ' or 'XYZW'. Vulkan drivers differ in depth and 1/w.
 */
const spirvTarget = ({ boundsBuffers = false, positionAtSample = 'XYZW' } = {}) =>
  Object.freeze({ ...COMMON, name: `spirv${boundsBuffers ? '-robust' : ''}-${positionAtSample}`, boundsBuffers, positionAtSample });
const isSpirvTarget = target => target.layout === spirvLayout;

const SPIRV_TARGET = spirvTarget();
const SPIRV_ROBUST_TARGET = spirvTarget({ boundsBuffers: true });

export { SPIRV_ROBUST_TARGET, SPIRV_TARGET, containsHalf, isSpirvTarget, spirvTarget };
