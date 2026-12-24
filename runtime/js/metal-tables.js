// The Metal table calls that bring one shader stage up to date with what is bound.
import { STAGE } from './metal-bindings.js';
import { NO_STAGE, OP } from './metal-stream.js';
import { MAX_BIND_GROUPS } from './native-bound-state.js';

const DEPTH_RANGE_SLOT = 28; // of the fragment stage. Vertex buffers take the same slot of the vertex stage.
const IMMEDIATES_SLOT = 29;
const SIZES_SLOT = 30;
const TWO_32 = 2 ** 32;
const NEVER = -1;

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

export { DEPTH_RANGE_SLOT, StageTables };
