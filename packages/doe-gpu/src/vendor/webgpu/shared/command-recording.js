// Provider-neutral recording behind the existing WebGPU encoder objects.
const PASS_KINDS = Object.freeze({
  beginComputePass: 'compute',
  beginRenderPass: 'render',
});

const DEBUG_METHODS = ['pushDebugGroup', 'popDebugGroup', 'insertDebugMarker'];
const DRAW_METHODS = ['setPipeline', 'setBindGroup', 'setIndexBuffer', 'setVertexBuffer',
  'draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect'];
const COMMAND_METHODS = Object.freeze({
  command: new Set([...DEBUG_METHODS, 'beginComputePass', 'beginRenderPass',
    'clearBuffer', 'copyBufferToBuffer', 'copyBufferToTexture', 'copyTextureToBuffer',
    'copyTextureToTexture', 'resolveQuerySet', 'writeTimestamp']),
  compute: new Set([...DEBUG_METHODS, 'setPipeline', 'setBindGroup', 'dispatchWorkgroups',
    'dispatchWorkgroupsIndirect', 'end']),
  render: new Set([...DEBUG_METHODS, ...DRAW_METHODS, 'setViewport', 'setScissorRect',
    'setBlendConstant', 'setStencilReference', 'beginOcclusionQuery', 'endOcclusionQuery',
    'executeBundles', 'end']),
  bundle: new Set([...DEBUG_METHODS, ...DRAW_METHODS]),
});

function mapCommandValue(value, mapResource, active = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) return Object.freeze(Array.from(value));
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!array && prototype !== Object.prototype && prototype !== null) return mapResource(value);
  if (active.has(value)) throw new TypeError('Cyclic WebGPU command argument.');
  active.add(value);
  try {
    const members = Object.entries(Object.getOwnPropertyDescriptors(value));
    const copy = array ? new Array(value.length) : {};
    for (const [name, descriptor] of members) {
      if (!descriptor.enumerable) continue;
      if (!Object.hasOwn(descriptor, 'value')) throw new TypeError('WebGPU command argument uses an accessor.');
      const mapped = mapCommandValue(descriptor.value, mapResource, active);
      Object.defineProperty(copy, name, { value: mapped, enumerable: true, configurable: true });
    }
    return Object.freeze(copy);
  } finally {
    active.delete(value);
  }
}

const snapshotCommandValue = (value) => mapCommandValue(value, (resource) => resource);

function createCommandRecording(kind, encoderDescriptor) {
  if (kind !== 'command' && kind !== 'bundle') throw new TypeError('Unknown WebGPU encoder kind.');
  const descriptor = snapshotCommandValue(encoderDescriptor);
  const commands = [];
  let nextTarget = 1;
  let sealed = false;
  return {
    append(target, method, args, childKind) {
      if (sealed) throw new Error('WebGPU command recording is already finished.');
      const result = childKind === undefined ? undefined : nextTarget++;
      // Record the values selected by WebGPU's typed-array overload.
      if (method === 'setBindGroup' && args.length >= 5 && args[2] instanceof Uint32Array) {
        const [index, group, offsets, start, length] = args;
        args = [index, group, offsets.subarray(start, start + length)];
      }
      commands.push(Object.freeze({
        target, method, args: snapshotCommandValue(args),
        ...(result === undefined ? {} : { result }),
      }));
      return result;
    },
    seal(finishDescriptor) {
      if (sealed) throw new Error('WebGPU command recording is already finished.');
      const finish = snapshotCommandValue(finishDescriptor);
      sealed = true;
      return Object.freeze({
        kind, encoderDescriptor: descriptor, finishDescriptor: finish,
        commands: Object.freeze(commands),
      });
    },
  };
}

export { COMMAND_METHODS, PASS_KINDS, createCommandRecording, mapCommandValue };
