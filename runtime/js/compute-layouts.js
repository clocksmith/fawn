// Device-local explicit compute layouts. Auto layouts retain their pipeline-exclusive identity.
export function createComputeLayouts(invalid, assertOpen, errors) {
  const groups = new WeakMap();
  const pipelines = new WeakMap();

  function storageEntry(entry) {
    const { binding, visibility, buffer } = entry;
    if (!Number.isInteger(binding) || binding < 0 || binding >= 1000 ||
        !Number.isInteger(visibility) || visibility < 0 || visibility > 7) {
      invalid('bindGroupLayout.entries', 'binding index or visibility exceeds the supported limit');
    }
    if (!buffer || entry.sampler || entry.texture || entry.storageTexture || entry.externalTexture ||
        !['storage', 'read-only-storage'].includes(buffer.type) || buffer.hasDynamicOffset) {
      invalid('bindGroupLayout.entries', 'expected one static storage buffer layout');
    }
    const minBindingSize = buffer.minBindingSize ?? 0;
    if (!Number.isSafeInteger(minBindingSize) || minBindingSize < 0) {
      invalid('bindGroupLayout.entries', 'invalid minimum binding size');
    }
    return { binding, visibility, minBindingSize, access: buffer.type === 'storage' ? 'read_write' : 'read' };
  }

  function createBindGroupLayout({ label = '', entries }) {
    assertOpen();
    const handle = { label: String(label) };
    const items = [...entries];
    try {
      const normalized = items.map(storageEntry).sort((a, b) => a.binding - b.binding);
      if (normalized.some((entry, i) => i && normalized[i - 1].binding === entry.binding)) {
        invalid('bindGroupLayout.entries', 'duplicate storage binding');
      }
      groups.set(handle, { entries: normalized, signature: JSON.stringify(normalized) });
    } catch (error) {
      if (!error.code) throw error;
      errors.validation(error.message);
    }
    return handle;
  }

  function createPipelineLayout({ label = '', bindGroupLayouts }) {
    assertOpen();
    const handle = { label: String(label) };
    const slots = [...bindGroupLayouts];
    try {
      if (slots.length > 4 || slots.some(group => group !== null && !groups.has(group))) {
        invalid('pipelineLayout.bindGroupLayouts', 'expected up to four layouts from this device');
      }
      for (const stage of [1, 2, 4]) {
        let storage = 0;
        for (const group of slots) storage += groups.get(group)?.entries.filter(e => e.visibility & stage).length ?? 0;
        if (storage > 8) invalid('pipelineLayout.bindGroupLayouts', 'storage count exceeds the per-stage limit');
      }
      pipelines.set(handle, slots);
    } catch (error) { errors.validation(error.message); }
    return handle;
  }

  function validateShader(layout, bindings) {
    const slots = pipelines.get(layout);
    if (!slots) invalid('pipeline.layout', 'expected an explicit pipeline layout from this device');
    for (const binding of bindings) {
      const entry = groups.get(slots[binding.group])?.entries.find(item => item.binding === binding.binding);
      if (!entry || !(entry.visibility & 4) || entry.access !== binding.access ||
          (entry.minBindingSize > 0 && entry.minBindingSize < 4)) {
        invalid('pipeline.layout', 'storage binding is incompatible with the shader');
      }
    }
  }

  function compatible(a, b) {
    if (a === b) return true;
    const explicit = groups.get(a);
    return explicit !== undefined && explicit.signature === groups.get(b)?.signature;
  }
  return { createBindGroupLayout, createPipelineLayout, validateShader, compatible,
    entries: handle => groups.get(handle)?.entries, slots: handle => pipelines.get(handle) };
}
