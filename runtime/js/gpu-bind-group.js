// GPUBindGroup: resource checks, and the usage summary that encoders and submit work from.
import { GPUBufferUsage, GPUTextureUsage } from './gpu-constants.js';
import { describe, requireUsable } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, readState, requireState } from './gpu-object.js';
import { IDENTITY_SWIZZLE, defaultView } from './gpu-texture.js';
import { USAGE, aliasesWritable } from './gpu-usage.js';
import { required, toDictionary, toLabel, toSequence, toU32, toU64 } from './webidl.js';

const { UNIFORM, STORAGE } = GPUBufferUsage;
const { TEXTURE_BINDING, STORAGE_BINDING } = GPUTextureUsage;
const STORAGE_SIZE_ALIGNMENT = 4;
const NO_BINDINGS = Object.freeze([]);
const STORAGE_USAGE = Object.freeze({
  'write-only': USAGE.WRITE_ONLY_STORAGE, 'read-write': USAGE.STORAGE, 'read-only': USAGE.READ,
});

class GPUBindGroup extends GPUObjectBase {}
defineInterface(GPUBindGroup);

/** Convert one entry, including the interface or buffer dictionary in its resource. */
function convertEntry(value, path) {
  const raw = toDictionary(value, path);
  const bindingPath = `${path}.binding`, resourcePath = `${path}.resource`;
  const binding = toU32(required(raw.binding, bindingPath), bindingPath);
  const resource = required(raw.resource, resourcePath);
  const state = readState(resource);
  if (state !== undefined) {
    switch (state.kind) {
    case KIND.SAMPLER: case KIND.TEXTURE_VIEW: case KIND.TEXTURE: case KIND.EXTERNAL_TEXTURE: case KIND.BUFFER:
      return { binding, path, state, offset: 0, size: undefined };
    default: throw new TypeError(`${resourcePath}: is not a resource that can be bound`);
    }
  }
  const fields = toDictionary(resource, resourcePath);
  const bufferPath = `${resourcePath}.buffer`;
  const buffer = requireState(required(fields.buffer, bufferPath), KIND.BUFFER, bufferPath);
  const rawOffset = fields.offset;
  const offset = rawOffset === undefined ? 0 : toU64(rawOffset, `${resourcePath}.offset`);
  const rawSize = fields.size;
  const size = rawSize === undefined ? undefined : toU64(rawSize, `${resourcePath}.size`);
  return { binding, path, state: buffer, offset, size };
}

// === Checks per kind ===

function bindBuffer(core, layout, { state, offset, size: requested, path }) {
  if (state.kind !== KIND.BUFFER) failValidation(path, 'the layout expects a buffer');
  requireUsable(state, core, path);
  const { limits } = core;
  const isUniform = layout.type === 'uniform';
  const size = requested ?? Math.max(0, state.size - offset);
  if ((state.usage & (isUniform ? UNIFORM : STORAGE)) === 0) {
    failValidation(path, `${describe(state, 'buffer')} needs the ${isUniform ? 'UNIFORM' : 'STORAGE'} usage`);
  }
  if (offset + size > state.size) {
    failValidation(path, `the range ${offset}+${size} is outside the buffer (${state.size} bytes)`);
  }
  if (size === 0) failValidation(path, 'the bound size must not be zero');
  const alignment = isUniform ? limits.minUniformBufferOffsetAlignment : limits.minStorageBufferOffsetAlignment;
  if (offset % alignment !== 0) failValidation(path, `offset ${offset} must be a multiple of ${alignment}`);
  const maxSize = isUniform ? limits.maxUniformBufferBindingSize : limits.maxStorageBufferBindingSize;
  if (size > maxSize) failValidation(path, `${size} bytes exceed the largest binding (${maxSize})`);
  if (!isUniform && size % STORAGE_SIZE_ALIGNMENT !== 0) {
    failValidation(path, 'a storage binding size must be a multiple of 4');
  }
  if (size < layout.minBindingSize) {
    failValidation(path, `${size} bytes are below minBindingSize (${layout.minBindingSize})`);
  }
  return size;
}

function bindSampler(core, layout, { state, path }) {
  if (state.kind !== KIND.SAMPLER) failValidation(path, 'the layout expects a sampler');
  requireUsable(state, core, path);
  if (state.isComparison !== (layout.type === 'comparison')) {
    failValidation(
      path,
      layout.type === 'comparison' ? 'needs a comparison sampler' : 'must not be a comparison sampler'
    );
  }
  if (layout.type === 'non-filtering' && state.isFiltering) failValidation(path, 'must be a non-filtering sampler');
}

/** Sample types a view's format can satisfy. */
function matchesSampleType(core, view, sampleType) {
  const caps = core.format(view.format);
  const { info } = caps;
  if (!info.hasColor) {
    if (info.hasDepth && info.hasStencil) return false;
    return info.hasDepth ? sampleType === 'depth' || sampleType === 'unfilterable-float' : sampleType === 'uint';
  }
  if (sampleType === 'float') return caps.filterable;
  if (sampleType === 'unfilterable-float') {
    return info.sampleType === 'float' || info.sampleType === 'unfilterable-float';
  }
  return info.sampleType === sampleType;
}

function toView(core, { state, path }) {
  if (state.kind === KIND.TEXTURE) {
    requireUsable(state, core, path);
    return defaultView(state);
  }
  if (state.kind !== KIND.TEXTURE_VIEW) failValidation(path, 'the layout expects a texture view');
  requireUsable(state, core, path);
  return state;
}

function bindTexture(core, layout, entry) {
  const { path } = entry;
  const view = toView(core, entry);
  if (view.dimension !== layout.viewDimension) {
    failValidation(path, `the view is ${view.dimension}, the layout expects ${layout.viewDimension}`);
  }
  if (layout.kind === 'texture') {
    if ((view.usage & TEXTURE_BINDING) === 0) failValidation(path, 'the view needs the TEXTURE_BINDING usage');
    if ((view.texture.sampleCount > 1) !== layout.multisampled) {
      failValidation(path, layout.multisampled ? 'needs a multisampled texture' : 'must not be multisampled');
    }
    if (!matchesSampleType(core, view, layout.sampleType)) {
      failValidation(path, `${view.format} cannot be read as ${layout.sampleType}`);
    }
    return view;
  }
  if ((view.usage & STORAGE_BINDING) === 0) failValidation(path, 'the view needs the STORAGE_BINDING usage');
  if (view.format !== layout.format) {
    failValidation(path, `the view is ${view.format}, the layout expects ${layout.format}`);
  }
  if (view.mipLevelCount !== 1) failValidation(path, 'a storage texture view must have one mip level');
  if (view.swizzle !== IDENTITY_SWIZZLE) failValidation(path, 'a storage texture view cannot be swizzled');
  return view;
}

/** An external texture binding takes an external texture, or an ordinary 2d float view. */
function bindExternalTexture(core, layout, entry) {
  const { state, path } = entry;
  if (state.kind === KIND.EXTERNAL_TEXTURE) {
    requireUsable(state, core, path);
    return state.view;
  }
  const view = bindTexture(core, layout, entry);
  if (!['rgba8unorm', 'bgra8unorm', 'rgba16float'].includes(view.format)) {
    failValidation(path, `${view.format} cannot be an external texture`);
  }
  if (view.mipLevelCount !== 1) failValidation(path, 'an external texture view must have one mip level');
  return view;
}

// === Creation ===

function bindEntries(core, state, layout, entries) {
  const { shared } = layout;
  if (entries.length !== shared.entries.length) {
    failValidation('descriptor.entries', `has ${entries.length} entries, the layout has ${shared.entries.length}`);
  }
  const bound = new Array(entries.length).fill(null);
  const buffers = new Array(entries.length), sizes = new Array(entries.length);
  let bufferCount = 0;
  for (const entry of entries) {
    const index = shared.indices.get(entry.binding);
    if (index === undefined) failValidation(entry.path, `the layout has no binding ${entry.binding}`);
    if (bound[index] !== null) failValidation(entry.path, `binding ${entry.binding} is given twice`);
    const slot = shared.entries[index];
    const native = { binding: entry.binding, buffer: null, offset: 0, size: 0, sampler: null, view: null };
    if (slot.kind === 'buffer') {
      const { state: buffer, offset } = entry;
      const size = bindBuffer(core, slot, entry);
      native.buffer = buffer.native;
      native.offset = offset;
      native.size = size;
      sizes[index] = size;
      buffers[bufferCount++] = {
        buffer, offset, size, visibility: slot.visibility, usage: slot.type === 'storage' ? USAGE.STORAGE : USAGE.READ,
        dynamicIndex: shared.dynamic.indexOf(index),
      };
    } else if (slot.kind === 'sampler') {
      bindSampler(core, slot, entry);
      native.sampler = entry.state.native;
      state.references.push(entry.state);
    } else {
      const view = slot.external ? bindExternalTexture(core, slot, entry) : bindTexture(core, slot, entry);
      native.view = view.native;
      state.views.push({
        view,
        visibility: slot.visibility,
        usage: slot.kind === 'texture' ? USAGE.READ : STORAGE_USAGE[slot.access],
      });
    }
    bound[index] = native;
  }
  buffers.length = bufferCount;
  state.buffers = buffers;
  state.sizes = sizes;
  return bound;
}

// One direct dispatch with just this group needs no usage map if each buffer occurs once
// and there are no texture views. Dynamic offsets cannot make distinct buffers overlap.
function repeatsBuffer(buffers) {
  for (let i = 1; i < buffers.length; i++) {
    for (let j = 0; j < i; j++) if (buffers[i].buffer === buffers[j].buffer) return true;
  }
  return false;
}

function createBindGroup(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const entries = toSequence(required(raw.entries, 'descriptor.entries'), 'descriptor.entries', convertEntry);
  const layout = requireState(required(raw.layout, 'descriptor.layout'), KIND.BIND_GROUP_LAYOUT, 'descriptor.layout');
  const state = {
    kind: KIND.BIND_GROUP, label, device: core, valid: false, native: null, layout, token: layout.token,
    // `sizes` is parallel to the layout's entries. `references` keeps samplers alive.
    buffers: NO_BINDINGS, views: [], sizes: NO_BINDINGS, references: [],
    hasWritable: false, needsOwnScopeCheck: false, aliases: false, lastRecorder: null,
    submitEpoch: 0, // resourceEpoch of the last passed submit check
  };
  if (core.isLost) return new GPUBindGroup(CONSTRUCT, state);
  try {
    requireUsable(layout, core, 'descriptor.layout');
    const bound = bindEntries(core, state, layout, entries);
    state.hasWritable =
      state.buffers.some(({ usage }) => usage !== USAGE.READ) ||
      state.views.some(({ usage }) => usage !== USAGE.READ);
    state.needsOwnScopeCheck = state.hasWritable && (state.views.length !== 0 || repeatsBuffer(state.buffers));
    state.aliases = state.needsOwnScopeCheck && aliasesWritable([state], null);
    // Bound to something destroyed, the group is valid but can never be submitted, so the driver has no part in it.
    const isAlive =
      state.buffers.every(({ buffer }) => !buffer.destroyed) &&
      state.views.every(({ view }) => !view.texture.destroyed);
    if (isAlive) {
      state.native = core.driver.createBindGroup({ label, layout: layout.shared.native, entries: bound });
      core.releaseWhenUnused(state, 'releaseBindGroup', state.native);
    }
    state.valid = true;
  } catch (error) {
    core.capture(error);
  }
  return new GPUBindGroup(CONSTRUCT, state);
}

/** Hand the driver's part of a bind group back now, not at garbage collection. The group is invalid afterwards. */
function releaseBindGroup(group) {
  const state = requireState(group, KIND.BIND_GROUP, 'group'), { native } = state;
  if (native === null) return;
  state.valid = false;
  state.native = null;
  state.submitEpoch = 0; // command buffers that use it must be refused
  state.device.releaseNow(state, 'releaseBindGroup', native);
}

export { GPUBindGroup, createBindGroup, releaseBindGroup };
