// Compute work the frontend adds to an app's commands: bounds checks of indirect arguments, and conversion of
// timestamp ticks to nanoseconds. Parameters travel as immediates, so a recording can be submitted again as is.
import { COMMAND, DRIVER_ERROR, DriverError } from './driver-contract.js';
import { GPUBufferUsage, GPUShaderStage } from './gpu-constants.js';
import { createWGSLModule, reflectWGSL } from './wgsl.js';

const BYTES_PER_WORD = 4;
const DRAW_INDEXED_WORDS = 5;
const SLOT_BYTES = DRAW_INDEXED_WORDS * BYTES_PER_WORD;
const SLOTS_PER_BUFFER = 3072;
const PARAMETER_BYTES = 16;
const MAX_FRACTION_BITS = 31;
const NOT_INDEXED = 0;

const CHECK_SHADER = `
struct Parameters { source: u32, output: u32, limit: u32, mode: u32 }
@group(0) @binding(0) var<storage, read> arguments: array<u32>;
@group(0) @binding(1) var<storage, read_write> checked: array<u32>;
var<immediate> parameters: Parameters;

@compute @workgroup_size(1) fn checkDispatch() {
  let count = vec3u(arguments[parameters.source], arguments[parameters.source + 1u], arguments[parameters.source + 2u]);
  let allowed = all(count <= vec3u(parameters.limit));
  for (var i = 0u; i < 3u; i++) { checked[parameters.output + i] = select(0u, count[i], allowed); }
}

// mode bit 0: indexed, with limit as the number of indices. Bit 1: a first instance is allowed.
@compute @workgroup_size(1) fn checkDraw() {
  let indexed = (parameters.mode & 1u) != 0u;
  let words = select(4u, 5u, indexed);
  let count = arguments[parameters.source];
  let first = arguments[parameters.source + 2u];
  var allowed = (parameters.mode & 2u) != 0u || arguments[parameters.source + words - 1u] == 0u;
  if (indexed) { allowed = allowed && first <= parameters.limit && count <= parameters.limit - first; }
  for (var i = 0u; i < words; i++) { checked[parameters.output + i] = select(0u, arguments[parameters.source + i], allowed); }
}
`;

const TIMESTAMP_SHADER = `
struct Parameters { first: u32, count: u32, multiplier: u32, shift: u32 }
@group(0) @binding(0) var<storage, read_write> values: array<u32>;
var<immediate> parameters: Parameters;

fn multiply(a: u32, b: u32) -> vec2u {
  let low = (a & 0xffffu) * (b & 0xffffu);
  let middle = (a >> 16u) * (b & 0xffffu) + (low >> 16u);
  let other = (a & 0xffffu) * (b >> 16u) + (middle & 0xffffu);
  return vec2u((other << 16u) | (low & 0xffffu), (a >> 16u) * (b >> 16u) + (middle >> 16u) + (other >> 16u));
}

// value * multiplier / 2^shift, with 96 bits in between.
@compute @workgroup_size(64) fn convert(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= parameters.count) { return; }
  let at = (parameters.first + id.x) * 2u;
  let low = multiply(values[at], parameters.multiplier);
  let high = multiply(values[at + 1u], parameters.multiplier);
  let middle = low.y + high.x;
  let top = high.y + select(0u, 1u, middle < low.y);
  let shift = parameters.shift;
  if (shift == 0u) {
    values[at] = low.x;
    values[at + 1u] = middle;
    return;
  }
  values[at] = (low.x >> shift) | (middle << (32u - shift));
  values[at + 1u] = (middle >> shift) | (top << (32u - shift));
}
`;
const CONVERT_WORKGROUP = 64;
const VALUE_BYTES = 8;

/** Nanoseconds per tick as multiplier / 2^shift, with as many bits as fit in 32. */
function fixedPoint(period) {
  let shift = MAX_FRACTION_BITS;
  while (shift > 0 && Math.round(period * 2 ** shift) > 0xffffffff) shift--;
  return { multiplier: Math.round(period * 2 ** shift), shift };
}

class InternalPasses {
  constructor(core) {
    this.core = core;
    this.groupCount = 1; // bind groups a check replaces
    this.checks = null;
    this.timestamps = null;
    this.outputs = []; // buffers of checked arguments, shared by every pass
  }

  // === Pipelines, made on first use ===

  createPipelines(code, entryPoints, bufferTypes) {
    const { driver, features } = this.core;
    const module = createWGSLModule(code, { features: new Set(features) });
    if (!module.valid) throw new DriverError(DRIVER_ERROR.UNSUPPORTED, `a check shader of the frontend does not compile yet: ${module.messages[0].message}`);
    const entries = bufferTypes.map((type, binding) => (
      { binding, visibility: GPUShaderStage.COMPUTE, kind: 'buffer', type, hasDynamicOffset: false, minBindingSize: 0 }));
    const groupLayout = driver.createBindGroupLayout({ label: '', entries });
    const layout = driver.createPipelineLayout({ label: '', bindGroupLayouts: [groupLayout], immediateSize: PARAMETER_BYTES });
    const pipelines = entryPoints.map(entryPoint => {
      const stage = { stage: 'compute', module, entryPoint, constants: Object.create(null), reflection: null };
      stage.reflection = reflectWGSL(module, stage);
      return driver.createComputePipeline({ label: '', layout, compute: stage });
    });
    return { groupLayout, pipelines };
  }

  checkPipelines() {
    this.checks ??= this.createPipelines(CHECK_SHADER, ['checkDispatch', 'checkDraw'], ['read-only-storage', 'storage']);
    return this.checks;
  }

  // === Bind groups, cached per buffer ===

  /** The part of a buffer that one storage binding covers around `offset`. */
  windowOf(buffer, offset) {
    const largest = this.core.limits.maxStorageBufferBindingSize;
    const step = Math.floor(largest / 2 / this.core.limits.minStorageBufferOffsetAlignment) * this.core.limits.minStorageBufferOffsetAlignment;
    const start = Math.floor(offset / step) * step;
    return { start, size: Math.floor(Math.min(largest, buffer.size - start) / BYTES_PER_WORD) * BYTES_PER_WORD };
  }

  cachedGroup(buffer, key, groupLayout, bindings) {
    buffer.internalGroups ??= new Map();
    let group = buffer.internalGroups.get(key);
    if (group === undefined) {
      const entries = bindings.map(({ native, offset, size }, binding) => ({ binding, buffer: native, offset, size, sampler: null, view: null }));
      group = this.core.driver.createBindGroup({ label: '', layout: groupLayout, entries });
      buffer.internalGroups.set(key, group);
      this.core.releaseWhenUnused(buffer, 'releaseBindGroup', group);
    }
    return group;
  }

  outputBuffer(index) {
    const size = SLOT_BYTES * SLOTS_PER_BUFFER;
    this.outputs[index] ??= this.core.driver.createBuffer({
      label: '', size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT, mappedAtCreation: false });
    return { native: this.outputs[index], offset: 0, size };
  }

  // === Indirect arguments ===

  pushCheck(commands, pipeline, buffer, offset, slot, limit, mode) {
    const { groupLayout } = this.checkPipelines();
    const { start, size } = this.windowOf(buffer, offset);
    const page = Math.floor(slot / SLOTS_PER_BUFFER);
    const output = this.outputBuffer(page);
    const outputOffset = (slot % SLOTS_PER_BUFFER) * SLOT_BYTES;
    const group = this.cachedGroup(buffer, `check,${start},${page}`, groupLayout, [{ native: buffer.native, offset: start, size }, output]);
    commands.push(COMMAND.SET_COMPUTE_PIPELINE, pipeline, COMMAND.SET_BIND_GROUP, 0, group, 0,
      COMMAND.SET_IMMEDIATES, 0, Uint32Array.of((offset - start) / BYTES_PER_WORD, outputOffset / BYTES_PER_WORD, limit, mode),
      COMMAND.DISPATCH, 1, 1, 1);
    return { buffer: output.native, offset: outputOffset };
  }

  /** Inside a compute pass, right before the dispatch. One slot is enough: each check runs before the next. */
  checkDispatch(commands, buffer, offset) {
    return this.pushCheck(commands, this.checkPipelines().pipelines[0], buffer, offset, 0, this.core.limits.maxComputeWorkgroupsPerDimension, 0);
  }

  /** Checks for one render pass run in a compute pass of their own before it. */
  beginChecks() { return { slots: 0, commands: [COMMAND.BEGIN_COMPUTE_PASS, { label: '', timestampWrites: null }] }; }

  checkDraw(checks, { buffer, offset, isIndexed, indexCount }) {
    const mode = (isIndexed ? 1 : 0) | (this.core.features.has('indirect-first-instance') ? 2 : 0);
    return this.pushCheck(checks.commands, this.checkPipelines().pipelines[1], buffer, offset, checks.slots++, isIndexed ? indexCount : NOT_INDEXED, mode);
  }

  endChecks({ commands }) {
    commands.push(COMMAND.END_COMPUTE_PASS);
    return commands;
  }

  // === Timestamps ===

  convertTimestamps(commands, buffer, offset, count) {
    this.timestamps ??= this.createPipelines(TIMESTAMP_SHADER, ['convert'], ['storage']);
    const { groupLayout, pipelines: [pipeline] } = this.timestamps;
    const { start, size } = this.windowOf(buffer, offset);
    const wholeValues = Math.floor(size / VALUE_BYTES) * VALUE_BYTES;
    const group = this.cachedGroup(buffer, `timestamps,${start}`, groupLayout, [{ native: buffer.native, offset: start, size: wholeValues }]);
    const { multiplier, shift } = fixedPoint(this.core.driver.traits.timestampPeriod);
    commands.push(COMMAND.BEGIN_COMPUTE_PASS, { label: '', timestampWrites: null }, COMMAND.SET_COMPUTE_PIPELINE, pipeline,
      COMMAND.SET_BIND_GROUP, 0, group, 0, COMMAND.SET_IMMEDIATES, 0, Uint32Array.of((offset - start) / VALUE_BYTES, count, multiplier, shift),
      COMMAND.DISPATCH, Math.ceil(count / CONVERT_WORKGROUP), 1, 1, COMMAND.END_COMPUTE_PASS);
  }
}

export { InternalPasses, fixedPoint };
