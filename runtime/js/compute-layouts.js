const VIEW_DIMENSIONS = ['1d', '2d', '2d-array', 'cube', 'cube-array', '3d'];
const SAMPLE_TYPES = ['float', 'unfilterable-float', 'depth', 'sint', 'uint'];

// Normalize one GPUBindGroupLayoutEntry of any binding kind. Backends translate `type`.
export function bindingLayoutEntry(entry, invalid) {
  const { binding, visibility } = entry;
  if (!Number.isInteger(binding) || binding < 0 || binding >= 1000 ||
      !Number.isInteger(visibility) || visibility < 0 || visibility > 7) {
    invalid('bindGroupLayout.entries', 'binding index or visibility exceeds the supported limit');
  }
  const kinds = ['buffer', 'sampler', 'texture', 'storageTexture', 'externalTexture']
    .filter(key => entry[key] !== undefined);
  if (kinds.length !== 1 || kinds[0] === 'externalTexture') {
    invalid('bindGroupLayout.entries', 'expected exactly one buffer, sampler, texture or storage texture layout');
  }
  const common = { binding, visibility };
  if (entry.buffer) {
    const { type = 'uniform', hasDynamicOffset = false, minBindingSize = 0 } = entry.buffer;
    if (!['uniform', 'storage', 'read-only-storage'].includes(type)) {
      invalid('bindGroupLayout.entries', 'unknown buffer type');
    }
    if (!Number.isSafeInteger(minBindingSize) || minBindingSize < 0) {
      invalid('bindGroupLayout.entries', 'invalid minimum binding size');
    }
    if (type === 'storage' && visibility & 1) invalid('bindGroupLayout.entries', 'vertex stages cannot write storage');
    return { ...common, type, hasDynamicOffset: Boolean(hasDynamicOffset), minBindingSize,
      access: type === 'storage' ? 'read_write' : 'read' };
  }
  if (entry.sampler) {
    const { type = 'filtering' } = entry.sampler;
    if (!['filtering', 'non-filtering', 'comparison'].includes(type)) {
      invalid('bindGroupLayout.entries', 'unknown sampler type');
    }
    return { ...common, type: type === 'comparison' ? 'comparison-sampler' : 'sampler', samplerType: type };
  }
  if (entry.texture) {
    const { sampleType = 'float', viewDimension = '2d', multisampled = false } = entry.texture;
    if (!SAMPLE_TYPES.includes(sampleType) || !VIEW_DIMENSIONS.includes(viewDimension) ||
        (multisampled && (viewDimension !== '2d' || sampleType === 'float'))) {
      invalid('bindGroupLayout.entries', 'invalid texture binding layout');
    }
    return { ...common, type: 'texture', sampleType, viewDimension, multisampled: Boolean(multisampled) };
  }
  const { access = 'write-only', format, viewDimension = '2d' } = entry.storageTexture;
  if (!['write-only', 'read-only', 'read-write'].includes(access) || typeof format !== 'string' ||
      !VIEW_DIMENSIONS.includes(viewDimension) || viewDimension.startsWith('cube')) {
    invalid('bindGroupLayout.entries', 'invalid storage texture binding layout');
  }
  if (access !== 'read-only' && visibility & 1) {
    invalid('bindGroupLayout.entries', 'vertex stages cannot write storage');
  }
  return { ...common, type: 'storage-texture', access, format, viewDimension };
}

// Device-local explicit compute layouts. Auto layouts retain their pipeline-exclusive identity.
// Compute bind groups accept static buffer ranges. Dynamic offsets require a distinct setBindGroup path.
export function createComputeLayouts(invalid, assertOpen, errors) {
  const groups = new WeakMap();
  const pipelines = new WeakMap();

  function bufferEntry(entry) {
    const normalized = bindingLayoutEntry(entry, invalid);
    if (!['storage', 'read-only-storage', 'uniform'].includes(normalized.type) || normalized.hasDynamicOffset) {
      invalid('bindGroupLayout.entries', 'expected one static buffer binding');
    }
    const { binding, visibility, minBindingSize, access } = normalized;
    return { binding, visibility, minBindingSize, access, ...(normalized.type === 'uniform' && { bufferType: 'uniform' }) };
  }

  function createBindGroupLayout({ label = '', entries }) {
    assertOpen();
    const handle = { label: String(label) };
    const items = [...entries];
    try {
      const normalized = items.map(bufferEntry).sort((a, b) => a.binding - b.binding);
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
        const visible = slots.flatMap(group => groups.get(group)?.entries ?? []).filter(e => e.visibility & stage);
        const uniforms = visible.filter(e => e.bufferType === 'uniform').length;
        if (uniforms > 12 || visible.length - uniforms > 8)
          invalid('pipelineLayout.bindGroupLayouts', 'buffer count exceeds the per-stage limit');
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
      if (!entry || !(entry.visibility & 4) || entry.access !== binding.access || entry.bufferType !== binding.bufferType ||
          (entry.minBindingSize > 0 && entry.minBindingSize < (binding.minBindingSize ?? 4))) {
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
