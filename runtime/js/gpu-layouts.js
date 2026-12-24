// GPUBindGroupLayout and GPUPipelineLayout. Equal layouts share one record, so later checks compare identity.
import { requireFormatFeature, requireUsable } from './gpu-core.js';
import { GPUShaderStage } from './gpu-constants.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState } from './gpu-object.js';
import { TEXTURE_FORMAT_NAMES } from './texture-formats.js';
import { VIEW_DIMENSIONS } from './gpu-texture.js';
import { required, toDictionary, toEnum, toLabel, toSequence, toU32, toU64 } from './webidl.js';

const { VERTEX, FRAGMENT, COMPUTE } = GPUShaderStage;
const ALL_STAGES = VERTEX | FRAGMENT | COMPUTE;
const BUFFER_TYPES = Object.freeze(new Set(['uniform', 'storage', 'read-only-storage']));
const SAMPLER_TYPES = Object.freeze(new Set(['filtering', 'non-filtering', 'comparison']));
const SAMPLE_TYPES = Object.freeze(new Set(['float', 'unfilterable-float', 'depth', 'sint', 'uint']));
const STORAGE_ACCESS = Object.freeze(new Set(['write-only', 'read-only', 'read-write']));
const IMMEDIATE_ALIGNMENT = 4;
// An external texture counts as its planes plus the sampler and parameters a decoder needs.
const EXTERNAL_TEXTURE_COST = Object.freeze({ sampledTextures: 4, samplers: 1, uniformBuffers: 1 });
const EXTERNAL_TEXTURE_FIELDS = Object.freeze({ sampleType: 'float', viewDimension: '2d', multisampled: false });

class GPUBindGroupLayout extends GPUObjectBase {}
defineInterface(GPUBindGroupLayout);
class GPUPipelineLayout extends GPUObjectBase {}
defineInterface(GPUPipelineLayout);

// === Entry conversion ===

function convertEntry(core, value, path) {
  const raw = toDictionary(value, path);
  const entry = {
    binding: toU32(required(raw.binding, `${path}.binding`), `${path}.binding`),
    visibility: 0, kind: '', external: false, memberCount: 0,
  };
  const pick = (source, name, values, fallback, at) =>
    source[name] === undefined ? fallback : toEnum(source[name], values, `${at}.${name}`);
  if (raw.buffer !== undefined) {
    const at = `${path}.buffer`;
    const buffer = toDictionary(raw.buffer, at);
    Object.assign(entry, {
      kind: 'buffer', memberCount: entry.memberCount + 1,
      hasDynamicOffset: Boolean(buffer.hasDynamicOffset),
      minBindingSize: buffer.minBindingSize === undefined ? 0 : toU64(buffer.minBindingSize, `${at}.minBindingSize`),
      type: pick(buffer, 'type', BUFFER_TYPES, 'uniform', at),
    });
  }
  if (raw.externalTexture !== undefined) {
    toDictionary(raw.externalTexture, `${path}.externalTexture`);
    Object.assign(entry, EXTERNAL_TEXTURE_FIELDS, {
      kind: 'texture',
      external: true,
      memberCount: entry.memberCount + 1,
    });
  }
  if (raw.sampler !== undefined) {
    const at = `${path}.sampler`;
    Object.assign(entry, { kind: 'sampler', memberCount: entry.memberCount + 1,
      type: pick(toDictionary(raw.sampler, at), 'type', SAMPLER_TYPES, 'filtering', at) });
  }
  if (raw.storageTexture !== undefined) {
    const at = `${path}.storageTexture`;
    const texture = toDictionary(raw.storageTexture, at);
    Object.assign(entry, {
      kind: 'storage-texture',
      memberCount: entry.memberCount + 1,
      access: pick(texture, 'access', STORAGE_ACCESS, 'write-only', at),
      format: requireFormatFeature(
        core,
        toEnum(required(texture.format, `${at}.format`), TEXTURE_FORMAT_NAMES, `${at}.format`),
        `${at}.format`
      ),
      viewDimension: pick(texture, 'viewDimension', VIEW_DIMENSIONS, '2d', at),
    });
  }
  if (raw.texture !== undefined) {
    const at = `${path}.texture`;
    const texture = toDictionary(raw.texture, at);
    Object.assign(entry, {
      kind: 'texture', memberCount: entry.memberCount + 1, multisampled: Boolean(texture.multisampled),
      sampleType: pick(texture, 'sampleType', SAMPLE_TYPES, 'float', at),
      viewDimension: pick(texture, 'viewDimension', VIEW_DIMENSIONS, '2d', at),
    });
  }
  entry.visibility = toU32(required(raw.visibility, `${path}.visibility`), `${path}.visibility`);
  return entry;
}

// === Validation ===

function validateEntry(core, entry, path) {
  const { binding, visibility, kind, memberCount } = entry;
  if (memberCount !== 1) {
    failValidation(path, 'needs exactly one of buffer, sampler, texture, storageTexture and externalTexture');
  }
  if (binding >= core.limits.maxBindingsPerBindGroup) {
    failValidation(
      `${path}.binding`,
      `${binding} must be below maxBindingsPerBindGroup (${core.limits.maxBindingsPerBindGroup})`
    );
  }
  if ((visibility & ~ALL_STAGES) !== 0) {
    failValidation(`${path}.visibility`, `0x${visibility.toString(16)} is not a set of shader stages`);
  }
  const isVertexVisible = (visibility & VERTEX) !== 0;
  if (kind === 'buffer' && entry.type === 'storage' && isVertexVisible) {
    failValidation(`${path}.visibility`, 'vertex shaders cannot use writable storage buffers');
  }
  if (kind === 'texture' && entry.multisampled) {
    if (entry.viewDimension !== '2d') failValidation(`${path}.texture.viewDimension`, 'must be 2d when multisampled');
    if (entry.sampleType === 'float') {
      failValidation(`${path}.texture.sampleType`, 'must not be float when multisampled');
    }
  }
  if (kind === 'storage-texture') {
    const { access, format, viewDimension } = entry;
    if (isVertexVisible && access !== 'read-only') {
      failValidation(`${path}.visibility`, 'vertex shaders cannot write storage textures');
    }
    if (viewDimension.startsWith('cube')) {
      failValidation(`${path}.storageTexture.viewDimension`, 'cube dimensions are not allowed');
    }
    const { available, storage } = core.format(format); // an automatic layout can name a format the device lacks
    if (!available || !storage[access]) {
      failValidation(`${path}.storageTexture.format`, `${format} does not support ${access} access`);
    }
  }
}

/** Count binding slots per stage and dynamic buffers over a list of layouts, and compare them with the limits. */
function validateSlotCounts(core, entryLists, path) {
  const { limits } = core;
  let dynamicUniform = 0;
  let dynamicStorage = 0;
  const stages = [VERTEX, FRAGMENT, COMPUTE].map(stage => ({
    stage,
    uniform: 0,
    storage: 0,
    sampler: 0,
    texture: 0,
    storageTexture: 0,
  }));
  for (const entries of entryLists) {
    for (const entry of entries) {
      if (entry.kind === 'buffer' && entry.hasDynamicOffset) {
        entry.type === 'uniform' ? dynamicUniform++ : dynamicStorage++;
      }
      for (const count of stages) {
        if ((entry.visibility & count.stage) === 0) continue;
        if (entry.external) {
          count.texture += EXTERNAL_TEXTURE_COST.sampledTextures;
          count.sampler += EXTERNAL_TEXTURE_COST.samplers;
          count.uniform += EXTERNAL_TEXTURE_COST.uniformBuffers;
        } else if (entry.kind === 'buffer') entry.type === 'uniform' ? count.uniform++ : count.storage++;
        else if (entry.kind === 'sampler') count.sampler++;
        else if (entry.kind === 'texture') count.texture++;
        else count.storageTexture++;
      }
    }
  }
  const check = (count, limit) => {
    if (count > limits[limit]) failValidation(path, `${count} bindings exceed ${limit} (${limits[limit]})`);
  };
  check(dynamicUniform, 'maxDynamicUniformBuffersPerPipelineLayout');
  check(dynamicStorage, 'maxDynamicStorageBuffersPerPipelineLayout');
  for (const count of stages) {
    check(count.uniform, 'maxUniformBuffersPerShaderStage');
    check(count.sampler, 'maxSamplersPerShaderStage');
    check(count.texture, 'maxSampledTexturesPerShaderStage');
    check(count.storage, 'maxStorageBuffersPerShaderStage');
    check(count.storageTexture, 'maxStorageTexturesPerShaderStage');
    if (count.stage === VERTEX) {
      check(count.storage, 'maxStorageBuffersInVertexStage');
      check(count.storageTexture, 'maxStorageTexturesInVertexStage');
    } else if (count.stage === FRAGMENT) {
      check(count.storage, 'maxStorageBuffersInFragmentStage');
      check(count.storageTexture, 'maxStorageTexturesInFragmentStage');
    }
  }
}

// === Shared records ===

const KEY_FIELDS = Object.freeze([
  'binding', 'visibility', 'kind', 'external', 'type', 'hasDynamicOffset', 'minBindingSize', 'sampleType',
  'viewDimension', 'multisampled', 'access', 'format',
]);
const layoutKey = entries => entries.map(entry => KEY_FIELDS.map(field => entry[field] ?? '').join(',')).join(';');

/** The one record for this list of sorted, validated entries. It owns the driver layout. */
function sharedLayout(core, entries, label) {
  const key = layoutKey(entries);
  const known = core.layouts.get(key)?.deref();
  if (known !== undefined) return known;
  const record = {
    entries, native: core.driver.createBindGroupLayout({ label, entries }),
    indices: new Map(entries.map((entry, i) => [entry.binding, i])),
    // Indices of entries with a dynamic offset, in binding order.
    dynamic: entries.flatMap((entry, i) => (entry.kind === 'buffer' && entry.hasDynamicOffset ? [i] : [])),
  };
  core.layouts.set(key, new WeakRef(record));
  core.releaseWhenUnused(record, 'releaseBindGroupLayout', record.native);
  return record;
}

/**
 * State of a bind group layout. `token` is what makes two layouts group-equivalent: the shared record, or for
 * an automatic layout an object private to its pipeline.
 */
function layoutState(core, label, shared, token) {
  return { kind: KIND.BIND_GROUP_LAYOUT, label, device: core, valid: shared !== null, shared, token };
}

function createBindGroupLayout(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const entries = toSequence(
    required(raw.entries, 'descriptor.entries'),
    'descriptor.entries',
    (item, path) => convertEntry(core, item, path)
  );
  let shared = null;
  if (!core.isLost) {
    try {
      const seen = new Set();
      entries.forEach((entry, i) => {
        validateEntry(core, entry, `descriptor.entries[${i}]`);
        if (seen.has(entry.binding)) {
          failValidation(`descriptor.entries[${i}].binding`, `${entry.binding} is used twice`);
        }
        seen.add(entry.binding);
      });
      validateSlotCounts(core, [entries], 'descriptor.entries');
      shared = sharedLayout(core, entries.sort((a, b) => a.binding - b.binding), label);
    } catch (error) {
      core.capture(error);
    }
  }
  return new GPUBindGroupLayout(CONSTRUCT, layoutState(core, label, shared, shared));
}

const wrapLayout = state => new GPUBindGroupLayout(CONSTRUCT, state);

/** Pipeline layout state from group layout states (null for unused or empty groups). */
function pipelineLayoutState(core, label, groups, immediateSize) {
  while (groups.length > 0 && groups[groups.length - 1] === null) groups.pop();
  const native = core.driver.createPipelineLayout({
    label, bindGroupLayouts: groups.map(group => group && group.shared.native), immediateSize,
  });
  const state = { kind: KIND.PIPELINE_LAYOUT, label, device: core, valid: true, native, groups, immediateSize };
  core.releaseWhenUnused(state, 'releasePipelineLayout', native);
  return state;
}

function createPipelineLayout(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const layouts = toSequence(
    required(raw.bindGroupLayouts, 'descriptor.bindGroupLayouts'),
    'descriptor.bindGroupLayouts',
    (item, path) =>
      item === null || item === undefined ? null : requireState(item, KIND.BIND_GROUP_LAYOUT, path)
  );
  const immediateSize = raw.immediateSize === undefined ? 0 : toU32(raw.immediateSize, 'descriptor.immediateSize');
  if (!core.isLost) {
    try {
      const { maxBindGroups, maxImmediateSize } = core.limits;
      if (layouts.length > maxBindGroups) {
        failValidation(
          'descriptor.bindGroupLayouts',
          `${layouts.length} exceed maxBindGroups (${maxBindGroups})`
        );
      }
      layouts.forEach((layout, i) => {
        if (layout === null) return;
        requireUsable(layout, core, `descriptor.bindGroupLayouts[${i}]`);
        if (layout.token !== layout.shared) {
          failValidation(
            `descriptor.bindGroupLayouts[${i}]`,
            'belongs to a pipeline with an automatic layout'
          );
        }
      });
      validateSlotCounts(
        core,
        layouts.flatMap(layout => (layout === null ? [] : [layout.shared.entries])),
        'descriptor.bindGroupLayouts'
      );
      if (immediateSize % IMMEDIATE_ALIGNMENT !== 0) {
        failValidation('descriptor.immediateSize', 'must be a multiple of 4');
      }
      if (immediateSize > maxImmediateSize) {
        failValidation(
          'descriptor.immediateSize',
          `${immediateSize} exceeds maxImmediateSize (${maxImmediateSize})`
        );
      }
      const groups = layouts.map(layout => (layout === null || layout.shared.entries.length === 0 ? null : layout));
      return new GPUPipelineLayout(CONSTRUCT, pipelineLayoutState(core, label, groups, immediateSize));
    } catch (error) {
      core.capture(error);
    }
  }
  return new GPUPipelineLayout(CONSTRUCT, {
    kind: KIND.PIPELINE_LAYOUT,
    label,
    device: core,
    valid: false,
    native: null,
    groups: [],
    immediateSize,
  });
}

export {
  EXTERNAL_TEXTURE_FIELDS, GPUBindGroupLayout, GPUPipelineLayout, createBindGroupLayout, createPipelineLayout,
  layoutState, pipelineLayoutState, sharedLayout, validateEntry, validateSlotCounts, wrapLayout,
};
