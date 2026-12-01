// Normalize a portable dispatch plan while retaining the descriptor's execution order.
import { freezeTree } from './compute-program-contract.js';

/** Compile a normalized buffer descriptor. Storage bindings may read or write. */
function compileComputeProgram(descriptor, schema) {
  const defaultLifetime = schema.$defs.buffer.properties.lifetime.default;
  const shaders = new Map(descriptor.shaders.map((shader) => [shader.id, shader]));
  const buffers = new Map(descriptor.buffers.map((buffer) => [buffer.id, buffer]));
  const lastStorageUse = new Map();
  const steps = descriptor.steps.map((step, index) => {
    const resources = [...new Set(step.bindings.map((binding) => binding.buffer))];
    const dependencies = new Set();
    for (const id of resources) {
      if (buffers.get(id).type === 'uniform') continue;
      const previous = lastStorageUse.get(id);
      if (previous !== undefined) dependencies.add(previous);
      lastStorageUse.set(id, index);
    }
    return {
      shader: shaders.get(step.shader),
      bindings: step.bindings.map(({ binding, buffer }) => ({ binding, buffer: buffers.get(buffer) })),
      workgroups: step.workgroups,
      dependencies: [...dependencies].sort((left, right) => left - right),
    };
  });
  const clearedBuffers = descriptor.buffers.filter((buffer) =>
    buffer.role !== 'input' && (buffer.lifetime ?? defaultLifetime) === 'invocation');
  return freezeTree({ descriptor, clearedBuffers, steps });
}

export { compileComputeProgram };
