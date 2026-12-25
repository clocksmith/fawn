// Compute work the frontend adds to an app's commands: bounds checks of indirect arguments, and conversion of
// timestamp ticks to nanoseconds. Parameters live in pages that belong to one command buffer, written once when it
// is finished, so a recording can be submitted again as is.
import { COMMAND, DRIVER_ERROR, DriverError } from './driver-contract.js';
import { GPUBufferUsage, GPUShaderStage } from './gpu-constants.js';
import { createWGSLModule, reflectWGSL } from './wgsl-module.js';

const BYTES_PER_WORD = 4;
const RECORD_WORDS = 16;
const RECORD_BYTES = RECORD_WORDS * BYTES_PER_WORD;
const RECORDS_PER_PAGE = 1024;
const PAGE_BYTES = RECORD_BYTES * RECORDS_PER_PAGE;
const CHECKED_OFFSET = 8 * BYTES_PER_WORD; // the checked arguments inside a record
const MAX_FRACTION_BITS = 31;
const CONVERT_WORKGROUP = 64;
const VALUE_BYTES = 8;
const UNLIMITED = 0xffffffff;
const MODE = Object.freeze({ DISPATCH: 0, DRAW: 1, DRAW_INDEXED: 2, ALLOW_FIRST_INSTANCE: 4, LIMIT_WORKGROUPS: 8 });

// A record is: first argument word in the app's buffer, limit, mode, second limit, and from word 8 the checked
// arguments.
// For a dispatch the limits are the largest count per dimension and, in the mode LIMIT_WORKGROUPS, in total. For a draw
// they are how many vertices or indices, and how many instances, the bound buffers hold. One dispatch checks a run of
// records.
const CHECK_SHADER = `
@group(0) @binding(0) var<storage, read> source: array<u32>;
@group(0) @binding(1) var<storage, read_write> records: array<u32>;

@compute @workgroup_size(1) fn check(@builtin(global_invocation_id) id: vec3u) {
  let record = id.x * ${RECORD_WORDS}u;
  let start = records[record];
  let limit = records[record + 1u];
  let kind = records[record + 2u] & 3u;
  let allowsFirstInstance = (records[record + 2u] & ${MODE.ALLOW_FIRST_INSTANCE}u) != 0u;
  let limitsWorkgroups = (records[record + 2u] & ${MODE.LIMIT_WORKGROUPS}u) != 0u;
  let secondLimit = records[record + 3u];
  var a = source[start];
  var b = source[start + 1u];
  var c = source[start + 2u];
  var d = 0u;
  var e = 0u;
  var allowed = true;
  if (kind == 0u) {
    allowed = a <= limit && b <= limit && c <= limit;
    if (limitsWorkgroups && a != 0u && b != 0u) { // divides, because the product may not fit
      allowed = allowed && b <= secondLimit / a && c <= secondLimit / max(a * b, 1u);
    }
  } else {
    d = source[start + 3u];
    var firstInstance = d;
    if (kind == 2u) {
      e = source[start + 4u];
      firstInstance = e;
    }
    allowed = c <= limit && a <= limit - min(c, limit);
    allowed = allowed && firstInstance <= secondLimit && b <= secondLimit - min(firstInstance, secondLimit);
    allowed = allowed && (allowsFirstInstance || firstInstance == 0u);
  }
  if (!allowed) {
    a = 0u;
    b = 0u;
    c = 0u;
    d = 0u;
    e = 0u;
  }
  records[record + 8u] = a;
  records[record + 9u] = b;
  records[record + 10u] = c;
  records[record + 11u] = d;
  records[record + 12u] = e;
}
`;

// The record is: first value, count, multiplier, shift. A value becomes value * multiplier / 2^shift, with 96 bits
// between.
const TIMESTAMP_SHADER = `
@group(0) @binding(0) var<storage, read_write> values: array<u32>;
@group(0) @binding(1) var<storage, read> parameters: array<u32>;

fn multiplyLow(a: u32, b: u32) -> u32 { return a * b; }
fn multiplyHigh(a: u32, b: u32) -> u32 {
  let low = (a & 0xffffu) * (b & 0xffffu);
  let middle = (a >> 16u) * (b & 0xffffu) + (low >> 16u);
  let other = (a & 0xffffu) * (b >> 16u) + (middle & 0xffffu);
  return (a >> 16u) * (b >> 16u) + (middle >> 16u) + (other >> 16u);
}

@compute @workgroup_size(${CONVERT_WORKGROUP}) fn convert(@builtin(global_invocation_id) id: vec3u) {
  if (id.x < parameters[1u]) {
    let at = (parameters[0u] + id.x) * 2u;
    let multiplier = parameters[2u];
    let shift = parameters[3u];
    let low = multiplyLow(values[at], multiplier);
    let carried = multiplyHigh(values[at], multiplier);
    let middle = carried + multiplyLow(values[at + 1u], multiplier);
    let top = multiplyHigh(values[at + 1u], multiplier) + select(0u, 1u, middle < carried);
    if (shift == 0u) {
      values[at] = low;
      values[at + 1u] = middle;
    } else {
      values[at] = (low >> shift) | (middle << (32u - shift));
      values[at + 1u] = (middle >> shift) | (top << (32u - shift));
    }
  }
}
`;

/** Nanoseconds per tick as multiplier / 2^shift, with as many bits as fit in 32. */
function fixedPoint(period) {
  let shift = MAX_FRACTION_BITS;
  while (shift > 0 && Math.round(period * 2 ** shift) > 0xffffffff) shift--;
  return { multiplier: Math.round(period * 2 ** shift), shift };
}

/** The pages one recording uses. They return to the pool when the recording is spent or collected. */
class RecordPages {
  constructor(passes) {
    this.passes = passes;
    this.pages = [];
    this.next = 0; // records used in the last page
    passes.leases.register(this, this.pages, this);
  }

  get page() { return this.pages[this.pages.length - 1]; }

  /** Room for one record at a multiple of `alignment` records. Returns its index in `page`. */
  reserve(alignment) {
    let index = Math.ceil(this.next / alignment) * alignment;
    if (this.pages.length === 0 || index >= RECORDS_PER_PAGE) {
      this.pages.push(this.passes.takePage());
      index = 0;
    }
    this.next = index + 1;
    this.page.used = this.next;
    return index;
  }

  /** Send the parameters. The queue runs this before any later submission. */
  upload() {
    const { driver } = this.passes.core;
    for (const { native, words, used } of this.pages) {
      driver.writeBuffer(native, 0, new Uint8Array(words.buffer, 0, used * RECORD_BYTES));
    }
  }

  release() {
    this.passes.leases.unregister(this);
    this.passes.freePages.push(...this.pages);
    this.pages = [];
  }
}

class InternalPasses {
  constructor(core) {
    this.core = core;
    this.checks = null;
    this.timestamps = null;
    this.freePages = [];
    this.leases = new FinalizationRegistry(pages => {
      this.freePages.push(...pages);
    });
    // Records per bind offset step: a run of records starts at an offset the device can bind.
    this.runAlignment = Math.max(1, core.limits.minStorageBufferOffsetAlignment / RECORD_BYTES);
  }

  // === Pipelines, made on first use ===

  createPipeline(code, entryPoint, types) {
    const { driver, features, shaderStore } = this.core;
    const module = createWGSLModule(code, { features, target: driver.wgslTarget, store: shaderStore });
    if (!module.valid) {
      throw new DriverError(
        DRIVER_ERROR.UNSUPPORTED,
        `the frontend's ${entryPoint} shader does not compile: ${module.messages[0].message}`
      );
    }
    const entries = types.map((type, binding) => ({
      binding,
      visibility: GPUShaderStage.COMPUTE,
      kind: 'buffer',
      type,
      hasDynamicOffset: binding === 1,
      minBindingSize: 0,
    }));
    const groupLayout = driver.createBindGroupLayout({ label: '', entries });
    const layout = driver.createPipelineLayout({
      label: '',
      bindGroupLayouts: [groupLayout],
      immediateSize: 0,
    });
    const stage = { stage: 'compute', module, entryPoint, constants: Object.create(null), reflection: null };
    stage.reflection = reflectWGSL(module, stage);
    return { groupLayout, native: driver.createComputePipeline({ label: '', layout, compute: stage }) };
  }

  checkPipeline() {
    return (this.checks ??= this.createPipeline(CHECK_SHADER, 'check', ['read-only-storage', 'storage']));
  }
  timestampPipeline() {
    return (this.timestamps ??= this.createPipeline(TIMESTAMP_SHADER, 'convert', [
      'storage',
      'read-only-storage',
    ]));
  }

  // === Pages and bind groups ===

  takePage() {
    return (
      this.freePages.pop() ?? {
        native: this.core.driver.createBuffer({
          label: '',
          size: PAGE_BYTES,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
          mappedAtCreation: false,
        }),
        words: new Uint32Array(PAGE_BYTES / BYTES_PER_WORD),
        used: 0,
      }
    );
  }

  /** The part of a buffer that one storage binding covers around `offset`. */
  windowOf(buffer, offset) {
    const { maxStorageBufferBindingSize: largest, minStorageBufferOffsetAlignment: alignment } =
      this.core.limits;
    const step = Math.floor(largest / 2 / alignment) * alignment;
    const start = Math.floor(offset / step) * step;
    return {
      start,
      size: Math.floor(Math.min(largest, buffer.size - start) / BYTES_PER_WORD) * BYTES_PER_WORD,
    };
  }

  /** The app's buffer at binding 0 and a page at binding 1 with a dynamic offset. Cached with the app's buffer. */
  bindGroup(pipeline, buffer, { start, size }, page, boundRecords) {
    buffer.internalGroups ??= new Map();
    const groups = buffer.internalGroups.get(page) ?? new Map();
    buffer.internalGroups.set(page, groups);
    const key = `${pipeline === this.checks ? 'check' : 'convert'},${start},${boundRecords}`;
    let group = groups.get(key);
    if (group === undefined) {
      const entry = (binding, native, offset, bytes) => ({
        binding,
        buffer: native,
        offset,
        size: bytes,
        sampler: null,
        view: null,
      });
      group = this.core.driver.createBindGroup({
        label: '',
        layout: pipeline.groupLayout,
        entries: [
          entry(0, buffer.native, start, size),
          entry(1, page.native, 0, boundRecords * RECORD_BYTES),
        ],
      });
      groups.set(key, group);
      this.core.releaseWhenUnused(buffer, 'releaseBindGroup', group);
    }
    return group;
  }

  pagesOf(recorder) {
    return (recorder.pages ??= new RecordPages(this));
  }

  // === Indirect arguments ===

  writeRecord(page, index, ...words) {
    page.words.set(words, index * RECORD_WORDS);
  }

  /** Check one dispatch inside its compute pass. Replaces the pipeline and bind group 0. */
  checkDispatch(recorder, commands, buffer, offset, maxWorkgroups) {
    const pipeline = this.checkPipeline();
    const pages = this.pagesOf(recorder);
    const index = pages.reserve(this.runAlignment);
    const { page } = pages;
    const window = this.windowOf(buffer, offset);
    const isLimited = maxWorkgroups !== Infinity;
    this.writeRecord(
      page,
      index,
      (offset - window.start) / BYTES_PER_WORD,
      this.core.limits.maxComputeWorkgroupsPerDimension,
      isLimited ? MODE.DISPATCH | MODE.LIMIT_WORKGROUPS : MODE.DISPATCH,
      isLimited ? maxWorkgroups : 0
    );
    commands.push(
      COMMAND.SET_COMPUTE_PIPELINE,
      pipeline.native,
      COMMAND.SET_BIND_GROUP,
      0,
      this.bindGroup(pipeline, buffer, window, page, 1),
      1,
      index * RECORD_BYTES,
      COMMAND.DISPATCH,
      1,
      1,
      1
    );
    return { buffer: page.native, offset: index * RECORD_BYTES + CHECKED_OFFSET };
  }

  /** Checks for one render pass run in a compute pass before it, one dispatch per run of draws from the same buffer. */
  beginChecks(recorder) {
    return { recorder, runs: [] };
  }

  checkDraw({ recorder, runs }, { buffer, offset, isIndexed, limit, instances }) {
    this.checkPipeline(); // fails here, at the draw, when it cannot be made
    const pages = this.pagesOf(recorder);
    const window = this.windowOf(buffer, offset);
    let run = runs[runs.length - 1];
    const extendsRun =
      run !== undefined &&
      run.buffer === buffer &&
      run.window.start === window.start &&
      run.page === pages.page &&
      pages.next < RECORDS_PER_PAGE &&
      run.first + run.count === pages.next;
    const index = pages.reserve(extendsRun ? 1 : this.runAlignment);
    if (!extendsRun) {
      run = { buffer, window, page: pages.page, first: index, count: 0 };
      runs.push(run);
    }
    run.count++;
    const mode =
      (isIndexed ? MODE.DRAW_INDEXED : MODE.DRAW) |
      (this.core.features.has('indirect-first-instance') ? MODE.ALLOW_FIRST_INSTANCE : 0);
    this.writeRecord(run.page, index, (offset - window.start) / BYTES_PER_WORD, limit, mode, instances);
    return { buffer: run.page.native, offset: index * RECORD_BYTES + CHECKED_OFFSET };
  }

  /** The buffers that hold the checked arguments, each once. */
  checkedBuffers({ runs }) { return new Set(runs.map(({ page }) => page.native)); }

  endChecks({ runs }) {
    const pipeline = this.checkPipeline();
    const commands = [
      COMMAND.BEGIN_COMPUTE_PASS,
      { label: '', timestampWrites: null },
      COMMAND.SET_COMPUTE_PIPELINE,
      pipeline.native,
    ];
    for (const { buffer, window, page, first, count } of runs) {
      // Bound sizes come in powers of two, so that few bind groups serve all run lengths.
      const bound = Math.min(2 ** Math.ceil(Math.log2(count)), RECORDS_PER_PAGE - first);
      commands.push(
        COMMAND.SET_BIND_GROUP,
        0,
        this.bindGroup(pipeline, buffer, window, page, bound),
        1,
        first * RECORD_BYTES,
        COMMAND.DISPATCH,
        count,
        1,
        1
      );
    }
    commands.push(COMMAND.END_COMPUTE_PASS);
    return commands;
  }

  // === Timestamps ===

  convertTimestamps(recorder, commands, buffer, offset, count) {
    const pipeline = this.timestampPipeline();
    const pages = this.pagesOf(recorder);
    const index = pages.reserve(this.runAlignment);
    const { page } = pages;
    const window = this.windowOf(buffer, offset);
    const { multiplier, shift } = fixedPoint(this.core.driver.traits.timestampPeriod);
    this.writeRecord(page, index, (offset - window.start) / VALUE_BYTES, count, multiplier, shift);
    commands.push(
      COMMAND.BEGIN_COMPUTE_PASS,
      { label: '', timestampWrites: null },
      COMMAND.SET_COMPUTE_PIPELINE,
      pipeline.native,
      COMMAND.SET_BIND_GROUP,
      0,
      this.bindGroup(pipeline, buffer, window, page, 1),
      1,
      index * RECORD_BYTES,
      COMMAND.DISPATCH,
      Math.ceil(count / CONVERT_WORKGROUP),
      1,
      1,
      COMMAND.END_COMPUTE_PASS
    );
  }
}

export { InternalPasses, UNLIMITED, fixedPoint };
