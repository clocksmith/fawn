// Bind group layouts, root signatures and bind groups.
//
// The register is the binding and the space is the group. Each group has one table of views and one of samplers, and
// space 7 holds the constants that generated shaders use for values D3D12 does not give them.
import { SHADER_READ, STATE } from './d3d12-states.js';
import { TWO_32 } from './native-stream.js';

const RANGE = Object.freeze({ READ: 0, WRITE: 1, CONSTANTS: 2, SAMPLER: 3 });
const DESCRIBE = Object.freeze({ CONSTANTS: 1, READ_BUFFER: 2, WRITE_BUFFER: 3, READ_TEXTURE: 4, WRITE_TEXTURE: 5, SAMPLER: 6 });
const PARAMETER = Object.freeze({ TABLE: 0, CONSTANTS: 1 });
const VISIBILITY = Object.freeze({ ALL: 0, VERTEX: 1 });
const HIDDEN_SPACE = 7;
const HIDDEN_REGISTER = Object.freeze({ WORKGROUPS: 0, FIRST: 1, IMMEDIATES: 3 });
const ALLOW_INPUT_LAYOUT = 1;
const CONSTANT_ALIGNMENT = 256;
const LARGEST_VIEW = TWO_32 - 4;
// The HLSL generator still declares storage buffers as structured buffers of one word. A raw view has stride 0.
const STORAGE_STRIDE = 4;
const NO_TABLE = -1;

function rangeOf({ kind, type, access }) {
  if (kind === 'sampler') return RANGE.SAMPLER;
  if (kind === 'buffer') return type === 'uniform' ? RANGE.CONSTANTS : type === 'storage' ? RANGE.WRITE : RANGE.READ;
  return kind === 'storage-texture' && access !== 'read-only' ? RANGE.WRITE : RANGE.READ;
}

/** Neighbors with the same type and following registers share one range. Each is type, count, register, offset. */
function mergeRanges(items) {
  const ranges = [];
  for (const { range, binding, slot } of items) {
    const last = ranges.at(-1);
    if (last && last.type === range && last.register + last.count === binding) last.count++;
    else ranges.push({ type: range, count: 1, register: binding, offset: slot });
  }
  return ranges;
}

function createBindGroupLayout({ entries }) {
  const views = [], samplers = [];
  let dynamicCount = 0;
  const items = entries.map((entry) => {
    const range = rangeOf(entry), table = range === RANGE.SAMPLER ? samplers : views;
    const item = { binding: entry.binding, kind: entry.kind, range, slot: table.length, isSampler: range === RANGE.SAMPLER,
      dynamicIndex: entry.hasDynamicOffset ? dynamicCount++ : -1 };
    table.push(item);
    return item;
  });
  return { items, viewCount: views.length, samplerCount: samplers.length, viewRanges: mergeRanges(views), samplerRanges: mergeRanges(samplers) };
}

/** `tables[group]` has the root parameter of each table, and `constants` those of the hidden values. */
function createPipelineLayout(shaders, { bindGroupLayouts, immediateSize }) {
  const parameters = [], tables = [];
  bindGroupLayouts.forEach((layout, group) => {
    const add = (ranges) => {
      if (!ranges?.length) return NO_TABLE;
      return parameters.push([PARAMETER.TABLE, VISIBILITY.ALL, ranges.length,
        ...ranges.flatMap(({ type, count, register, offset }) => [type, count, register, group, offset])]) - 1;
    };
    tables.push({ views: add(layout?.viewRanges), samplers: add(layout?.samplerRanges) });
  });
  const hidden = (visibility, register, count) => parameters.push([PARAMETER.CONSTANTS, visibility, register, HIDDEN_SPACE, count]) - 1;
  const constants = { workgroups: hidden(VISIBILITY.ALL, HIDDEN_REGISTER.WORKGROUPS, 3), first: hidden(VISIBILITY.VERTEX, HIDDEN_REGISTER.FIRST, 2),
    immediates: immediateSize ? hidden(VISIBILITY.ALL, HIDDEN_REGISTER.IMMEDIATES, immediateSize / 4) : NO_TABLE };
  return { root: shaders.root(Uint32Array.of(ALLOW_INPUT_LAYOUT, parameters.length, ...parameters.flat())), tables, constants,
    immediateSize, groupCount: bindGroupLayouts.length };
}

/** Append the descriptor of one entry. `extra` is a dynamic offset. */
function describe(words, item, { buffer, offset, size, view, sampler }, heap, slot, extra = 0) {
  if (item.kind === 'buffer') {
    const start = offset + extra, bytes = Math.min(size, LARGEST_VIEW);
    if (item.range === RANGE.CONSTANTS) {
      words.push(DESCRIBE.CONSTANTS, heap, slot, buffer.handle, start % TWO_32, start / TWO_32, Math.ceil(bytes / CONSTANT_ALIGNMENT) * CONSTANT_ALIGNMENT);
    } else {
      words.push(item.range === RANGE.WRITE ? DESCRIBE.WRITE_BUFFER : DESCRIBE.READ_BUFFER, heap, slot, buffer.handle, start % TWO_32,
        start / TWO_32, bytes, STORAGE_STRIDE);
    }
  } else if (item.isSampler) words.push(DESCRIBE.SAMPLER, heap, slot, ...sampler.words);
  else if (item.range === RANGE.WRITE) words.push(DESCRIBE.WRITE_TEXTURE, heap, slot, ...view.writeWords);
  else words.push(DESCRIBE.READ_TEXTURE, heap, slot, ...view.readWords);
}

const BUFFER_STATE = Object.freeze({ [RANGE.CONSTANTS]: STATE.VERTEX_AND_CONSTANT, [RANGE.READ]: SHADER_READ, [RANGE.WRITE]: STATE.UNORDERED_ACCESS });

function createBindGroup(queue, pools, { layout, entries }) {
  const { items, viewCount, samplerCount } = layout;
  const views = viewCount ? pools.views.allocate(viewCount) : null, samplers = samplerCount ? pools.samplers.allocate(samplerCount) : null;
  const words = [];
  items.forEach((item, i) => {
    const range = item.isSampler ? samplers : views;
    describe(words, item, entries[i], range.heap, range.first + item.slot);
  });
  if (words.length && queue.native.describe(queue.device, Uint32Array.from(words), words.length)) throw queue.nativeError();
  const bufferUses = [], viewUses = [], dynamic = [];
  items.forEach((item, i) => {
    const { buffer, offset, size, view } = entries[i];
    if (buffer) bufferUses.push({ buffer, state: BUFFER_STATE[item.range] });
    if (view) viewUses.push({ view, state: item.range === RANGE.WRITE ? STATE.UNORDERED_ACCESS : SHADER_READ });
    if (item.dynamicIndex >= 0) dynamic.push({ item, entry: { buffer, offset, size }, index: item.dynamicIndex });
  });
  return { views, samplers, bufferUses, viewUses, dynamic, visibleViews: null, visibleSamplers: null };
}

function releaseBindGroup(pools, { views, samplers }) {
  if (views) pools.views.release(views);
  if (samplers) pools.samplers.release(samplers);
}

export { NO_TABLE, createBindGroup, createBindGroupLayout, createPipelineLayout, describe, releaseBindGroup };
