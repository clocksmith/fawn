// What is bound in a pass, and the Metal table calls that bring one shader stage up to date with it.
import { STAGE } from './metal-bindings.js';
import { NO_STAGE, OP } from './metal-stream.js';

const MAX_BIND_GROUPS = 8;
const IMMEDIATE_WORDS = 16;
const IMMEDIATES_SLOT = 29;
const SIZES_SLOT = 30;
const TWO_32 = 2 ** 32;
const NEVER = -1;

/** Bind groups and immediates as WebGPU sees them. A version changes whenever its value does. */
class BoundState {
  constructor() {
    this.groups = Array(MAX_BIND_GROUPS).fill(null);
    this.offsets = Array.from({ length: MAX_BIND_GROUPS }, () => []);
    this.versions = Array(MAX_BIND_GROUPS).fill(0);
    this.immediates = new Uint32Array(IMMEDIATE_WORDS);
    this.immediatesVersion = 0;
  }

  setGroup(index, group, commands, first, count) {
    const offsets = this.offsets[index];
    let isSame = group === this.groups[index] && offsets.length === count;
    for (let i = 0; i < count; i++) {
      isSame &&= offsets[i] === commands[first + i];
      offsets[i] = commands[first + i];
    }
    offsets.length = count;
    this.groups[index] = group;
    if (!isSame) this.versions[index]++;
  }

  setImmediates(offset, words) {
    this.immediates.set(words, offset / 4);
    this.immediatesVersion++;
  }

  clear() {
    this.groups.fill(null);
    this.immediates.fill(0);
    this.immediatesVersion++;
  }
}

const COMPUTE_OPS = Object.freeze({ stage: NO_STAGE, buffers: OP.COMPUTE_BUFFERS, textures: OP.COMPUTE_TEXTURES,
  samplers: OP.COMPUTE_SAMPLERS, bytes: OP.COMPUTE_BYTES });
const renderOps = (stage) => Object.freeze({ stage, buffers: OP.STAGE_BUFFERS, textures: OP.STAGE_TEXTURES,
  samplers: OP.STAGE_SAMPLERS, bytes: OP.STAGE_BYTES });

/** The native tables of one stage in the open encoder. Repeated state costs no call. */
class StageTables {
  constructor(stream, stage) {
    this.stream = stream;
    this.stage = stage;
    this.ops = stage === STAGE.compute ? COMPUTE_OPS : renderOps(stage);
    this.seen = Array(MAX_BIND_GROUPS).fill(NEVER);
    this.bases = Array(MAX_BIND_GROUPS).fill(NEVER);
    this.sizes = new Uint32Array(SIZES_SLOT);
    this.reset();
  }

  /** A new encoder has nothing bound. */
  reset() {
    this.seen.fill(NEVER);
    this.areSizesDirty = true;
    this.seenImmediates = NEVER;
  }

  apply(layout, state, usesBufferSizes) {
    const bases = layout.bases[this.stage];
    let sizeCount = 0;
    for (let i = 0; i < layout.groupCount; i++) {
      const group = state.groups[i];
      if (!group) continue;
      const base = bases[i], tables = group.stages[this.stage];
      const key = base.buffers | base.textures << 8 | base.samplers << 16;
      sizeCount = Math.max(sizeCount, base.buffers + tables.sizes.length);
      if (this.seen[i] === state.versions[i] && this.bases[i] === key) continue;
      this.bind(tables, base, state.offsets[i]);
      this.seen[i] = state.versions[i];
      this.bases[i] = key;
    }
    const { stream, ops } = this;
    if (usesBufferSizes && this.areSizesDirty) {
      stream.bytes(ops.bytes, ops.stage, SIZES_SLOT, this.sizes, sizeCount);
      this.areSizesDirty = false;
    }
    if (layout.immediateSize && this.seenImmediates !== state.immediatesVersion) {
      stream.bytes(ops.bytes, ops.stage, IMMEDIATES_SLOT, state.immediates, layout.immediateSize / 4);
      this.seenImmediates = state.immediatesVersion;
    }
  }

  bind({ buffers, sizes, dynamic, textures, samplers }, base, offsets) {
    const { stream, ops } = this;
    if (sizes.length) {
      stream.range(ops.buffers, ops.stage, base.buffers, sizes.length, buffers);
      const first = stream.length - buffers.length;
      for (const { word, index, offset } of dynamic) {
        const total = offset + offsets[index];
        stream.words[first + word] = total % TWO_32;
        stream.words[first + word + 1] = total / TWO_32;
      }
      this.sizes.set(sizes, base.buffers);
      this.areSizesDirty = true;
    }
    if (textures.length) stream.range(ops.textures, ops.stage, base.textures, textures.length, textures);
    if (samplers.length) stream.range(ops.samplers, ops.stage, base.samplers, samplers.length, samplers);
  }
}

export { BoundState, StageTables };
