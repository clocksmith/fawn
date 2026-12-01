// The Node coordinator's receipt hash and package schema loader.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  normalizeComputeProgram, validateProgramOptions as validateOptions,
  validateUpdateOptions as validateUpdates,
} from './compute-program-contract.js';

const PROGRAM_SCHEMA = JSON.parse(readFileSync(
  new URL('../assets/compute-program.schema.json', import.meta.url), 'utf8',
));

function hashBytes(value) {
  return createHash('sha256').update(value).digest('hex');
}

function validateComputeProgram(value) {
  const descriptor = normalizeComputeProgram(value, PROGRAM_SCHEMA);
  return { descriptor, programHash: hashBytes(JSON.stringify(descriptor)) };
}

function validateProgramOptions(options) {
  return validateOptions(options, PROGRAM_SCHEMA);
}

function validateUpdateOptions(options) {
  return validateUpdates(options, PROGRAM_SCHEMA);
}

export {
  PROGRAM_SCHEMA, hashBytes, validateComputeProgram, validateProgramOptions, validateUpdateOptions,
};
