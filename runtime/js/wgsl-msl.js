// Metal Shading Language output.
import { SPACES } from './wgsl-msl-expressions.js';
import { MSL_TARGET } from './wgsl-msl-target.js';
import { MetalTextures } from './wgsl-msl-textures.js';
import { entryProgram, stageOption } from './wgsl-module.js';

const ENTRY_NAME = 'doe_main';
const FUNCTIONS = Object.freeze({ vertex: 'vertex', fragment: 'fragment', compute: 'kernel' });
const INPUTS = Object.freeze({
  position: 'position',
  front_facing: 'front_facing',
  sample_index: 'sample_id',
  sample_mask: 'sample_mask',
  primitive_index: 'primitive_id',
  vertex_index: 'vertex_id',
  instance_index: 'instance_id',
  global_invocation_id: 'thread_position_in_grid',
  local_invocation_id: 'thread_position_in_threadgroup',
  local_invocation_index: 'thread_index_in_threadgroup',
  workgroup_id: 'threadgroup_position_in_grid',
  num_workgroups: 'threadgroups_per_grid',
  subgroup_id: 'simdgroup_index_in_threadgroup',
  subgroup_invocation_id: 'thread_index_in_simdgroup',
  subgroup_size: 'threads_per_simdgroup',
  num_subgroups: 'simdgroups_per_threadgroup',
});
const OUTPUTS = Object.freeze({
  position: 'position',
  frag_depth: 'depth(any)',
  sample_mask: 'sample_mask',
  clip_distances: 'clip_distance',
});
const INTERPOLATION = Object.freeze({ perspective: 'perspective', linear: 'no_perspective' });
const BARRIERS = Object.freeze({ workgroup: 'mem_threadgroup', storage: 'mem_device', texture: 'mem_texture' });

const IMMEDIATES_SLOT = 29;
const BUFFER_SIZES_SLOT = 30; // Bytes bound at each Metal buffer slot, as an array of uint indexed by that slot.
const ALL_SAMPLES = 0xffffffff;

// The Metal argument table of each resource. Everything that is not a texture or sampler is a buffer.
const tableOf = ({ type }) => (type.kind === 'sampler' || type.kind === 'texture' ? type.kind : 'buffer');

// Number the bindings one stage uses from zero, separately for each table.
function denseSlots(bindings) {
  const next = { buffer: 0, texture: 0, sampler: 0 };
  return new Map(bindings.map(root => [root, next[tableOf(root)]++]));
}

// Counts the rounds of a loop. An empty `asm` would be cheaper, but it crashes the Metal compiler when shader
// validation is on, and a volatile variable gives wrong results after a discard (both found by WebKit).
const ROUND_COUNTER = Object.freeze({
  declare: name => `ulong ${name} = 0ul;`,
  next: name => [`if (${name} == ~0ul) { break; }`, `${name} += 1ul;`],
});

class MetalGenerator extends MetalTextures {
  constructor(program, slots, { sampleMask, depthRangeSlot }) {
    super(program);
    this.stage = program.stage;
    this.slots = slots;
    this.sampleMask = sampleMask === ALL_SAMPLES ? undefined : sampleMask;
    this.depthRangeSlot = depthRangeSlot;
    this.clampsDepth =
      depthRangeSlot !== undefined && program.outputs.some(item => item.builtin === 'frag_depth');
    this.discardText = 'discard_fragment()';
    this.counterText = ROUND_COUNTER;
    this.addsMask = this.sampleMask !== undefined && !program.outputs.some(item => item.builtin === 'sample_mask');
    this.hasOutputs = program.outputs.length > 0 || this.addsMask;
  }
  slotOf(root) { return this.slots.get(root); }

  generate() {
    const { program } = this;
    for (const root of program.constants) {
      this.write(
        `constant ${this.declaration(root.type, this.nameOf(root))} = ${this.constant(root.type, root.init)};`
      );
    }
    for (const fn of program.functions) this.function(fn);
    this.entry();
    const context = this.contextLines(); // Names types, so it comes before the header is complete.
    return [...this.header(), ...context, ''].concat(this.lines, '').join('\n');
  }

  // === Module variables: every function that may need them gets them in one structure ===
  memberType(root) {
    const { type, space, access } = root;
    if (space !== 'handle') {
      const constant = space === 'storage' && access === 'read' ? 'const ' : '';
      return `${constant}${SPACES[space]} ${this.type(type)}*`;
    }
    return type.kind === 'sampler' ? 'sampler' : this.textureType(type);
  }
  contextLines() {
    const members = this.program.variables.map(root => `  ${this.memberType(root)} ${this.nameOf(root)};`);
    if (this.usesSizes) members.push('  constant uint* sizes;');
    return ['struct DoeModule {', ...members, '};'];
  }

  function({ params, result, body, pure, ...fn }) {
    const list = params.map(param =>
      param.kind === 'reference'
        ? `thread ${this.declaration(param.root.type, `&${this.nameOf(param.root)}`)}`
        : this.declaration(param.variable.type, this.nameOf(param.variable))
    );
    if (!pure) list.unshift('thread DoeModule& doe');
    this.open(`${result ? this.type(result) : 'void'} ${this.nameOf(fn)}(${list.join(', ')})`);
    this.statements(body);
    this.close();
  }
  callText(target, args) {
    const texts = args.map(arg => (arg.kind === 'reference' ? this.nameOf(arg.root) : this.bare(arg)));
    if (!target.pure) texts.unshift('doe');
    return `${this.nameOf(target)}(${texts.join(', ')})`;
  }

  // === Entry point ===
  entry() {
    const { program, stage } = this;
    const params = [];
    for (const item of program.interface) this.inputParameter(item, params);
    const members = program.variables.map(root => this.resource(root, params));
    const located = program.interface.filter(item => !item.builtin);
    if (located.length) {
      params.unshift('DoeInputs doe_in [[stage_in]]');
      this.interfaceStructure('DoeInputs', located.map(item => this.locationField(item, 'input')));
    }
    if (this.hasOutputs) this.outputStructure();
    if (this.hasOutputs) this.returnText = 'return doe_out;';
    // The body is printed first, because it decides whether the buffer sizes are needed.
    const lines = this.takeLines(() => this.statements(program.body));
    if (this.usesSizes) {
      members.push('doe_sizes');
      params.push(`constant uint* doe_sizes [[buffer(${BUFFER_SIZES_SLOT})]]`);
    }
    if (this.clampsDepth) params.push(`constant float2& doe_depth_range [[buffer(${this.depthRangeSlot})]]`);
    const returned = this.hasOutputs ? 'DoeOutputs' : 'void';
    this.open(`${FUNCTIONS[stage]} ${returned} ${ENTRY_NAME}(${params.join(',\n    ')})`);
    if (this.hasOutputs) this.write('DoeOutputs doe_out{};');
    if (this.addsMask) this.write(`doe_out.sample_mask = ${this.sampleMask}u;`);
    this.declareMemory();
    this.write(`DoeModule doe{${members.join(', ')}};`);
    for (const line of lines) this.lines.push(line);
    this.close();
  }
  /** The pointer or handle of a module variable. Resources become arguments; `declareMemory` adds the others. */
  resource(root, params) {
    const { space, type } = root;
    const name = this.nameOf(root);
    if (space === 'workgroup' || space === 'private') return `&${name}`;
    const slot = space === 'immediate' ? IMMEDIATES_SLOT : this.slotOf(root);
    params.push(`${this.memberType(root)} ${name} [[${space === 'handle' ? tableOf({ type }) : 'buffer'}(${slot})]]`);
    return name;
  }
  declareMemory() {
    for (const root of this.program.variables) {
      const { space, type, init } = root;
      if (space === 'workgroup') this.write(`threadgroup ${this.declaration(type, this.nameOf(root))};`);
      if (space !== 'private') continue;
      const value = init === null || init === undefined ? this.zero(type) : this.constant(type, init);
      this.write(`${this.declaration(type, this.nameOf(root))} = ${value};`);
    }
  }

  // === Stage interface ===
  inputParameter({ builtin, type }, params) {
    if (builtin) params.push(`${this.type(type)} doe_${builtin} [[${INPUTS[builtin]}]]`);
  }
  inputText({ index }) {
    const { builtin, location } = this.program.interface[index];
    return builtin ? `doe_${builtin}` : `doe_in.location_${location}`;
  }
  interfaceStructure(name, fields) {
    this.open(`struct ${name}`);
    for (const field of fields) this.write(field);
    this.close('};');
  }
  locationField({ location, type, interpolation, sampling, blendSrc }, direction) {
    const name = `${this.type(type)} location_${location}`;
    if (this.stage === 'vertex' && direction === 'input') return `${name} [[attribute(${location})]];`;
    if (this.stage === 'fragment' && direction === 'output') {
      const second = blendSrc === null || blendSrc === undefined ? '' : `, index(${blendSrc})`;
      return `${name}${second && `_${blendSrc}`} [[color(${location})${second}]];`;
    }
    const how =
      interpolation === 'flat'
        ? 'flat'
        : interpolation && `${sampling ?? 'center'}_${INTERPOLATION[interpolation]}`;
    return `${name} [[user(locn${location})${how ? `, ${how}` : ''}]];`;
  }
  outputStructure() {
    const { outputs } = this.program;
    const fields = outputs.map(item => {
      const { builtin, type, invariant } = item;
      if (!builtin) return this.locationField(item, 'output');
      if (builtin === 'clip_distances') return `float ${builtin} [[clip_distance]] [${type.count}];`;
      return `${this.type(type)} ${builtin} [[${OUTPUTS[builtin]}${invariant ? ', invariant' : ''}]];`;
    });
    if (this.addsMask) fields.push('uint sample_mask [[sample_mask]];');
    this.interfaceStructure('DoeOutputs', fields);
  }
  output({ index, value }) {
    const { builtin, location, blendSrc, type } = this.program.outputs[index];
    const text = this.value(value);
    if (builtin === 'clip_distances') {
      for (let i = 0; i < type.count; i++) this.write(`doe_out.${builtin}[${i}] = ${text}.items[${i}];`);
      return;
    }
    const second = blendSrc === null || blendSrc === undefined ? '' : `_${blendSrc}`;
    this.write(`doe_out.${builtin ?? `location_${location}${second}`} = ${this.limited(builtin, text)};`);
  }
  /** An output as WebGPU limits it: samples by the mask of the pipeline, depth by the range of the viewport. */
  limited(builtin, text) {
    if (builtin === 'sample_mask' && this.sampleMask !== undefined) return `${text} & ${this.sampleMask}u`;
    if (builtin === 'frag_depth' && this.clampsDepth) return `clamp(${text}, doe_depth_range.x, doe_depth_range.y)`;
    return text;
  }

  // === Effects ===
  store(node) { this.write(`${this.storeText(node)};`); }
  atomic({ op, path, args, result }) {
    const memory = `&${this.pathText(path)}`;
    const values = args.map(arg => this.bare(arg));
    const relaxed = 'memory_order_relaxed';
    if (op === 'compareExchange') {
      const [comparator, value] = values;
      const name = this.nameOf(result);
      const [old, exchanged] = result.type.members.map(member => `${name}.${this.memberName(member)}`);
      this.declare(result, this.zero(result.type));
      this.write(`${old} = ${comparator};`);
      this.write(
        `${exchanged} = atomic_compare_exchange_weak_explicit(${memory}, &${old}, ${value}, ${relaxed}, ${relaxed});`
      );
      return;
    }
    const verb = op === 'load' || op === 'store' || op === 'exchange' ? op : `fetch_${op}`;
    const text = `atomic_${verb}_explicit(${[memory, ...values, relaxed].join(', ')})`;
    if (result) this.declare(result, text); else this.write(`${text};`);
  }
  barrier(memory) { this.write(`threadgroup_barrier(mem_flags::${BARRIERS[memory]});`); }
}

/**
 * Metal source for one stage of a parsed module. `slot(group, binding)` returns the index of a resource in
 * the Metal table of its kind (buffer, texture or sampler) for this stage. Without it, the bindings this
 * stage uses are numbered from zero in (group, binding) order, each kind on its own. The returned `bindings`
 * list the slots that were used. `sampleMask` is the fixed mask of a fragment stage, and `depthRangeSlot` is the
 * buffer slot of the viewport's depth range; see WGSL.md.
 */
function generateMSL(module, stage, { slot, sampleMask, depthRangeSlot } = {}) {
  const limits = {
    sampleMask: stageOption(stage, 'fragment', 'sampleMask', sampleMask),
    depthRangeSlot: stageOption(stage, 'fragment', 'depthRangeSlot', depthRangeSlot),
  };
  return emitMetal(entryProgram(module, stage, MSL_TARGET), slot, limits);
}

function emitMetal(program, slot, limits = {}) {
  const { bindings } = program;
  const slots = slot ? new Map(bindings.map(root => [root, slot(root.group, root.binding)])) : denseSlots(bindings);
  const generator = new MetalGenerator(program, slots, limits);
  return {
    msl: generator.generate(),
    entryPoint: ENTRY_NAME,
    bindings: bindings.map(root => ({
      group: root.group,
      binding: root.binding,
      table: tableOf(root),
      slot: slots.get(root),
    })),
    usesBufferSizes: generator.usesSizes,
    usesDepthRange: generator.clampsDepth,
  };
}

export { denseSlots, emitMetal, generateMSL };
