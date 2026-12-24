// What a pass has set and what the native command buffer has bound: pipeline, bind groups and immediates.
import { ALL_SHADERS } from './vulkan-bindings.js';
import { OP } from './vulkan-stream.js';

const MAX_GROUPS = 8;
const IMMEDIATE_WORDS = 64;
const ALL_DIRTY = 2 ** MAX_GROUPS - 1;

class VulkanPassState {
  constructor(stream, bindPoint) {
    this.stream = stream;
    this.bindPoint = bindPoint;
    this.groups = Array(MAX_GROUPS).fill(null);
    this.offsets = Array.from({ length: MAX_GROUPS }, () => []); // dynamic offsets
    this.offsetCounts = new Uint32Array(MAX_GROUPS);
    this.immediates = new Uint32Array(IMMEDIATE_WORDS);
    this.pipeline = null;
    this.forget();
  }

  /** The start of a pass or bundle: nothing is set. */
  clear() {
    this.groups.fill(null);
    this.offsetCounts.fill(0);
    this.immediates.fill(0);
    this.pipeline = null;
    this.forget();
  }

  /** Bind everything again before the next draw or dispatch. */
  forget() {
    this.boundPipeline = null;
    this.boundLayout = null;
    this.dirty = ALL_DIRTY;
    this.hasNewImmediates = true;
  }

  setGroup(index, group, commands, first, count) {
    const offsets = this.offsets[index];
    let isSame = this.groups[index] === group && this.offsetCounts[index] === count;
    for (let i = 0; i < count; i++) {
      const offset = commands[first + i];
      if (offsets[i] === offset) continue;
      offsets[i] = offset;
      isSame = false;
    }
    if (isSame) return;
    this.groups[index] = group;
    this.offsetCounts[index] = count;
    this.dirty |= 1 << index;
  }

  setImmediates(offset, words) {
    this.immediates.set(words, offset / 4);
    this.hasNewImmediates = true;
  }

  /** Record what changed since the last draw or dispatch. */
  bind() {
    const { pipeline, stream, bindPoint } = this;
    if (pipeline !== this.boundPipeline) {
      stream.two(OP.BIND_PIPELINE, bindPoint, pipeline.slot);
      this.boundPipeline = pipeline;
    }
    const { layout } = pipeline;
    if (layout !== this.boundLayout) {
      // Equal layouts are one object, so a different one may disturb every set and the immediates.
      this.boundLayout = layout;
      this.dirty = ALL_DIRTY;
      this.hasNewImmediates = true;
    }
    if (this.dirty) {
      for (let i = 0; i < layout.groupCount; i++) {
        const group = this.groups[i];
        if (group && (this.dirty >>> i) & 1) {
          stream.bindSet(bindPoint, layout.slot, i, group.set, this.offsets[i], this.offsetCounts[i]);
        }
      }
      this.dirty = 0;
    }
    if (this.hasNewImmediates && layout.immediateSize) {
      stream.pushConstants(layout.slot, ALL_SHADERS, this.immediates, layout.immediateSize / 4);
      this.hasNewImmediates = false;
    }
  }
}

export { VulkanPassState };
