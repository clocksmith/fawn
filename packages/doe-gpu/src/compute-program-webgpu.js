// Materialize portable buffer steps and encode standard WebGPU compute commands.
import { programError } from './compute-program-contract.js';
import { QUERY_BYTES, QUERY_COUNT } from './compute-program-timing.js';

const VALIDATED_SHADERS = new WeakSet();

async function prepareComputeSteps(device, plan, buffers, acquire, cacheKey) {
  const pipelines = new Map();
  for (const declaration of plan.descriptor.shaders) {
    const shaderKey = `shader:${declaration.id}:${cacheKey(declaration.code)}`;
    const shader = acquire(shaderKey, () => device.createShaderModule({
      label: declaration.id, code: declaration.code,
    }));
    if (!VALIDATED_SHADERS.has(shader)) {
      const info = await shader.getCompilationInfo();
      const errors = info.messages.filter((message) => message.type === 'error');
      if (errors.length) {
        throw programError('DOE_PROGRAM_SHADER', `shaders.${declaration.id}`, 'valid WGSL',
          errors.map((error) => error.message).join('; '));
      }
      VALIDATED_SHADERS.add(shader);
    }
    pipelines.set(declaration.id, acquire(`pipeline:${shaderKey}:${declaration.entryPoint}`,
      () => device.createComputePipeline({
        label: declaration.id, layout: 'auto',
        compute: { module: shader, entryPoint: declaration.entryPoint },
      })));
  }

  return Object.freeze(plan.steps.map((step) => {
    if (step.workgroups.some((count) => count > device.limits.maxComputeWorkgroupsPerDimension)) {
      throw programError('DOE_PROGRAM_LIMIT', 'step.workgroups',
        'dispatch within device limits', step.workgroups);
    }
    const pipeline = pipelines.get(step.shader.id);
    const layoutKey = cacheKey(JSON.stringify(step.shader));
    const bindingKey = JSON.stringify([
      step.shader, step.bindings.map(({ binding, buffer }) => ({ binding, buffer: buffer.id })),
      step.bindings.map(({ buffer }) => buffer),
    ]);
    const layout = acquire(`layout:${layoutKey}`, () => pipeline.getBindGroupLayout(0));
    const bindGroup = acquire(`bindings:${cacheKey(bindingKey)}`, () => device.createBindGroup({
      layout,
      entries: step.bindings.map(({ binding, buffer }) => ({
        binding, resource: { buffer: buffers.get(buffer.id) },
      })),
    }));
    return Object.freeze({ pipeline, bindGroup, workgroups: step.workgroups });
  }));
}

function encodeComputeCommands(device, metadata, materializeEncoder) {
  const batches = metadata.batches ?? [[metadata.steps]];
  const commandBuffers = [];
  const totalPasses = batches.reduce((sum, passes) => sum + passes.length, 0);
  let passIndex = 0;

  for (let subIndex = 0; subIndex < batches.length; subIndex += 1) {
    const passes = batches[subIndex];
    const isFirstSub = subIndex === 0;
    const isLastSub = subIndex === batches.length - 1;
    const encoderLabel = batches.length > 1
      ? `${metadata.encoderDescriptor?.label ?? 'program'}:sub${subIndex}`
      : metadata.encoderDescriptor?.label;
    const encoder = device.createCommandEncoder(encoderLabel ? { label: encoderLabel } : metadata.encoderDescriptor);
    materializeEncoder?.(encoder);
    if (isFirstSub) {
      for (const buffer of metadata.clearedBuffers) encoder.clearBuffer(buffer);
    }
    for (const passSteps of passes) {
      const isFirstPass = passIndex === 0;
      const isLastPass = passIndex === totalPasses - 1;
      let passDescriptor;
      if (metadata.queries) {
        if (isFirstPass && isLastPass) {
          passDescriptor = metadata.passDescriptor;
        } else if (isFirstPass) {
          passDescriptor = { timestampWrites: { querySet: metadata.queries, beginningOfPassWriteIndex: 0 } };
        } else if (isLastPass) {
          passDescriptor = { timestampWrites: { querySet: metadata.queries, endOfPassWriteIndex: 1 } };
        }
      }
      const pass = encoder.beginComputePass(passDescriptor);
      for (const step of passSteps) {
        pass.setPipeline(step.pipeline);
        pass.setBindGroup(0, step.bindGroup);
        const [x, y = 1, z = 1] = step.workgroups;
        pass.dispatchWorkgroups(x, y, z);
      }
      pass.end();
      passIndex += 1;
    }
    if (isLastSub) {
      const { queries, queryResolve, readback, timestampOffset, outputBuffer, outputReadbackSize } = metadata;
      if (queries) {
        encoder.resolveQuerySet(queries, 0, QUERY_COUNT, queryResolve, 0);
        encoder.copyBufferToBuffer(queryResolve, 0, readback, timestampOffset, QUERY_BYTES);
      }
      if (outputReadbackSize) {
        encoder.copyBufferToBuffer(outputBuffer, 0, readback, 0, outputReadbackSize);
      }
    }
    commandBuffers.push(encoder.finish());
  }
  return batches.length === 1 ? commandBuffers[0] : commandBuffers;
}

export { encodeComputeCommands, prepareComputeSteps };
