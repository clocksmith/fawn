// Device-owned compute programs and snapshots of storage buffer dispatches.

const MAX_WORKGROUPS = 65535;
const MAX_STORAGE_BINDINGS = 8;

function invalid(path, reason) {
  const error = new Error(`${path}: ${reason}`);
  error.code = 'DOE_JS_VALIDATION';
  error.path = path;
  throw error;
}

function createComputeCommands(driver) {
  const programs = new Map();

  function createComputeProgram(code, entryPoint = 'main', validateBindings, constants) {
    if (!driver.compileShader) invalid('pipeline.backend', 'compute is unsupported on this backend');
    const shader = driver.compileShader(code, entryPoint, 'compute', constants);
    const uniforms = shader.bindings.filter(b => b.bufferType === 'uniform').length;
    if (uniforms > 12 || shader.bindings.length - uniforms > MAX_STORAGE_BINDINGS) {
      invalid('pipeline.bindings', 'exceeds supported per-stage buffer binding limit');
    }
    if (shader.bindings.some(({ group }) => group >= 4)) invalid('pipeline.bindings', 'group index exceeds supported limit');
    const [x, y, z] = shader.workgroupSize;
    if (x > 256 || y > 256 || z > 64 || x * y * z > 256) {
      invalid('pipeline.workgroupSize', 'exceeds supported compute workgroup limits');
    }
    const bindings = Object.freeze(shader.bindings.map((binding) => Object.freeze({ ...binding })));
    validateBindings?.(bindings);
    const program = Object.freeze({ bindings });
    programs.set(program, driver.createComputePipeline(shader));
    return program;
  }

  function bindingRange(binding, handle, resource, path) {
    const offset = resource.offset === undefined ? 0 : resource.offset;
    const size = resource.size === undefined ? handle.size - offset : resource.size;
    const uniform = binding.bufferType === 'uniform';
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % 256 || offset > handle.size ||
        !Number.isSafeInteger(size) || size <= 0 || size > handle.size - offset) {
      invalid(path, 'binding offset must be 256-byte aligned and the nonempty range must fit the buffer');
    }
    if ((!uniform && size % 4) || size < (binding.minBindingSize ?? 0)) invalid(path, 'invalid buffer binding size');
    if (size > (uniform ? 65536 : 134217728)) invalid(path, 'buffer binding exceeds maximum size');
    const reason = driver.bindingRangeError?.(binding, handle.size, offset, size);
    if (reason) invalid(path, reason);
    return { offset, size };
  }

  function prepareDispatch(program, entries, workgroups) {
    if (!programs.has(program)) invalid('dispatch.pipeline', 'expected a pipeline on this device');
    if (!Array.isArray(workgroups) || workgroups.length !== 3 ||
        !workgroups.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_WORKGROUPS)) {
      invalid('dispatch.workgroups', 'expected three supported nonnegative workgroup counts');
    }
    if (!Array.isArray(entries) || entries.length !== program.bindings.length) {
      invalid('dispatch.bindings', 'supply exactly the bindings used by the pipeline');
    }
    const buffers = [];
    const lengths = [];
    const offsets = [];
    const accessByBuffer = new Map();
    for (const binding of program.bindings) {
      const entry = entries.find((item) => item?.group === binding.group && item.binding === binding.binding);
      if (!entry?.buffer || !Number.isSafeInteger(entry.buffer.size)) {
        invalid('dispatch.bindings', `missing buffer for group ${binding.group} binding ${binding.binding}`);
      }
      const { offset, size } = bindingRange(binding, entry.buffer, entry, 'dispatch.bindings');
      const writable = binding.access === 'read_write';
      const prior = accessByBuffer.get(entry.buffer) ?? [];
      if (prior.some(range => range.writable !== writable ||
          (writable && offset < range.end && range.offset < offset + size))) {
        invalid('dispatch.bindings', 'incompatible buffer usage or overlapping writable binding ranges');
      }
      prior.push({ offset, end: offset + size, writable });
      accessByBuffer.set(entry.buffer, prior);
      buffers[binding.index] = entry.buffer;
      offsets[binding.index] = offset;
      lengths[binding.index] = size;
    }
    const counts = workgroups.slice();
    return {
      buffers, offsets, lengths, bindings: program.bindings,
      command(handles) {
        if (counts.includes(0)) return null;
        return { pipeline: programs.get(program), buffers: handles, lengths, offsets, counts };
      },
    };
  }

  function closeCompute() {
    const failures = [];
    for (const pipeline of programs.values()) {
      try { driver.releaseComputePipeline(pipeline); } catch (error) { failures.push(error); }
    }
    programs.clear();
    if (failures.length) throw new AggregateError(failures, 'releasing compute pipelines');
  }

  return { createComputeProgram, bindingRange, prepareDispatch, closeCompute };
}

export { createComputeCommands };
