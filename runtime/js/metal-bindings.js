// Bind group layouts, pipeline layouts and bind groups as ready-made Metal table ranges.
//
// Metal has separate buffer, texture and sampler tables for each shader stage. A stage counts only the entries
// it can see, so a bind group holds one list per stage. Slots start at a base that depends on the pipeline layout.
const STAGE = Object.freeze({ vertex: 0, fragment: 1, compute: 2 });
const STAGE_BITS = Object.freeze([1, 2, 4]);
const TABLE_OF_KIND = Object.freeze({ buffer: 'buffers', sampler: 'samplers', texture: 'textures',
  'storage-texture': 'textures' });
const BUFFER_WORDS = 3; // handle, offset low, offset high
const TWO_32 = 2 ** 32;
const NO_GROUP = Object.freeze({ buffers: [], textures: [], samplers: [] });

function createBindGroupLayout({ entries }) {
  let dynamicCount = 0;
  const items = entries.map(({ binding, visibility, kind, type, hasDynamicOffset }) => ({
    binding, visibility, table: TABLE_OF_KIND[kind], isWritten: kind === 'buffer' && type === 'storage',
    dynamicIndex: hasDynamicOffset ? dynamicCount++ : -1,
  }));
  const stages = STAGE_BITS.map((bit) => {
    const tables = { buffers: [], textures: [], samplers: [] };
    items.forEach((item, i) => { if (item.visibility & bit) tables[item.table].push(i); });
    return tables;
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

function stageRanges({ items }, tables, entries) {
  const buffers = new Uint32Array(tables.buffers.length * BUFFER_WORDS);
  const sizes = new Uint32Array(tables.buffers.length);
  const dynamic = [];
  tables.buffers.forEach((i, slot) => {
    const { buffer, offset, size } = entries[i];
    buffers.set([buffer.handle, offset % TWO_32, offset / TWO_32], slot * BUFFER_WORDS);
    sizes[slot] = size;
    if (items[i].dynamicIndex >= 0) dynamic.push({ word: slot * BUFFER_WORDS + 1, index: items[i].dynamicIndex, offset });
  });
  return { buffers, sizes, dynamic,
    textures: Uint32Array.from(tables.textures, (i) => entries[i].view.handle),
    samplers: Uint32Array.from(tables.samplers, (i) => entries[i].sampler.handle) };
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

export { BUFFER_WORDS, STAGE, createBindGroup, createBindGroupLayout, createPipelineLayout };
