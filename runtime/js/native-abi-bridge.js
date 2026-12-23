// Node-hosted WebGPU C ABI dispatcher for runtime/js/native-abi.c.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { GPUInternalError, GPUOutOfMemoryError, GPUValidationError } from './gpu-errors.js';
import { readNativeSamplerDescriptor } from './sampler-descriptor.js';
import { admitNativeRange, nativeMapping, readNativeMapping, unmapNativeBuffer, uploadNativeMapping } from './native-mapping.js';

const WGPU_ERROR_FILTER = new Map([
  [1, 'validation'],
  [2, 'out-of-memory'],
  [3, 'internal'],
]);

const WGPU_ERROR_TYPE = Object.freeze({
  NoError: 1,
  Validation: 2,
  OutOfMemory: 3,
  Internal: 4,
  Unknown: 5,
});

const WGPU_BUFFER_BINDING_TYPE = new Map([
  [2, 'uniform'],
  [3, 'storage'],
  [4, 'read-only-storage'],
]);

const LIMIT_KEYS = [
  ['maxTextureDimension1D', false],
  ['maxTextureDimension2D', false],
  ['maxTextureDimension3D', false],
  ['maxTextureArrayLayers', false],
  ['maxBindGroups', false],
  ['maxBindGroupsPlusVertexBuffers', false],
  ['maxBindingsPerBindGroup', false],
  ['maxDynamicUniformBuffersPerPipelineLayout', false],
  ['maxDynamicStorageBuffersPerPipelineLayout', false],
  ['maxSampledTexturesPerShaderStage', false],
  ['maxSamplersPerShaderStage', false],
  ['maxStorageBuffersPerShaderStage', false],
  ['maxStorageTexturesPerShaderStage', false],
  ['maxUniformBuffersPerShaderStage', false],
  ['maxUniformBufferBindingSize', true],
  ['maxStorageBufferBindingSize', true],
  ['minUniformBufferOffsetAlignment', false],
  ['minStorageBufferOffsetAlignment', false],
  ['maxVertexBuffers', false],
  ['maxBufferSize', true],
  ['maxVertexAttributes', false],
  ['maxVertexBufferArrayStride', false],
  ['maxInterStageShaderVariables', false],
  ['maxColorAttachments', false],
  ['maxColorAttachmentBytesPerSample', false],
  ['maxComputeWorkgroupStorageSize', false],
  ['maxComputeInvocationsPerWorkgroup', false],
  ['maxComputeWorkgroupSizeX', false],
  ['maxComputeWorkgroupSizeY', false],
  ['maxComputeWorkgroupSizeZ', false],
  ['maxComputeWorkgroupsPerDimension', false],
  ['maxImmediateSize', false],
];

// WGPUFeatureName values in the pinned webgpu.h.
const FEATURE_NAMES = [
  undefined, 'core-features-and-limits', 'depth-clip-control', 'depth32float-stencil8',
  'texture-compression-bc', 'texture-compression-bc-sliced-3d', 'texture-compression-etc2',
  'texture-compression-astc', 'texture-compression-astc-sliced-3d', 'timestamp-query',
  'indirect-first-instance', 'shader-f16', 'rg11b10ufloat-renderable', 'bgra8unorm-storage',
  'float32-filterable', 'float32-blendable', 'clip-distances', 'dual-source-blending',
  'subgroups', 'texture-formats-tier1', 'texture-formats-tier2', 'primitive-index',
  'texture-component-swizzle', 'subgroup-size-control', 'texture-compression-unaligned',
  'atomic-vec2u-min-max',
];

function unpackDeviceDescriptor(payload, featureCount, labelSize, queueLabelSize, hasLimits) {
  const requiredLimits = {};
  let position = 0;
  if (hasLimits) {
    for (const [name, wide] of LIMIT_KEYS) {
      const value = payload.readBigUInt64LE(position);
      position += 8;
      if (value === (wide ? 0xffffffffffffffffn : 0xffffffffn)) continue;
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Unrepresentable required limit ' + name);
      requiredLimits[name] = Number(value);
    }
  }
  const requiredFeatures = [];
  for (let i = 0; i < featureCount; i++) {
    const id = payload.readUInt32LE(position);
    position += 4;
    const name = FEATURE_NAMES[id];
    if (!name) throw new TypeError('Unknown required WebGPU feature ' + id);
    requiredFeatures.push(name);
  }
  assert.equal(payload.length, position + labelSize + queueLabelSize);
  return {
    requiredLimits, requiredFeatures,
    label: payload.toString('utf8', position, position + labelSize),
    defaultQueue: { label: payload.toString('utf8', position + labelSize) },
  };
}

function errorTypeOf(error) {
  if (!error) return WGPU_ERROR_TYPE.NoError;
  if (error instanceof GPUValidationError) return WGPU_ERROR_TYPE.Validation;
  if (error instanceof GPUOutOfMemoryError) return WGPU_ERROR_TYPE.OutOfMemory;
  if (error instanceof GPUInternalError) return WGPU_ERROR_TYPE.Internal;
  return WGPU_ERROR_TYPE.Unknown;
}

function packLimits(limits) {
  const buf = Buffer.alloc(LIMIT_KEYS.length * 8);
  for (let i = 0; i < LIMIT_KEYS.length; i++) {
    const [key, isU64] = LIMIT_KEYS[i];
    const value = limits?.[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      buf.writeBigUInt64LE(BigInt(Math.trunc(value)), i * 8);
    } else {
      buf.writeBigUInt64LE(isU64 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn, i * 8);
    }
  }
  return buf;
}

// The JS API locates diagnostics in UTF-16 code units. webgpu.h uses UTF-8 bytes.
function packCompilationMessages(source, messages) {
  const types = { error: 1, warning: 2, info: 3 };
  const records = [];
  for (const diagnostic of messages) {
    const { lineNum, linePos, offset, length } = diagnostic;
    const message = Buffer.from(diagnostic.message);
    const header = Buffer.alloc(24);
    header.writeUInt32LE(types[diagnostic.type], 0);
    header.writeUInt32LE(lineNum, 4);
    const column = linePos ? 1 + Buffer.byteLength(source.slice(offset - linePos + 1, offset)) : 0;
    header.writeUInt32LE(column, 8);
    header.writeUInt32LE(Buffer.byteLength(source.slice(0, offset)), 12);
    header.writeUInt32LE(Buffer.byteLength(source.slice(offset, offset + length)), 16);
    header.writeUInt32LE(message.length, 20);
    records.push(header, message);
  }
  return Buffer.concat(records);
}

export async function serveNativeAbiSocket(socket, { createGpu, providerIdentity = 'doe-js' }) {
  const lines = createInterface({ input: socket });
  const objects = new Map();
  const futures = new Map();
  const uncapturedErrors = [];
  const stats = { submitted: 0, mappedRanges: 0, ops: 0 };
  let sequence = 0;

  function save(kind, value) {
    objects.set(++sequence, { kind, value });
    return sequence;
  }

  function object(id, kind) {
    const obj = objects.get(id);
    assert.ok(obj && obj.kind === kind, `expected live ${kind} handle ${id}`);
    return obj.value;
  }

  function trackFuture(promise, mapper) {
    const token = ++sequence;
    const entry = {
      token,
      done: false,
      status: 1,
      errorType: 0,
      resultId: 0,
      message: '',
      promise: null,
    };
    entry.promise = Promise.resolve(promise).then(
      (result) => {
        entry.done = true;
        const mapped = mapper(null, result);
        entry.status = mapped.status ?? 1;
        entry.errorType = mapped.errorType ?? 0;
        entry.resultId = mapped.resultId ?? 0;
        entry.message = mapped.message ?? '';
      },
      (error) => {
        entry.done = true;
        const mapped = mapper(error, null);
        entry.status = mapped.status ?? 3;
        entry.errorType = mapped.errorType ?? 0;
        entry.resultId = mapped.resultId ?? 0;
        entry.message = mapped.message ?? String(error?.message ?? '');
      },
    );
    futures.set(token, entry);
    return token;
  }

  async function handle(line) {
    const [op, aString, bString, xString, yString, zString, hex = ''] = line.split(' ');
    assert.ok(hex.length % 2 === 0);
    const [a, b, x, y, z] = [aString, bString, xString, yString, zString].map(Number);
    const payload = Buffer.from(hex, 'hex');
    stats.ops += 1;

    switch (op) {
      case 'identity':
        return [1, Buffer.from(providerIdentity, 'utf8')];
      case 'instance':
        return save('instance', await createGpu());
      case 'adapter': {
        const opts = { forceFallbackAdapter: Boolean(x) };
        if (y === 1) opts.featureLevel = 'compatibility';
        else if (y === 2) opts.featureLevel = 'core';
        const adapter = await object(a, 'instance').requestAdapter(opts);
        return adapter ? save('adapter', adapter) : 0;
      }
      case 'info': {
        const { info } = object(a, 'adapter');
        const ids = Buffer.alloc(8);
        ids.writeUInt32LE((parseInt(info.vendor || '0', 16) || 0) >>> 0, 0);
        ids.writeUInt32LE((parseInt(info.device || '0', 16) || 0) >>> 0, 4);
        return [Number(Boolean(info.isFallbackAdapter)), Buffer.concat([ids, Buffer.from(info.description || '', 'utf8')])];
      }
      case 'adapter_limits':
        return [1, packLimits(object(a, 'adapter').limits)];
      case 'device': {
        let device;
        try {
          device = await object(a, 'adapter').requestDevice(unpackDeviceDescriptor(payload, b, x, y, z));
        } catch (error) {
          return [0, Buffer.from(String(error.message))];
        }
        const deviceId = save('device', device);
        device.addEventListener('uncapturederror', (event) => {
          event.preventDefault?.();
          uncapturedErrors.push({
            deviceId, type: errorTypeOf(event.error),
            message: String(event.error?.message ?? ''),
          });
        });
        return deviceId;
      }
      case 'adapter_has_feature':
        return Number(object(a, 'adapter').features.has(FEATURE_NAMES[b]));
      case 'device_has_feature':
        return Number(object(a, 'device').features.has(FEATURE_NAMES[b]));
      case 'device_limits':
        return [1, packLimits(object(a, 'device').limits)];
      case 'device_destroy':
        object(a, 'device').destroy();
        return 0;
      case 'queue':
        return save('queue', object(a, 'device').queue);
      case 'sampler': {
        const device = object(a, 'device');
        try {
          return save('sampler', device.createSampler(readNativeSamplerDescriptor(payload)));
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          return 0;
        }
      }
      case 'set_label': {
        const ref = objects.get(a);
        assert.ok(ref && ['device', 'queue', 'buffer', 'sampler', 'encoder', 'recording'].includes(ref.kind));
        const target = ref.kind === 'buffer' ? ref.value.value : ref.value;
        target.label = payload.toString('utf8');
        return 0;
      }
      case 'buffer': {
        const buf = object(a, 'device').createBuffer({ size: x, usage: y, mappedAtCreation: Boolean(z) });
        return save('buffer', { value: buf, mapping: z ? nativeMapping(0, x, true) : null });
      }
      case 'buffer_destroy': {
        const buffer = object(a, 'buffer');
        buffer.mapping = null;
        buffer.value.destroy();
        return 0;
      }
      case 'write':
        object(a, 'queue').writeBuffer(object(b, 'buffer').value, x, payload);
        return 0;
      case 'encoder':
        return save('encoder', object(a, 'device').createCommandEncoder({ label: payload.toString('utf8') }));
      case 'copy':
        assert.equal(payload.length, 8);
        object(a, 'encoder').copyBufferToBuffer(
          object(b, 'buffer').value,
          y,
          object(x, 'buffer').value,
          z,
          Number(payload.readBigUInt64LE()),
        );
        return 0;
      case 'clear':
        object(a, 'encoder').clearBuffer(object(b, 'buffer').value, x, y);
        return 0;
      case 'enc_dbg_push':
        object(a, 'encoder').pushDebugGroup(payload.toString('utf8'));
        return 0;
      case 'enc_dbg_pop':
        object(a, 'encoder').popDebugGroup();
        return 0;
      case 'enc_dbg_mark':
        object(a, 'encoder').insertDebugMarker(payload.toString('utf8'));
        return 0;
      case 'finish':
        return save('recording', object(a, 'encoder').finish({ label: payload.toString('utf8') }));
      case 'comp_begin':
        return save('computePass', object(a, 'encoder').beginComputePass());
      case 'comp_pipeline':
        object(a, 'computePass').setPipeline(object(b, 'computePipeline'));
        return 0;
      case 'comp_bind': {
        const offsets = [];
        for (let i = 0; i < payload.length; i += 4) offsets.push(payload.readUInt32LE(i));
        const group = b ? object(b, 'bindGroup') : null;
        object(a, 'computePass').setBindGroup(x, group, offsets);
        return 0;
      }
      case 'comp_dispatch':
        object(a, 'computePass').dispatchWorkgroups(x, y, z);
        return 0;
      case 'comp_dbg_push':
        object(a, 'computePass').pushDebugGroup(payload.toString('utf8'));
        return 0;
      case 'comp_dbg_pop':
        object(a, 'computePass').popDebugGroup();
        return 0;
      case 'comp_dbg_mark':
        object(a, 'computePass').insertDebugMarker(payload.toString('utf8'));
        return 0;
      case 'comp_end':
        object(a, 'computePass').end();
        return 0;
      case 'shader': {
        const source = payload.toString('utf8');
        const module = object(a, 'device').createShaderModule({ code: source });
        return save('shaderModule', { source, module });
      }
      case 'shader_info': {
        const { source, module } = object(a, 'shaderModule');
        return trackFuture(module.getCompilationInfo(), (error, info) => {
          if (error) return { status: 2 };
          if (!info.messages.length) return { status: 1 };
          return { status: 1, resultId: save('diagnostics', packCompilationMessages(source, info.messages)) };
        });
      }
      case 'diagnostics': {
        const bytes = object(a, 'diagnostics');
        return [bytes.length, bytes.subarray(x, x + y)];
      }
      case 'bgl': {
        const entries = [];
        for (let i = 0; i < b; i++) {
          const off = i * 24;
          const binding = payload.readUInt32LE(off);
          const visibility = payload.readUInt32LE(off + 4);
          const bufType = payload.readUInt32LE(off + 8);
          const hasDynamicOffset = Boolean(payload.readUInt32LE(off + 12));
          const minBindingSize = Number(payload.readBigUInt64LE(off + 16));
          entries.push({
            binding,
            visibility,
            buffer: {
              type: WGPU_BUFFER_BINDING_TYPE.get(bufType) ?? 'storage',
              hasDynamicOffset,
              minBindingSize,
            },
          });
        }
        return save('bgl', object(a, 'device').createBindGroupLayout({ entries }));
      }
      case 'pl': {
        const bindGroupLayouts = [];
        for (let i = 0; i < b; i++) {
          const bglId = payload.readUInt32LE(i * 4);
          bindGroupLayouts.push(bglId ? object(bglId, 'bgl') : null);
        }
        return save('pl', object(a, 'device').createPipelineLayout({ bindGroupLayouts }));
      }
      case 'cpipeline':
      case 'cpipeline_async': {
        const constants = Object.create(null);
        for (let offset = y; offset < payload.length;) {
          const length = payload.readUInt32LE(offset);
          const key = payload.toString('utf8', offset + 12, offset + 12 + length);
          constants[key] = payload.readDoubleLE(offset + 4);
          offset += 12 + length;
        }
        const device = object(a, 'device');
        const descriptor = {
          layout: x ? object(x, 'pl') : 'auto',
          compute: { module: object(b, 'shaderModule').module, constants,
            entryPoint: z ? payload.toString('utf8', 0, y) : undefined },
        };
        if (op === 'cpipeline') {
          try { return save('computePipeline', device.createComputePipeline(descriptor)); }
          catch (error) { if (error instanceof TypeError) return 0; throw error; }
        }
        return trackFuture(
          Promise.resolve().then(() => device.createComputePipelineAsync(descriptor)),
          (err, pipeline) => {
            if (err) {
              return { status: err.reason === 'validation' ? 3 : 4, message: err.message };
            }
            return { status: 1, resultId: save('computePipeline', pipeline) };
          },
        );
      }
      case 'cpipeline_bgl':
        return save('bgl', object(a, 'computePipeline').getBindGroupLayout(b));
      case 'bindgroup': {
        const entries = [];
        for (let i = 0; i < x; i++) {
          const off = i * 24;
          const binding = payload.readUInt32LE(off);
          const bufId = payload.readUInt32LE(off + 4);
          const offset = Number(payload.readBigUInt64LE(off + 8));
          const rawSize = payload.readBigUInt64LE(off + 16);
          const resource = { buffer: object(bufId, 'buffer').value, offset };
          if (rawSize !== 0xFFFFFFFFFFFFFFFFn) resource.size = Number(rawSize);
          entries.push({ binding, resource });
        }
        return save('bindGroup', object(a, 'device').createBindGroup({ layout: object(b, 'bgl'), entries }));
      }
      case 'submit': {
        const cmds = [];
        for (let i = 0; i < b; i++) cmds.push(object(payload.readUInt32LE(i * 4), 'recording'));
        object(a, 'queue').submit(cmds);
        stats.submitted += 1;
        return 0;
      }
      case 'workdone':
        return trackFuture(object(a, 'queue').onSubmittedWorkDone(), (err) => ({
          status: err ? 3 : 1,
          message: err?.message ?? '',
        }));
      case 'map': {
        const buffer = object(a, 'buffer');
        const length = z ? undefined : y;
        const map = buffer.value.mapState === 'unmapped'
          ? nativeMapping(x, length ?? Math.max(0, buffer.value.size - x), b === 2) : null;
        if (map) buffer.mapping = map;
        return trackFuture(buffer.value.mapAsync(b, x, length), (err) => {
          if (!err) return { status: 1 };
          if (map && buffer.mapping === map) buffer.mapping = null;
          return { status: err.name === 'AbortError' ? 4 : 3, message: err.message };
        });
      }
      case 'range_admit': {
        const ok = admitNativeRange(object(a, 'buffer'), x, y, Boolean(b & 1), Boolean(b & 2));
        if (ok) stats.mappedRanges++;
        return Number(ok);
      }
      case 'range_read':
        return readNativeMapping(object(a, 'buffer'), x, y);
      case 'range_upload':
        return uploadNativeMapping(object(a, 'buffer'), x, payload);
      case 'unmap':
        unmapNativeBuffer(object(a, 'buffer'), Boolean(b));
        return 0;
      case 'push_scope': {
        const filter = WGPU_ERROR_FILTER.get(x);
        object(a, 'device').pushErrorScope(filter);
        return 0;
      }
      case 'pop_scope':
        return trackFuture(object(a, 'device').popErrorScope(), (err, gpuError) => {
          if (err) return { status: 3, errorType: WGPU_ERROR_TYPE.Unknown, message: err.message };
          return {
            status: 1,
            errorType: errorTypeOf(gpuError),
            message: gpuError?.message ?? '',
          };
        });
      case 'wait_many': {
        const tokens = [];
        for (let i = 0; i < b; i++) tokens.push(payload.readUInt32LE(i * 4));
        const active = tokens.map((token) => futures.get(token)).filter(Boolean);
        if (active.length && !active.some((entry) => entry.done)) {
          const timeoutMs = Math.min(2147483647, Math.ceil(x / 1e6));
          if (timeoutMs === 0) {
            await new Promise((resolve) => setImmediate(resolve));
          } else {
            let timer;
            try {
              await Promise.race([
                Promise.race(active.map((entry) => entry.promise)),
                new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs); }),
              ]);
            } finally {
              clearTimeout(timer);
            }
          }
        } else {
          await new Promise((resolve) => setImmediate(resolve));
        }
        const packed = [];
        for (const entry of active) {
          if (!entry.done) continue;
          const msgBytes = Buffer.from(entry.message, 'utf8');
          const rec = Buffer.alloc(24 + msgBytes.length);
          rec.writeUInt32LE(entry.token >>> 0, 0);
          rec.writeUInt32LE(1, 4);
          rec.writeUInt32LE(entry.status >>> 0, 8);
          rec.writeUInt32LE(entry.errorType >>> 0, 12);
          rec.writeUInt32LE(entry.resultId >>> 0, 16);
          rec.writeUInt32LE(msgBytes.length >>> 0, 20);
          msgBytes.copy(rec, 24);
          packed.push(rec);
          futures.delete(entry.token);
        }
        return [packed.length, Buffer.concat(packed)];
      }
      case 'take_errors': {
        const drained = uncapturedErrors.splice(0, uncapturedErrors.length);
        const packed = drained.map((item) => {
          const msgBytes = Buffer.from(item.message, 'utf8');
          const rec = Buffer.alloc(12 + msgBytes.length);
          rec.writeUInt32LE(item.deviceId, 0);
          rec.writeUInt32LE(item.type, 4);
          rec.writeUInt32LE(msgBytes.length, 8);
          msgBytes.copy(rec, 12);
          return rec;
        });
        return [drained.length, Buffer.concat(packed)];
      }
      case 'release': {
        const ref = objects.get(a);
        if (ref) {
          if (ref.kind === 'device') {
            await ref.value.queue.onSubmittedWorkDone();
            ref.value.destroy();
          }
          objects.delete(a);
        }
        return 0;
      }
      default:
        throw new Error(`Unsupported native ABI operation ${op}`);
    }
  }

  try {
    for await (const line of lines) {
      if (!line) continue;
      const result = await handle(line);
      const [value, bytes] = Array.isArray(result) ? result : [result];
      socket.write(`=${value >>> 0} ${bytes ? Buffer.from(bytes).toString('hex') : ''}\n`);
    }
  } finally {
    lines.close();
  }
  return { objectsRemaining: objects.size, futuresRemaining: futures.size, stats };
}
