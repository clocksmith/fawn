// The record behind command and bundle encoders: the flat command stream, the resources it uses, and the
// open, locked and ended states. Passes write into their encoder's record.
import { ValidationFailure } from './gpu-errors.js';
import { COMMAND } from './driver-contract.js';
import { requireArguments, toUSVString } from './webidl.js';

const STATUS = Object.freeze({
  OPEN: 0,
  LOCKED: 1, // a pass is open
  ENDED: 2,
  ORPHAN: 3, // a pass that began on an encoder which could not take it; it records nothing
});

/** Resources a command buffer uses, for the checks at submit and to keep them alive until then. */
class ResourceList {
  constructor() {
    this.buffers = new Set();
    this.textures = new Set();
    this.querySets = new Set();
    this.bindGroups = new Set();
    this.references = []; // pipelines, views and bundles: kept alive, never checked
  }

  addAll(other) {
    for (const buffer of other.buffers) this.buffers.add(buffer);
    for (const texture of other.textures) this.textures.add(texture);
    for (const group of other.bindGroups) this.bindGroups.add(group);
  }
}

class Recorder {
  constructor(kind, core, label) {
    this.kind = kind;
    this.device = core;
    this.label = label;
    this.valid = true;
    this.status = STATUS.OPEN;
    this.problem = null; // the first encoding error; reported by finish()
    this.commands = [];
    this.debugDepth = 0;
    this.resources = new ResourceList();
    this.uploads = null; // parameter blocks for internal passes, written just before submit
    this.checkSlots = 0; // indirect argument copies used so far
  }

  fail(message) { this.problem ??= message; }

  /** Keep a validation failure for finish(). Anything else is a bug and is rethrown. */
  capture(error) {
    if (!(error instanceof ValidationFailure)) throw error;
    this.fail(error.message);
  }
}

/**
 * Whether an encoder or pass may record a command now. `state` has `status`, and `recorder` holds the errors.
 * A finished encoder reports at once, a locked one becomes invalid.
 */
function canRecord(state, recorder, name) {
  if (state.status === STATUS.OPEN) return recorder.problem === null;
  if (state.status === STATUS.ENDED) state.device.report('validation', `${name}: the encoder has already ended`);
  else if (state.status === STATUS.LOCKED) recorder.fail(`${name}: a pass is still open`);
  return false;
}

// Debug commands exist on every encoder. `state.debugDepth` counts groups open in that encoder or pass.

function pushDebugGroup(state, recorder, args) {
  requireArguments(args.length, 1, 'pushDebugGroup');
  const label = toUSVString(args[0]);
  if (!canRecord(state, recorder, 'pushDebugGroup')) return;
  state.debugDepth++;
  recorder.commands.push(COMMAND.PUSH_DEBUG_GROUP, label);
}

function popDebugGroup(state, recorder) {
  if (!canRecord(state, recorder, 'popDebugGroup')) return;
  if (state.debugDepth === 0) {
    recorder.fail('popDebugGroup: there is no open debug group');
    return;
  }
  state.debugDepth--;
  recorder.commands.push(COMMAND.POP_DEBUG_GROUP);
}

function insertDebugMarker(state, recorder, args) {
  requireArguments(args.length, 1, 'insertDebugMarker');
  const label = toUSVString(args[0]);
  if (canRecord(state, recorder, 'insertDebugMarker')) recorder.commands.push(COMMAND.INSERT_DEBUG_MARKER, label);
}

export { Recorder, ResourceList, STATUS, canRecord, insertDebugMarker, popDebugGroup, pushDebugGroup };
