// Bind group layouts, pipeline layouts and bind groups as Vulkan descriptor sets.
//
// Descriptor set = group and binding = binding. Equal layouts share one native layout and its descriptor pools, so
// making a bind group is usually one recycled set and one native call that writes it.
import { DESCRIPTOR, KIND, SHADER_STAGE, STAGE } from './vulkan-constants.js';
import { setWide } from './vulkan-objects.js';

const FIRST_POOL_SETS = 4;
const POOL_SETS = 64; // the most vulkan-objects-abi.c allocates in one call
const WRITE_WORDS = 8;
const IMMEDIATE_ROW = 16; // shaders may declare immediates as whole rows
const VISIBILITY = Object.freeze([
  { bit: 1, shader: SHADER_STAGE.VERTEX, stage: STAGE.VERTEX },
  { bit: 2, shader: SHADER_STAGE.FRAGMENT, stage: STAGE.FRAGMENT },
  { bit: 4, shader: SHADER_STAGE.COMPUTE, stage: STAGE.COMPUTE },
]);
const ALL_SHADERS = SHADER_STAGE.VERTEX | SHADER_STAGE.FRAGMENT | SHADER_STAGE.COMPUTE;

function descriptorType({ kind, type, hasDynamicOffset }) {
  if (kind === 'sampler') return DESCRIPTOR.SAMPLER;
  if (kind === 'texture') return DESCRIPTOR.SAMPLED_IMAGE;
  if (kind === 'storage-texture') return DESCRIPTOR.STORAGE_IMAGE;
  if (type === 'uniform') return hasDynamicOffset ? DESCRIPTOR.UNIFORM_BUFFER_DYNAMIC : DESCRIPTOR.UNIFORM_BUFFER;
  return hasDynamicOffset ? DESCRIPTOR.STORAGE_BUFFER_DYNAMIC : DESCRIPTOR.STORAGE_BUFFER;
}

const stagesOf = (visibility, field) =>
  VISIBILITY.reduce((stages, item) => stages | (visibility & item.bit ? item[field] : 0), 0);

/** One native set layout, shared by every equal WebGPU layout, with the free descriptor sets made for it. */
class SetLayout {
  constructor(bindings, key, words, sizes) {
    this.bindings = bindings;
    this.key = key;
    this.users = 0; // layouts and bind groups
    this.sizes = sizes; // [descriptor type, count] pairs of one set
    this.free = [];
    this.pools = [];
    this.slot = bindings.queue.objects.create(KIND.SET_LAYOUT, words);
  }

  take() {
    if (!this.free.length) this.grow();
    return this.free.pop();
  }

  /** The bind group of this set is gone and the GPU is done with it. */
  recycle(set) {
    this.free.push(set);
    this.drop();
  }

  grow() {
    const { objects, native } = this.bindings.queue;
    const count = this.pools.length ? POOL_SETS : FIRST_POOL_SETS;
    // A pool needs at least one descriptor, also for a layout without entries.
    const sizes = this.sizes.length ? this.sizes : [[DESCRIPTOR.UNIFORM_BUFFER, 1]];
    const pool = objects.create(
      KIND.DESCRIPTOR_POOL,
      Uint32Array.of(count, sizes.length, ...sizes.flatMap(([type, each]) => [type, each * count]))
    );
    const sets = Uint32Array.from({ length: count }, () => objects.take());
    const result = native.allocate_sets(pool, this.slot, sets, count);
    if (result) {
      const failure = objects.failure(result);
      for (const set of sets) objects.giveBack(set);
      objects.destroy(pool);
      throw failure;
    }
    this.pools.push({ slot: pool, sets });
    for (const set of sets) this.free.push(set);
  }

  drop() {
    if (--this.users) return;
    const { queue, layouts } = this.bindings;
    layouts.delete(this.key);
    // Nothing uses the sets any more. Their handles go with the pool, their slots one by one.
    for (const { slot, sets } of this.pools) {
      for (const set of sets) queue.retire(set);
      queue.retire(slot);
    }
    queue.retire(this.slot);
  }
}

class VulkanBindings {
  constructor(queue) {
    this.queue = queue;
    this.layouts = new Map(); // SetLayout by content
    this.pipelineLayouts = new Map(); // by content
    this.words = new Uint32Array(64 * WRITE_WORDS);
    this.empty = null; // for the unused slots of a pipeline layout
  }

  // === Bind group layouts ===

  createBindGroupLayout({ entries }) {
    let dynamicCount = 0;
    const items = entries.map((entry) => {
      const type = descriptorType(entry);
      const isWritten =
        (entry.kind === 'buffer' && entry.type === 'storage') ||
        (entry.kind === 'storage-texture' && entry.access !== 'read-only');
      if (entry.hasDynamicOffset) dynamicCount++;
      return {
        binding: entry.binding,
        type,
        isWritten,
        stages: stagesOf(entry.visibility, 'stage'),
        shaders: stagesOf(entry.visibility, 'shader'),
      };
    });
    return {
      native: this.setLayout(items),
      items,
      dynamicCount,
      stages: items.reduce((all, item) => all | item.stages, 0),
    };
  }

  setLayout(items) {
    const words = Uint32Array.of(
      items.length,
      ...items.flatMap(({ binding, type, shaders }) => [binding, type, shaders])
    );
    const key = words.join();
    let layout = this.layouts.get(key);
    if (!layout) {
      const counts = new Map();
      for (const { type } of items) counts.set(type, (counts.get(type) ?? 0) + 1);
      layout = new SetLayout(this, key, words, [...counts]);
      this.layouts.set(key, layout);
    }
    layout.users++;
    return layout;
  }

  releaseBindGroupLayout(layout) { layout.native.drop(); }

  // === Pipeline layouts ===

  createPipelineLayout({ bindGroupLayouts, immediateSize: usedSize }) {
    const immediateSize = Math.ceil(usedSize / IMMEDIATE_ROW) * IMMEDIATE_ROW;
    if (bindGroupLayouts.includes(null)) this.empty ??= this.setLayout([]);
    const sets = bindGroupLayouts.map(layout => (layout ? layout.native : this.empty));
    const words = Uint32Array.of(
      sets.length,
      immediateSize,
      immediateSize ? ALL_SHADERS : 0,
      ...sets.map(({ slot }) => slot)
    );
    const key = words.join();
    let native = this.pipelineLayouts.get(key);
    if (!native) {
      native = {
        slot: this.queue.objects.create(KIND.PIPELINE_LAYOUT, words),
        key,
        users: 0,
        sets,
        groupCount: sets.length,
        immediateSize,
      };
      for (const set of sets) set.users++;
      this.pipelineLayouts.set(key, native);
    }
    native.users++;
    return native;
  }

  releasePipelineLayout(layout) {
    if (--layout.users) return;
    this.pipelineLayouts.delete(layout.key);
    this.queue.retire(layout.slot);
    for (const set of layout.sets) set.drop();
  }

  // === Bind groups ===

  createBindGroup({ layout, entries }) {
    const { native, items } = layout;
    const set = native.take();
    if (this.words.length < entries.length * WRITE_WORDS) this.words = new Uint32Array(entries.length * WRITE_WORDS);
    const { words } = this;
    const reads = new Set(), writes = new Set(), views = new Set();
    entries.forEach(({ buffer, offset, size, sampler, view }, i) => {
      const at = i * WRITE_WORDS, item = items[i];
      words[at] = set;
      words[at + 1] = item.binding;
      words[at + 2] = item.type;
      if (buffer) {
        words[at + 3] = buffer.slot;
        setWide(words, at + 4, offset);
        setWide(words, at + 6, size);
        (item.isWritten ? writes : reads).add(buffer);
      } else {
        words[at + 3] = (sampler ?? view).slot;
        words.fill(0, at + 4, at + 8);
        if (view) {
          views.add(view);
          (item.isWritten ? writes : reads).add(view.texture);
        }
      }
    });
    if (entries.length) this.queue.native.write_sets(words, entries.length * WRITE_WORDS);
    native.users++;
    for (const resource of writes) reads.delete(resource);
    return { set, layout: native, stages: layout.stages, reads: [...reads], writes: [...writes], views: [...views] };
  }

  releaseBindGroup(group) { this.queue.retireSet(group.set, group.layout); }
}

export { ALL_SHADERS, VulkanBindings };
