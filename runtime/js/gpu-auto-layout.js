// Default pipeline layouts: `layout: "auto"` derives bind group layouts from what the shader stages use.
import { failValidation } from './gpu-errors.js';
import {
  EXTERNAL_TEXTURE_FIELDS, layoutState, pipelineLayoutState, sharedLayout, validateEntry, validateSlotCounts,
} from './gpu-layouts.js';
import { STAGE_BIT } from './gpu-shader.js';

const BLANK_ENTRY = Object.freeze({ hasDynamicOffset: false, external: false, memberCount: 1 });

function entryFor(used, visibility) {
  const { binding } = used;
  switch (used.kind) {
    case 'buffer':
      return {
        ...BLANK_ENTRY,
        binding,
        visibility,
        kind: 'buffer',
        type: used.type,
        minBindingSize: used.minBindingSize,
      };
    case 'sampler':
      return { ...BLANK_ENTRY, binding, visibility, kind: 'sampler', type: used.type };
    case 'texture':
      return {
        ...BLANK_ENTRY,
        binding,
        visibility,
        kind: 'texture',
        sampleType: used.sampleType,
        viewDimension: used.viewDimension,
        multisampled: used.multisampled,
      };
    case 'storage-texture':
      return {
        ...BLANK_ENTRY,
        binding,
        visibility,
        kind: 'storage-texture',
        access: used.access,
        format: used.format,
        viewDimension: used.viewDimension,
      };
    default:
      return {
        ...BLANK_ENTRY,
        ...EXTERNAL_TEXTURE_FIELDS,
        binding,
        visibility,
        kind: 'texture',
        external: true,
      };
  }
}

/** Widen `entry` so it also serves `other`, or return false when both cannot share one binding. */
function mergeEntry(entry, other) {
  if (entry.kind !== other.kind || entry.external !== other.external) return false;
  switch (entry.kind) {
  case 'buffer':
    if (entry.type !== other.type) return false;
    entry.minBindingSize = Math.max(entry.minBindingSize, other.minBindingSize);
    break;
  case 'sampler':
    if (entry.type !== other.type) return false;
    break;
  case 'texture': {
    if (entry.viewDimension !== other.viewDimension || entry.multisampled !== other.multisampled) return false;
    if (entry.sampleType !== other.sampleType) {
      if (!entry.sampleType.endsWith('float') || !other.sampleType.endsWith('float')) return false;
      entry.sampleType = 'float'; // one of the stages samples it
    }
    break;
  }
  default:
    if (entry.format !== other.format || entry.viewDimension !== other.viewDimension) return false;
    if (entry.access !== other.access) {
      if (entry.access === 'read-only' || other.access === 'read-only') return false;
      entry.access = 'read-write';
    }
  }
  entry.visibility |= other.visibility;
  return true;
}

/** A filtering sampler may only read float textures, so one used with depth or integer textures must not filter. */
function resolveSamplers(groups, stages) {
  for (const { reflection } of stages) {
    const entryOf = index => {
      const { group, binding } = reflection.bindings[index];
      return groups[group].get(binding);
    };
    for (const [texture, sampler] of reflection.samplingPairs) {
      const entry = entryOf(sampler);
      const { external, sampleType } = entryOf(texture);
      if (entry.type === 'filtering' && !external && sampleType !== 'float') entry.type = 'non-filtering';
    }
  }
}

function collectEntries(core, stages) {
  const groups = [];
  let immediateSize = 0;
  for (const { stage, reflection } of stages) {
    immediateSize = Math.max(immediateSize, reflection.immediateSize);
    for (const used of reflection.bindings) {
      const at = `@group(${used.group}) @binding(${used.binding})`;
      if (used.group >= core.limits.maxBindGroups) {
        failValidation(at, `the group must be below maxBindGroups (${core.limits.maxBindGroups})`);
      }
      const group = (groups[used.group] ??= new Map());
      const entry = entryFor(used, STAGE_BIT[stage]);
      const known = group.get(used.binding);
      if (known === undefined) group.set(used.binding, entry);
      else if (!mergeEntry(known, entry)) failValidation(at, 'the stages use it in different ways');
    }
  }
  resolveSamplers(groups, stages);
  if (immediateSize > core.limits.maxImmediateSize) {
    failValidation(
      'layout',
      `${immediateSize} bytes of immediates exceed maxImmediateSize (${core.limits.maxImmediateSize})`
    );
  }
  return {
    groups: Array.from(groups, group =>
      [...(group ?? new Map()).values()].sort((a, b) => a.binding - b.binding)
    ),
    immediateSize,
  };
}

/** Build the default layout of a pipeline. Its bind group layouts only match bind groups made from them. */
function createAutoLayout(core, label, stages) {
  const { groups, immediateSize } = collectEntries(core, stages);
  for (const entries of groups) {
    entries.forEach(entry => validateEntry(core, entry, `layout: @binding(${entry.binding})`));
  }
  validateSlotCounts(core, groups, 'layout');
  const tokens = new Map(); // equal groups of one pipeline stay interchangeable
  const states = groups.map(entries => {
    if (entries.length === 0) return null;
    const shared = sharedLayout(core, entries, '');
    if (!tokens.has(shared)) tokens.set(shared, { pipelineOnly: true });
    return layoutState(core, '', shared, tokens.get(shared));
  });
  const state = pipelineLayoutState(core, label, states, immediateSize);
  state.emptyToken = { pipelineOnly: true };
  return state;
}

export { createAutoLayout };
