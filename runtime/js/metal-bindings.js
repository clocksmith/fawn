// Bind group layouts, pipeline layouts and bind groups as ready-made Metal table ranges.
//
// Metal has separate buffer, texture and sampler tables for each shader stage. A stage counts only the entries
// it can see, so a bind group holds one list per stage. Slots start at a base that depends on the pipeline layout.
const STAGE = Object.freeze({ vertex: 0, fragment: 1, compute: 2 });
const STAGE_BITS = Object.freeze([1, 2, 4]);
const TABLE_OF_KIND = Object.freeze({ buffer: 'buffers', sampler: 'samplers', texture: 'textures',
  'storage-texture': 'textures' });
const TWO_32 = 2 ** 32;
const NO_GROUP = Object.freeze({ buffers: [], textures: [], samplers: [] });
const NO_RANGES = Object.freeze({ buffers: [], sizes: [], dynamic: [], textures: [], samplers: [] });

function createBindGroupLayout({ entries }) {
  let dynamicCount = 0;
  const items = entries.map(({ binding, visibility, kind, type, hasDynamicOffset }) => ({
    binding, visibility, table: TABLE_OF_KIND[kind], isWritten: kind === 'buffer' && type === 'storage',
    dynamicIndex: hasDynamicOffset ? dynamicCount++ : -1,
  }));
  const stages = STAGE_BITS.map((bit) => {
    const tables = { buffers: [], textures: [], samplers: [] };
    items.forEach((item, i) => { if (item.visibility & bit) tables[item.table].push(i); });
    return items.some(({ visibility }) => visibility & bit) ? tables : NO_GROUP;
  });
  return { items, stages, dynamicCount };
}

/** `bases[stage][group]` is the first slot of that group in each table. */
function createPipelineLayout({ bindGroupLayouts, immediateSize }) {
  const slots = STAGE_BITS.map(() => new Map());
  const bases = STAGE_BITS.map((_, stage) => {
    const next = { buffers: 0, textures: 0, samplers: 0 };
    return bindGroupLayouts.map((layout, group) => {
      const base = { ...next };
      const tables = layout ? layout.stages[stage] : NO_GROUP;
      for (const table of Object.keys(next)) {
        for (const i of tables[table]) slots[stage].set(`${group}/${layout.items[i].binding}`, next[table]++);
      }
      return Object.freeze(base);
    });
  });
  return { bases, slots, immediateSize, groupCount: bindGroupLayouts.length };
}

/**
 * What one stage of a bind group binds. Apps make a group for almost every dispatch, so this holds plain arrays: a typed
 * array of a few numbers takes far more memory than the numbers.
 */
function stageRanges({ items }, tables, entries) {
  if (tables === NO_GROUP) return NO_RANGES;
  const buffers = [], sizes = [], dynamic = [];
  for (const i of tables.buffers) {
    const { buffer, offset, size } = entries[i];
    if (items[i].dynamicIndex >= 0) dynamic.push({ word: buffers.length + 1, index: items[i].dynamicIndex, offset });
    buffers.push(buffer.handle, offset % TWO_32, Math.floor(offset / TWO_32)); // the three words of a table entry
    sizes.push(size);
  }
  return { buffers, sizes, dynamic,
    textures: tables.textures.map((i) => entries[i].view.sampled),
    samplers: tables.samplers.map((i) => entries[i].sampler.handle) };
}

function createBindGroup({ layout, entries }) {
  const isStorage = (_, i) => layout.items[i].isWritten;
  return {
    stages: layout.stages.map((tables) => stageRanges(layout, tables, entries)),
    buffers: [...new Set(entries.map(({ buffer }) => buffer).filter(Boolean))],
    written: [...new Set(entries.filter(isStorage).map(({ buffer }) => buffer))],
    views: [...new Set(entries.map(({ view }) => view).filter(Boolean))],
  };
}

export { STAGE, createBindGroup, createBindGroupLayout, createPipelineLayout };
