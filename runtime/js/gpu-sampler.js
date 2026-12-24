// GPUSampler: conversion, validation and the filtering kind bind groups check.
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface } from './gpu-object.js';
import { toClampedU16, toDictionary, toEnum, toFloat, toLabel } from './webidl.js';

const ADDRESS_MODES = Object.freeze(new Set(['clamp-to-edge', 'repeat', 'mirror-repeat']));
const FILTER_MODES = Object.freeze(new Set(['nearest', 'linear']));
const COMPARE_FUNCTIONS = Object.freeze(new Set([
  'never', 'less', 'equal', 'less-equal', 'greater', 'not-equal', 'greater-equal', 'always',
]));
const DEFAULT_LOD_MAX = 32;

class GPUSampler extends GPUObjectBase {}
defineInterface(GPUSampler);

function convertDescriptor(value) {
  const raw = toDictionary(value, 'descriptor');
  const pick = (name, values, fallback) =>
    raw[name] === undefined ? fallback : toEnum(raw[name], values, `descriptor.${name}`);
  return {
    label: toLabel(raw),
    addressModeU: pick('addressModeU', ADDRESS_MODES, 'clamp-to-edge'),
    addressModeV: pick('addressModeV', ADDRESS_MODES, 'clamp-to-edge'),
    addressModeW: pick('addressModeW', ADDRESS_MODES, 'clamp-to-edge'),
    compare: pick('compare', COMPARE_FUNCTIONS, null),
    lodMaxClamp: raw.lodMaxClamp === undefined ? DEFAULT_LOD_MAX : toFloat(raw.lodMaxClamp, 'descriptor.lodMaxClamp'),
    lodMinClamp: raw.lodMinClamp === undefined ? 0 : toFloat(raw.lodMinClamp, 'descriptor.lodMinClamp'),
    magFilter: pick('magFilter', FILTER_MODES, 'nearest'),
    maxAnisotropy: raw.maxAnisotropy === undefined ? 1 : toClampedU16(raw.maxAnisotropy),
    minFilter: pick('minFilter', FILTER_MODES, 'nearest'),
    mipmapFilter: pick('mipmapFilter', FILTER_MODES, 'nearest'),
  };
}

function validate({ lodMinClamp, lodMaxClamp, maxAnisotropy, magFilter, minFilter, mipmapFilter }) {
  if (lodMinClamp < 0) failValidation('descriptor.lodMinClamp', 'must not be negative');
  if (lodMaxClamp < lodMinClamp) failValidation('descriptor.lodMaxClamp', 'must not be below lodMinClamp');
  if (maxAnisotropy < 1) failValidation('descriptor.maxAnisotropy', 'must be at least 1');
  if (maxAnisotropy > 1 && !(magFilter === 'linear' && minFilter === 'linear' && mipmapFilter === 'linear')) {
    failValidation('descriptor.maxAnisotropy', 'needs linear mag, min and mipmap filters');
  }
}

function createSampler(core, rawDescriptor) {
  const descriptor = convertDescriptor(rawDescriptor);
  const { label, compare, magFilter, minFilter, mipmapFilter } = descriptor;
  const state = {
    kind: KIND.SAMPLER, label, device: core, valid: false, native: null, isComparison: compare !== null,
    isFiltering: magFilter === 'linear' || minFilter === 'linear' || mipmapFilter === 'linear',
  };
  if (core.isLost) return new GPUSampler(CONSTRUCT, state);
  try {
    validate(descriptor);
    state.native = core.driver.createSampler(descriptor);
    state.valid = true;
    core.releaseWhenUnused(state, 'releaseSampler', state.native);
  } catch (error) {
    core.capture(error);
  }
  return new GPUSampler(CONSTRUCT, state);
}

export { COMPARE_FUNCTIONS, GPUSampler, createSampler };
