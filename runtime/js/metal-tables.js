// The Metal table calls that bring one shader stage up to date with what is bound.
import { STAGE } from './metal-bindings.js';
import { NO_STAGE, OP } from './metal-stream.js';
import { IMMEDIATE_WORDS, MAX_BIND_GROUPS } from './native-bound-state.js';

const DEPTH_RANGE_SLOT = 29; // of the fragment stage. Vertex buffers take the same slot of the vertex stage.
const DATA_SLOT = 30; // the size of each bound buffer by its slot, and from IMMEDIATES_WORD on the immediates
const IMMEDIATES_WORD = 32;
const TWO_32 = 2 ** 32;
const NEVER = -1;

const COMPUTE_OPS = Object.freeze({ stage: NO_STAGE, buffers: OP.COMPUTE_BUFFERS, textures: OP.COMPUTE_TEXTURES,
  samplers: OP.COMPUTE_SAMPLERS, bytes: OP.COMPUTE_BYTES });
const renderOps = (stage) => Object.freeze({ stage, buffers: OP.STAGE_BUFFERS, textures: OP.STAGE_TEXTURES,
  samplers: OP.STAGE_SAMPLERS, bytes: OP.STAGE_BYTES });

/** One number for the first slot in each table, or for the end of what a group takes there. */
const slotKey = (buffers, textures, samplers) => buffers | textures << 8 | samplers << 16;
const overlap = (start, end, otherStart, otherEnd) => [0, 8, 16].some((shift) =>
  (start >> shift & 0xff) < (otherEnd >> shift & 0xff) && (otherStart >> shift & 0xff) < (end >> shift & 0xff));

/** The native tables of one stage in the open encoder. Repeated state costs no call. */
class StageTables {
  constructor(stream, stage) {
    this.stream = stream;
    this.stage = stage;
    this.ops = stage === STAGE.compute ? COMPUTE_OPS : renderOps(stage);
    this.seen = Array(MAX_BIND_GROUPS).fill(NEVER);
    this.starts = Array(MAX_BIND_GROUPS).fill(0);
    this.ends = Array(MAX_BIND_GROUPS).fill(0);
    this.data = new Uint32Array(IMMEDIATES_WORD + IMMEDIATE_WORDS);
    this.reset();
  }

  /** A new encoder has nothing bound. */
  reset() {
    this.seen.fill(NEVER);
    this.isDataDirty = true;
    this.dataCount = 0; // words the encoder has
    this.seenImmediates = NEVER;
  }

  apply(layout, state, usesBufferSizes) {
    const bases = layout.bases[this.stage];
    let sizeCount = 0;
    for (let i = 0; i < layout.groupCount; i++) {
      const group = state.groups[i];
      if (!group) continue;
      const base = bases[i], tables = group.stages[this.stage];
      const start = slotKey(base.buffers, base.textures, base.samplers);
      sizeCount = Math.max(sizeCount, base.buffers + tables.sizes.length);
      if (this.seen[i] === state.versions[i] && this.starts[i] === start) continue;
      this.claim(i, start, slotKey(base.buffers + tables.sizes.length, base.textures + tables.textures.length, base.samplers + tables.samplers.length));
      this.bind(tables, base, state.offsets[i]);
      this.seen[i] = state.versions[i];
    }
    if (layout.immediateSize && this.seenImmediates !== state.immediatesVersion) {
      this.data.set(state.immediates, IMMEDIATES_WORD);
      this.isDataDirty = true;
      this.seenImmediates = state.immediatesVersion;
    }
    const count = layout.immediateSize ? IMMEDIATES_WORD + layout.immediateSize / 4 : usesBufferSizes ? sizeCount : 0;
    if (count && (this.isDataDirty || this.dataCount < count)) {
      this.stream.bytes(this.ops.bytes, this.ops.stage, DATA_SLOT, this.data, count);
      this.isDataDirty = false;
      this.dataCount = count;
    }
  }

  /**
   * Group `i` takes these slots. Where a group begins depends on the groups before it in the layout of the pipeline, so
   * the slots can hold another group of an earlier pipeline. That one is then bound again before its next use.
   */
  claim(i, start, end) {
    if (this.starts[i] === start && this.ends[i] === end && this.seen[i] !== NEVER) return;
    this.starts[i] = start;
    this.ends[i] = end;
    for (let other = 0; other < MAX_BIND_GROUPS; other++) {
      if (other !== i && this.seen[other] !== NEVER && overlap(start, end, this.starts[other], this.ends[other])) this.seen[other] = NEVER;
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
      this.data.set(sizes, base.buffers);
      this.isDataDirty = true;
    }
    if (textures.length) stream.range(ops.textures, ops.stage, base.textures, textures.length, textures);
    if (samplers.length) stream.range(ops.samplers, ops.stage, base.samplers, samplers.length, samplers);
  }
}

export { DEPTH_RANGE_SLOT, StageTables };
