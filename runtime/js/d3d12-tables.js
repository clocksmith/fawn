// Brings the root arguments of one kind of pass up to date with what is bound.
import { NO_TABLE, describe } from './d3d12-bindings.js';
import { HEAP_TYPE, VisibleHeap } from './d3d12-descriptors.js';
import { OP } from './d3d12-stream.js';
import { MAX_BIND_GROUPS } from './native-bound-state.js';

const NEVER = -1;

/** What compute and render commands share in one list: the pipeline state and the visible heaps. */
class ListState {
  constructor(queue, states) {
    this.states = states;
    this.views = new VisibleHeap(queue, HEAP_TYPE.VIEW);
    this.samplers = new VisibleHeap(queue, HEAP_TYPE.SAMPLER);
    this.epoch = 0; // changes whenever nothing is known to be set any more
    this.heapVersion = 0; // changes whenever the tables that were set become undefined
    this.reset();
  }

  reset() {
    this.list = NEVER;
    this.pipeline = this.boundViews = this.boundSamplers = 0;
    this.epoch++;
    this.heapVersion++;
  }

  /** A new list starts with nothing set. */
  refresh() {
    if (this.list === this.states.list) return;
    this.reset();
    this.list = this.states.list;
  }

  /** What was recorded since the last submission is dropped, the copies into the visible heaps included. */
  drop() {
    this.reset();
    this.views.invalidate();
    this.samplers.invalidate();
  }

  beginRecording() {}
  endRecording() {}
  rollBack() { this.drop(); }

  /** Name the heaps in the list. Doing so makes every table that was set undefined. */
  bindHeaps(stream) {
    if (this.boundViews === this.views.handle && this.boundSamplers === this.samplers.handle) return;
    stream.record(OP.HEAPS, this.views.handle, this.samplers.handle);
    this.boundViews = this.views.handle;
    this.boundSamplers = this.samplers.handle;
    this.heapVersion++;
  }

  bindPipeline(stream, handle) {
    if (this.pipeline === handle) return;
    stream.one(OP.PIPELINE, handle);
    this.pipeline = handle;
  }
}

class RootTables {
  constructor(stream, listState, isRender) {
    this.stream = stream;
    this.listState = listState;
    this.ops = isRender ? { root: OP.RENDER_ROOT, table: OP.RENDER_TABLE, constants: OP.RENDER_CONSTANTS }
      : { root: OP.COMPUTE_ROOT, table: OP.COMPUTE_TABLE, constants: OP.COMPUTE_CONSTANTS };
    this.root = 0;
    this.epoch = NEVER;
    this.heapVersion = NEVER;
    this.immediatesVersion = NEVER;
    this.views = Array(MAX_BIND_GROUPS).fill(null); // the visible range each group uses now
    this.dynamic = Array.from({ length: MAX_BIND_GROUPS }, () => ({ version: NEVER, range: null }));
    this.tables = []; // first descriptor by root parameter
    this.hidden = []; // values of the hidden constants that are set now, or empty
  }

  apply(layout, state) {
    const { listState, stream, ops } = this;
    // Placing a group can open a new heap, which leaves groups placed before it behind. Then place them again.
    for (let before = NaN; before !== listState.views.handle + listState.samplers.handle;) {
      before = listState.views.handle + listState.samplers.handle;
      for (let i = 0; i < layout.groupCount; i++) if (state.groups[i]) this.place(i, state);
    }
    listState.bindHeaps(stream);
    const isNewRoot = this.root !== layout.root || this.epoch !== listState.epoch;
    if (isNewRoot) {
      stream.one(ops.root, layout.root);
      this.root = layout.root;
      this.epoch = listState.epoch;
      this.immediatesVersion = NEVER;
      this.hidden.length = 0;
    }
    if (isNewRoot || this.heapVersion !== listState.heapVersion) {
      this.heapVersion = listState.heapVersion;
      this.tables.length = 0;
    }
    for (let i = 0; i < layout.groupCount; i++) {
      const group = state.groups[i];
      if (!group) continue;
      const { views, samplers } = layout.tables[i];
      if (views !== NO_TABLE) this.set(views, listState.views.handle, this.views[i].first);
      if (samplers !== NO_TABLE) this.set(samplers, listState.samplers.handle, group.visibleSamplers.first);
    }
    if (layout.immediateSize && this.immediatesVersion !== state.immediatesVersion) {
      stream.list(ops.constants, [layout.constants.immediates, 0, layout.immediateSize / 4], state.immediates, layout.immediateSize / 4);
      this.immediatesVersion = state.immediatesVersion;
    }
  }

  set(parameter, heap, first) {
    if (this.tables[parameter] === first) return;
    this.stream.record(this.ops.table, parameter, heap, first);
    this.tables[parameter] = first;
  }

  /** Make sure the descriptors of a group are in the visible heaps. */
  place(i, state) {
    const group = state.groups[i], { views, samplers } = this.listState;
    if (group.samplers && !samplers.keeps(group.visibleSamplers)) group.visibleSamplers = samplers.copy(group.samplers);
    if (!group.views) return;
    if (!group.dynamic.length) {
      if (!views.keeps(group.visibleViews)) group.visibleViews = views.copy(group.views);
      this.views[i] = group.visibleViews;
      return;
    }
    // Every set of offsets needs descriptors of its own.
    const placed = this.dynamic[i];
    if (placed.version !== state.versions[i] || !views.keeps(placed.range)) {
      placed.range = views.copy(group.views);
      placed.version = state.versions[i];
      const words = [];
      for (const { item, entry, index } of group.dynamic) {
        describe(words, item, entry, views.handle, placed.range.first + item.slot, state.offsets[i][index]);
      }
      views.queue.stream.list(OP.DESCRIBE, [words.length], words);
    }
    this.views[i] = placed.range;
  }

  /** Set the hidden constants a shader reads. A pipeline has one kind of them. */
  setHidden(parameter, x, y, z) {
    const { hidden } = this;
    if (hidden.length && hidden[0] === x && hidden[1] === y && hidden[2] === z) return;
    this.hidden = [x, y, z];
    this.stream.list(this.ops.constants, [parameter, 0, z === undefined ? 2 : 3], this.hidden, z === undefined ? 2 : 3);
  }

  /** An indirect command set them itself. */
  forgetHidden() { this.hidden.length = 0; }
}

export { ListState, RootTables };
