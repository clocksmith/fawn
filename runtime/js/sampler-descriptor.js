// WebIDL conversion runs on the caller's timeline; sampler validity is reported to the device.
const ADDRESS_MODES = ['clamp-to-edge', 'repeat', 'mirror-repeat'];
const FILTERS = ['nearest', 'linear'];
const COMPARE_FUNCTIONS = ['never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always'];

function enumValue(value, name, choices) {
  const converted = `${value}`;
  if (!choices.includes(converted)) throw new TypeError(`sampler.${name}: invalid enum value`);
  return converted;
}

function finiteFloat(value, name) {
  const converted = Math.fround(+value);
  if (!Number.isFinite(converted)) throw new TypeError(`sampler.${name}: expected a finite float`);
  return converted;
}

// [Clamp] unsigned short rounds ties to the nearest even integer.
function clampedU16(value) {
  const bounded = Math.min(65535, Math.max(0, +value));
  if (Number.isNaN(bounded)) return 0;
  const floor = Math.floor(bounded);
  return bounded - floor === 0.5 ? floor + floor % 2 : Math.round(bounded);
}

export function convertSamplerDescriptor(value) {
  const descriptor = value ?? {};
  if (typeof descriptor !== 'object' && typeof descriptor !== 'function') throw new TypeError('Expected a sampler descriptor');
  const { label = '' } = descriptor;
  const result = { label: `${label}` };
  // Dictionary members are read once, in WebIDL order after inherited members.
  for (const name of ['addressModeU', 'addressModeV', 'addressModeW']) {
    const mode = descriptor[name];
    result[name] = mode === undefined ? 'clamp-to-edge' : enumValue(mode, name, ADDRESS_MODES);
  }
  const compare = descriptor.compare;
  result.compare = compare === undefined ? undefined : enumValue(compare, 'compare', COMPARE_FUNCTIONS);
  const { lodMaxClamp = 32 } = descriptor;
  result.lodMaxClamp = finiteFloat(lodMaxClamp, 'lodMaxClamp');
  const { lodMinClamp = 0 } = descriptor;
  result.lodMinClamp = finiteFloat(lodMinClamp, 'lodMinClamp');
  const { magFilter = 'nearest' } = descriptor;
  result.magFilter = enumValue(magFilter, 'magFilter', FILTERS);
  const { maxAnisotropy = 1 } = descriptor;
  result.maxAnisotropy = clampedU16(maxAnisotropy);
  for (const name of ['minFilter', 'mipmapFilter']) {
    const filter = descriptor[name];
    result[name] = filter === undefined ? 'nearest' : enumValue(filter, name, FILTERS);
  }
  return result;
}

export function validateSamplerDescriptor(descriptor) {
  const { lodMinClamp, lodMaxClamp, maxAnisotropy, magFilter, minFilter, mipmapFilter } = descriptor;
  if (lodMinClamp < 0 || lodMinClamp > lodMaxClamp) return 'sampler: expected 0 <= lodMinClamp <= lodMaxClamp';
  if (maxAnisotropy < 1 || (maxAnisotropy > 1 && [magFilter, minFilter, mipmapFilter].includes('nearest'))) {
    return 'sampler.maxAnisotropy: expected at least one and linear filters for anisotropy above one';
  }
}

// Convert the pinned webgpu.h enums and scalar fields at the native caller boundary.
export function readNativeSamplerDescriptor(bytes) {
  function member(index, values) {
    const id = bytes.readUInt32LE(index * 4);
    if (id > values.length) throw new TypeError('Unknown native sampler enum ' + id);
    return values[id - 1];
  }
  return {
    addressModeU: member(0, ADDRESS_MODES), addressModeV: member(1, ADDRESS_MODES),
    addressModeW: member(2, ADDRESS_MODES), magFilter: member(3, FILTERS),
    minFilter: member(4, FILTERS), mipmapFilter: member(5, FILTERS), compare: member(6, COMPARE_FUNCTIONS),
    maxAnisotropy: bytes.readUInt32LE(28), lodMinClamp: bytes.readFloatLE(32), lodMaxClamp: bytes.readFloatLE(36),
    label: bytes.toString('utf8', 40),
  };
}
