// A per-process observer for the compute and buffer commands emitted by MiniLM.
import { createHash } from 'node:crypto';
import { scalarTiles } from './scalar-tiles.mjs';
import { allocate, resolveAll } from './timestamps.mjs';

export const sha256 = input => createHash('sha256').update(input).digest('hex');

function intercept(object, name, wrapper) {
  const call = object[name].bind(object);
  Object.defineProperty(object, name, { configurable: true, value: wrapper(call) });
}

function infoOf(info) {
  const fields = ['vendor', 'architecture', 'device', 'description', 'vendorID', 'deviceID',
    'subgroupMinSize', 'subgroupMaxSize', 'isFallbackAdapter', 'backend', 'adapterType', 'driverVersion'];
  return Object.fromEntries(fields.filter(k => info?.[k] !== undefined).map(k => [k, info[k]]));
}

// A native object can have read-only attributes, brand checks and private
// slots. Forward unmodified members with the original receiver.
function overlay(object, members) {
  return new Proxy(Object.create(Object.getPrototypeOf(object)), {
    get(_, key) {
      if (Object.hasOwn(members, key)) return members[key];
      const value = object[key];
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });
}

function instrumentPass(begin, descriptor, step, record, pipelines) {
  if (descriptor?.timestampWrites) throw new Error('unexpected application timestamps');
  const real = step.clock ? null : begin(descriptor);
  let pipeline;
  const groups = new Map();
  return {
    setPipeline(value) {
      pipeline = value;
      real?.setPipeline(value);
    },
    setBindGroup(index, group, offsets, start, length) {
      if (real) return real.setBindGroup(...arguments);
      // setBindGroup consumes the offsets immediately, even if ORT reuses its array.
      const copy = offsets === undefined ? [] : Array.from(offsets);
      groups.set(index, [index, group, start === undefined ? copy : copy.slice(start, start + length)]);
    },
    dispatchWorkgroups(x, y = 1, z = 1) {
      const shader = pipelines.get(pipeline);
      if (!shader) throw new Error('dispatch without a known pipeline');
      const event = { kind: 'dispatch', ...shader, grid: [x, y, z] };
      record.push(event);
      if (real) return real.dispatchWorkgroups(x, y, z);
      const writes = step.clock.pair();
      event.first = writes.beginningOfPassWriteIndex;
      event.last = writes.endOfPassWriteIndex;
      const pass = begin({ ...descriptor, timestampWrites: writes });
      pass.setPipeline(pipeline);
      for (const args of groups.values()) pass.setBindGroup(...args);
      pass.dispatchWorkgroups(x, y, z);
      pass.end();
    },
    end() { real?.end(); },
  };
}

function watchEncoder(encoder, current, buffers, pipelines) {
  const begin = encoder.beginComputePass.bind(encoder);
  const record = [];
  intercept(encoder, 'beginComputePass', call => descriptor => {
    const step = current();
    return step ? instrumentPass(begin, descriptor, step, record, pipelines) : call(descriptor);
  });
  for (const [method, kind] of [['clearBuffer', 'clear'], ['copyBufferToBuffer', 'copy']]) {
    intercept(encoder, method, call => (...args) => {
      const step = current();
      if (!step) return call(...args);
      const bytes = kind === 'copy' ? args[4] : (args[2] ?? args[0].size - (args[1] ?? 0));
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error(`unexpected ${method} size`);
      const event = { kind, bytes };
      record.push(event);
      if (!step.clock) return call(...args);
      // There is no standard encoder.writeTimestamp. Two empty passes enclose
      // the copy. Their overhead is included in this diagnostic interval.
      const before = step.clock.pair(), after = step.clock.pair();
      event.first = before.beginningOfPassWriteIndex;
      event.last = after.endOfPassWriteIndex;
      begin({ timestampWrites: before }).end();
      call(...args);
      begin({ timestampWrites: after }).end();
    });
  }
  intercept(encoder, 'finish', call => (...args) => {
    const buffer = call(...args);
    buffers.set(buffer, record);
    return buffer;
  });
  return encoder;
}

function watchCommands(device, current, modules) {
  const pipelines = new WeakMap(), buffers = new WeakMap();
  for (const name of ['createComputePipeline', 'createComputePipelineAsync']) {
    intercept(device, name, call => descriptor => {
      const shader = modules.get(descriptor.compute.module);
      if (!shader) throw new Error('pipeline without captured WGSL');
      const remember = value => {
        pipelines.set(value, { ...shader, entry: descriptor.compute.entryPoint ?? 'main' });
        return value;
      };
      const result = call(descriptor);
      return name.endsWith('Async') ? result.then(remember) : remember(result);
    });
  }
  intercept(device, 'createCommandEncoder', call => (...args) => watchEncoder(call(...args), current, buffers, pipelines));
  intercept(device.queue, 'submit', call => commands => {
    const step = current();
    if (!step) return call(commands);
    const batch = Array.from(commands);
    for (const buffer of batch) {
      const events = buffers.get(buffer);
      if (!events) throw new Error('submission outside the observer');
      for (const event of events) {
        event.submit = step.submits;
        step.events.push(event);
      }
    }
    step.submits++;
    return call(batch);
  });
  intercept(device.queue, 'writeBuffer', call => (...args) => {
    const step = current();
    if (!step) return call(...args);
    const [, , data, start = 0, size] = args;
    const unit = data.BYTES_PER_ELEMENT ?? 1;
    const t = performance.now();
    call(...args);
    step.writes.hostMs += performance.now() - t;
    step.writes.calls++;
    step.writes.bytes += size === undefined ? data.byteLength - start * unit : size * unit;
  });
}

export function observe({ mode, variant, samples }) {
  const gpu = navigator.gpu;
  const steps = [], adapters = [], errors = [], shaders = [];
  const timed = mode === 'gpu', log = mode !== 'plain', hide = variant === 'no-subgroups';
  let device, active = null, clocks;
  navigator.gpu = overlay(gpu, {
    async requestAdapter(options) {
      const adapter = await gpu.requestAdapter(options);
      if (!adapter) throw new Error('no WebGPU adapter');
      const offered = [...adapter.features];
      const features = hide ? new Set(offered.filter(f => !f.includes('subgroup'))) : adapter.features;
      const details = { info: infoOf(adapter.info), offered, exposed: [...features] };
      adapters.push(details);
      return overlay(adapter, {
        features,
        async requestDevice(descriptor = {}) {
          if (device) throw new Error('expected a single device');
          const requested = Array.from(descriptor.requiredFeatures ?? []);
          const effective = [...new Set([...requested, ...(timed ? ['timestamp-query'] : [])])];
          if (timed && !features.has('timestamp-query')) throw new Error('timestamp-query unavailable');
          if (hide && requested.some(f => f.includes('subgroup'))) throw new Error('subgroup mask bypassed');
          device = await adapter.requestDevice({ ...descriptor, requiredFeatures: effective });
          Object.assign(details, { requested, effective, enabled: [...device.features], deviceInfo: infoOf(device.adapterInfo) });
          if (!effective.every(f => device.features.has(f))) throw new Error('missing requested device feature');
          device.addEventListener?.('uncapturederror', e => errors.push(e.error.message));
          if (timed) clocks = Array.from({ length: samples }, () => allocate(device));
          const modules = new WeakMap();
          if (log || variant === 'scalar-tiles') intercept(device, 'createShaderModule', call => descriptor => {
            const source = sha256(descriptor.code);
            const code = variant === 'scalar-tiles' ? scalarTiles(descriptor, source) : descriptor.code;
            const shader = { label: descriptor.label ?? '', source, compiled: code === descriptor.code ? source : sha256(code) };
            const module = call(code === descriptor.code ? descriptor : { ...descriptor, code });
            shaders.push(shader);
            modules.set(module, shader);
            return module;
          });
          if (log) watchCommands(device, () => active, modules);
          return device;
        },
      });
    },
  });
  return {
    begin() {
      if (!log) return;
      active = { clock: clocks?.[steps.length], submits: 0, writes: { calls: 0, bytes: 0, hostMs: 0 }, events: [] };
      steps.push(active);
    },
    end() { active = null; },
    async finish() {
      if (!device) throw new Error('application never requested a device');
      if (log && (steps.length !== samples || steps.some(s => !s.events.some(e => e.kind === 'dispatch'))))
        throw new Error('incomplete dispatch trace');
      if (variant === 'scalar-tiles' && !shaders.some(s => s.source !== s.compiled)) throw new Error('no scalar tile rewrite');
      for (const { events, clock } of steps) {
        const dispatches = events.filter(e => e.kind === 'dispatch');
        if (hide && dispatches.some(e => e.label === 'MatMulSubgroup')) throw new Error('subgroup kernel still active');
        if (clock && clock.count !== 4 * events.length - 2 * dispatches.length)
          throw new Error('timestamped commands missing from submissions');
      }
      if (timed) await resolveAll(device, steps);
      if (errors.length) throw new Error(errors.join('\n'));
      for (const step of steps) delete step.clock;
      return { adapters, shaders, steps };
    },
  };
}
