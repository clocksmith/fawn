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
    const accessByBuffer = new Map();
    for (const binding of program.bindings) {
      const entry = entries.find((item) => item?.group === binding.group && item.binding === binding.binding);
      if (!entry?.buffer || !Number.isSafeInteger(entry.buffer.size) || entry.buffer.size < (binding.minBindingSize ?? 4)) {
        invalid('dispatch.bindings', `missing storage buffer for group ${binding.group} binding ${binding.binding}`);
      }
      if (binding.bufferType === 'uniform' && entry.buffer.size > 65536)
        invalid('dispatch.bindings', 'uniform binding exceeds maximum size');
      const previous = accessByBuffer.get(entry.buffer);
      if (previous && (binding.access === 'read_write' || previous === 'read_write')) {
        invalid('dispatch.bindings', 'writable storage aliases another binding');
      }
      accessByBuffer.set(entry.buffer, binding.access);
      buffers[binding.index] = entry.buffer;
      lengths[binding.index] = entry.buffer.size;
    }
    const counts = workgroups.slice();
    return {
      buffers, bindings: program.bindings,
      command(handles) {
        if (counts.includes(0)) return null;
        return { pipeline: programs.get(program), buffers: handles, lengths, counts };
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

  return { createComputeProgram, prepareDispatch, closeCompute };
}

export { createComputeCommands };
