// GPUQuerySet.
import { requireUsable } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import { required, toDictionary, toEnum, toLabel, toU32 } from './webidl.js';

const MAX_QUERY_COUNT = 4096;
const QUERY_TYPES = Object.freeze(new Set(['occlusion', 'timestamp']));
const NO_WRITE = -1;

class GPUQuerySet extends GPUObjectBase {
  get type() { return stateOf(this, KIND.QUERY_SET).type; }
  get count() { return stateOf(this, KIND.QUERY_SET).count; }

  destroy() {
    const state = stateOf(this, KIND.QUERY_SET);
    if (state.destroyed) return;
    state.destroyed = true;
    state.device.resourceEpoch++;
    if (state.native !== null) state.device.releaseNow(state, 'destroyQuerySet', state.native);
  }
}
defineInterface(GPUQuerySet);

function createQuerySet(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const count = toU32(required(raw.count, 'descriptor.count'), 'descriptor.count');
  const type = toEnum(required(raw.type, 'descriptor.type'), QUERY_TYPES, 'descriptor.type');
  if (type === 'timestamp' && !core.features.has('timestamp-query')) {
    throw new TypeError('descriptor.type: "timestamp" needs the feature "timestamp-query"');
  }
  const state = {
    kind: KIND.QUERY_SET,
    label,
    device: core,
    valid: false,
    native: null,
    type,
    count,
    destroyed: false,
  };
  if (core.isLost) return new GPUQuerySet(CONSTRUCT, state);
  try {
    if (count > MAX_QUERY_COUNT) failValidation('descriptor.count', `${count} is more than ${MAX_QUERY_COUNT}`);
    // WebGPU allows an empty set, but the native APIs do not.
    state.native = core.driver.createQuerySet({ label, type, count: Math.max(count, 1) });
    state.valid = true;
    core.releaseWhenUnused(state, 'destroyQuerySet', state.native);
  } catch (error) {
    core.capture(error);
  }
  return new GPUQuerySet(CONSTRUCT, state);
}

/** Convert the timestampWrites member of a pass descriptor. Null when absent. */
function convertTimestampWrites(value, path) {
  if (value === undefined) return null;
  const raw = toDictionary(value, path);
  const index = name => (raw[name] === undefined ? NO_WRITE : toU32(raw[name], `${path}.${name}`));
  return {
    beginningOfPassWriteIndex: index('beginningOfPassWriteIndex'),
    endOfPassWriteIndex: index('endOfPassWriteIndex'),
    querySet: requireState(required(raw.querySet, `${path}.querySet`), KIND.QUERY_SET, `${path}.querySet`),
  };
}

function validateTimestampWrites(core, writes, path) {
  const { querySet, beginningOfPassWriteIndex: begin, endOfPassWriteIndex: end } = writes;
  if (!core.features.has('timestamp-query')) failValidation(path, 'needs the feature "timestamp-query"');
  requireUsable(querySet, core, `${path}.querySet`);
  if (querySet.type !== 'timestamp') failValidation(`${path}.querySet`, 'must be a timestamp query set');
  if (begin === NO_WRITE && end === NO_WRITE) failValidation(path, 'needs at least one write index');
  if (begin === end) failValidation(path, 'the write indices must differ');
  if (begin >= querySet.count || end >= querySet.count) {
    failValidation(path, `a write index is outside the query set (${querySet.count})`);
  }
}

export { GPUQuerySet, convertTimestampWrites, createQuerySet, validateTimestampWrites };
