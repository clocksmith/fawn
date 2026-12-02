#!/usr/bin/env node

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  ALIGNMENT_LIMIT_NAMES,
  DOE_LIMITS,
  KNOWN_FEATURES,
  WEBGPU_DEFAULT_LIMITS,
  WGSL_LANGUAGE_FEATURE_VALUES,
  publishLimits,
} from '../../src/vendor/webgpu/shared/capabilities.js';

const HEADER = new URL('../../../../runtime/vendor/webgpu-headers/webgpu.h', import.meta.url);
const normalize = (name) => name.replace(/[-_]/g, '').toLowerCase();

const queried = {
  ...DOE_LIMITS,
  maxBufferSize: 4_294_967_295,
  maxStorageBufferBindingSize: 4_294_967_295,
  maxComputeWorkgroupStorageSize: 65_536,
};
const published = publishLimits(queried);

assert.equal(published.maxBufferSize, queried.maxBufferSize);
assert.equal(
  published.maxStorageBufferBindingSize,
  queried.maxStorageBufferBindingSize,
);
assert.equal(
  published.maxComputeWorkgroupStorageSize,
  queried.maxComputeWorkgroupStorageSize,
);
assert.equal(publishLimits(null), DOE_LIMITS);

assert.deepEqual(
  [...ALIGNMENT_LIMIT_NAMES].sort(),
  ['minStorageBufferOffsetAlignment', 'minUniformBufferOffsetAlignment'],
);
for (const name of ALIGNMENT_LIMIT_NAMES) {
  assert.ok(name in WEBGPU_DEFAULT_LIMITS, `${name} must exist in WEBGPU_DEFAULT_LIMITS`);
  assert.ok(name in DOE_LIMITS, `${name} must exist in DOE_LIMITS`);
}

const header = readFileSync(HEADER, 'utf8');
const parseEnum = (enumName) => {
  const values = new Map();
  const pattern = new RegExp(`\\b${enumName}_(\\w+)\\s*=\\s*(0x[0-9A-Fa-f]+|\\d+)`, 'g');
  for (const match of header.matchAll(pattern)) {
    values.set(normalize(match[1]), Number(match[2]));
  }
  return values;
};

const featureValues = parseEnum('WGPUFeatureName');
for (const [name, value] of KNOWN_FEATURES) {
  assert.equal(
    value,
    featureValues.get(normalize(name)),
    `KNOWN_FEATURES[${name}] must match webgpu.h WGPUFeatureName`,
  );
}

const wgslValues = parseEnum('WGPUWGSLLanguageFeatureName');
for (const [name, value] of WGSL_LANGUAGE_FEATURE_VALUES) {
  assert.equal(
    value,
    wgslValues.get(normalize(name)),
    `WGSL_LANGUAGE_FEATURE_VALUES[${name}] must match webgpu.h WGPUWGSLLanguageFeatureName`,
  );
}

console.log('capability-publication.test: ok');
