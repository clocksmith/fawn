// Replaceable JavaScript dispatch-grouping and submission-batching policy.
import { programError } from './compute-program-contract.js';

const DEFAULT_DISPATCH_POLICY = Object.freeze({
  id: 'single-pass',
  maxDispatchesPerPass: null,
  maxPassesPerSubmit: null,
});

function validatePositiveLimit(value, path) {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 1) {
    throw programError('DOE_PROGRAM_INVALID', path, 'positive safe integer or null', value);
  }
  return value;
}

function normalizeDispatchPolicy(policy) {
  if (policy === undefined || policy === null) return DEFAULT_DISPATCH_POLICY;
  if (typeof policy !== 'object' || Array.isArray(policy)) {
    throw programError('DOE_PROGRAM_INVALID', 'options.dispatchPolicy', 'policy object', policy);
  }
  const id = policy.id;
  if (typeof id !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(id)) {
    throw programError('DOE_PROGRAM_INVALID', 'options.dispatchPolicy.id', 'policy identifier', id);
  }
  const allowedKeys = new Set(['id', 'maxDispatchesPerPass', 'maxPassesPerSubmit', 'groupSteps']);
  for (const key of Object.keys(policy)) {
    if (!allowedKeys.has(key)) {
      throw programError('DOE_PROGRAM_INVALID', `options.dispatchPolicy.${key}`, 'declared policy field', key);
    }
  }
  const maxDispatchesPerPass = validatePositiveLimit(
    policy.maxDispatchesPerPass, 'options.dispatchPolicy.maxDispatchesPerPass',
  );
  const maxPassesPerSubmit = validatePositiveLimit(
    policy.maxPassesPerSubmit, 'options.dispatchPolicy.maxPassesPerSubmit',
  );
  if (policy.groupSteps !== undefined && typeof policy.groupSteps !== 'function') {
    throw programError('DOE_PROGRAM_INVALID', 'options.dispatchPolicy.groupSteps', 'function', typeof policy.groupSteps);
  }
  return Object.freeze({
    id,
    maxDispatchesPerPass,
    maxPassesPerSubmit,
    ...(policy.groupSteps ? { groupSteps: policy.groupSteps } : {}),
  });
}

function chunk(items, size) {
  if (!size || size >= items.length) return [items];
  const groups = [];
  for (let i = 0; i < items.length; i += size) {
    groups.push(items.slice(i, i + size));
  }
  return groups;
}

/**
 * Partition prepared steps into [submissions][passes][steps] while preserving
 * exact step coverage and conservative dependency ordering.
 */
function planDispatchBatches(steps, dependencies, policy) {
  const normalized = normalizeDispatchPolicy(policy);
  let rawSubmissions;
  if (normalized.groupSteps) {
    rawSubmissions = normalized.groupSteps(steps.map((_, index) => index), dependencies);
    if (!Array.isArray(rawSubmissions) || !rawSubmissions.length) {
      throw programError('DOE_PROGRAM_INVALID', 'dispatchPolicy.groupSteps',
        'nonempty array of submissions ([submissions][passes][stepIndex])', rawSubmissions);
    }
    const seen = new Set();
    const order = [];
    const submissions = rawSubmissions.map((passes, subIdx) => {
      if (!Array.isArray(passes) || !passes.length) {
        throw programError('DOE_PROGRAM_INVALID', `dispatchPolicy.groupSteps[${subIdx}]`, 'nonempty pass array', passes);
      }
      return Object.freeze(passes.map((passIndices, passIdx) => {
        if (!Array.isArray(passIndices) || !passIndices.length) {
          throw programError('DOE_PROGRAM_INVALID',
            `dispatchPolicy.groupSteps[${subIdx}][${passIdx}]`, 'nonempty step-index array', passIndices);
        }
        return Object.freeze(passIndices.map((stepIndex) => {
          if (!Number.isSafeInteger(stepIndex) || stepIndex < 0 || stepIndex >= steps.length) {
            throw programError('DOE_PROGRAM_INVALID', 'dispatchPolicy.groupSteps', `step index 0..${steps.length - 1}`, stepIndex);
          }
          if (seen.has(stepIndex)) {
            throw programError('DOE_PROGRAM_INVALID', 'dispatchPolicy.groupSteps', 'each step scheduled once', stepIndex);
          }
          for (const dep of dependencies[stepIndex] ?? []) {
            if (!seen.has(dep)) {
              throw programError('DOE_PROGRAM_INVALID', 'dispatchPolicy.groupSteps',
                `dependency ${dep} scheduled before step ${stepIndex}`, stepIndex);
            }
          }
          seen.add(stepIndex);
          order.push(stepIndex);
          return steps[stepIndex];
        }));
      }));
    });
    if (seen.size !== steps.length) {
      throw programError('DOE_PROGRAM_INVALID', 'dispatchPolicy.groupSteps',
        `all ${steps.length} steps scheduled`, seen.size);
    }
    return Object.freeze({
      policy: normalized,
      submissions: Object.freeze(submissions),
      passCount: submissions.reduce((sum, passes) => sum + passes.length, 0),
    });
  }

  const passes = chunk(steps, normalized.maxDispatchesPerPass).map((group) => Object.freeze(group));
  const submissions = chunk(passes, normalized.maxPassesPerSubmit).map((group) => Object.freeze(group));
  return Object.freeze({
    policy: normalized,
    submissions: Object.freeze(submissions),
    passCount: passes.length,
  });
}

export { DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches };
