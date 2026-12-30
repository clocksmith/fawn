// Shader Model 6 HLSL output. The native DXC toolchain owns final DXIL generation.
import { checkWGSL } from './wgsl-check.js';
import { HLSL_TARGET } from './wgsl-hlsl-target.js';
import { HlslTextures, LANES, isWritable } from './wgsl-hlsl-textures.js';
import { entryProgram, generatedCode, stageOption } from './wgsl-module.js';
import { buildProgram } from './wgsl-program.js';
import { entryMetadata, workgroupMemorySize } from './wgsl-reflect.js';
import { BOOL, F16, F32, I32, elementOf, withElement } from './wgsl-type-system.js';

const ENTRY_NAME = 'doe_main';
const PROFILES = Object.freeze({ compute: 'cs', vertex: 'vs', fragment: 'ps' });
const MODEL = Object.freeze({ base: '6_0', half: '6_2', waveSize: '6_6' });
const INPUTS = Object.freeze({
  position: 'SV_Position',
  front_facing: 'SV_IsFrontFace',
  sample_index: 'SV_SampleIndex',
  sample_mask: 'SV_Coverage',
  primitive_index: 'SV_PrimitiveID',
  vertex_index: 'SV_VertexID',
  instance_index: 'SV_InstanceID',
  global_invocation_id: 'SV_DispatchThreadID',
  local_invocation_id: 'SV_GroupThreadID',
  local_invocation_index: 'SV_GroupIndex',
  workgroup_id: 'SV_GroupID',
});
const OUTPUTS = Object.freeze({ position: 'SV_Position', frag_depth: 'SV_Depth', sample_mask: 'SV_Coverage' });
const COMPUTED_INPUTS = Object.freeze({
  subgroup_size: 'WaveGetLaneCount()',
  subgroup_invocation_id: 'WaveGetLaneIndex()',
  subgroup_id: 'doe_subgroup_id',
  num_subgroups: 'doe_num_subgroups',
});
// HLSL does not number the subgroups of a workgroup. They are numbered by their lowest invocation, never by who comes first:
// programs add up what the subgroups found in this order, and sums of floats would change from run to run. One bit for
// each invocation says whether a subgroup starts there.
const STARTS_BITS = 32;
const GROUPSHARED_BYTES = 32768; // the most that DXC lets a shader declare
const subgroupStarts = (words) => `groupshared uint doe_subgroup_starts[${words}];`;
const numberSubgroups = (words, index) => [
  `const uint doe_start = WaveActiveMin(${index});`,
  `if (${index} % 32u == 0u) doe_subgroup_starts[${index} / 32u] = 0u;`,
  'GroupMemoryBarrierWithGroupSync();',
  'if (WaveIsFirstLane()) InterlockedOr(doe_subgroup_starts[doe_start / 32u], 1u << (doe_start % 32u));',
  'GroupMemoryBarrierWithGroupSync();',
  'uint doe_subgroup_id = countbits(doe_subgroup_starts[doe_start / 32u] & ((1u << (doe_start % 32u)) - 1u));',
  'uint doe_num_subgroups = 0u;',
  `for (uint doe_word = 0u; doe_word < ${words}u; doe_word++) {`,
  '  const uint doe_count = countbits(doe_subgroup_starts[doe_word]);',
  '  if (doe_word < doe_start / 32u) doe_subgroup_id += doe_count;',
  '  doe_num_subgroups += doe_count;',
  '}',
];
// The same for a shader that leaves no room for all the bits: they take turns in one word, which costs more barriers.
const numberSubgroupsInOneWord = (words, index) => [
  `const uint doe_start = WaveActiveMin(${index});`,
  'uint doe_subgroup_id = 0u;',
  'uint doe_num_subgroups = 0u;',
  `for (uint doe_word = 0u; doe_word < ${words}u; doe_word++) {`,
  `  if (${index} == 0u) doe_subgroup_starts[0] = 0u;`,
  '  GroupMemoryBarrierWithGroupSync();',
  '  if (WaveIsFirstLane() && doe_start / 32u == doe_word) InterlockedOr(doe_subgroup_starts[0], 1u << (doe_start % 32u));',
  '  GroupMemoryBarrierWithGroupSync();',
  '  const uint doe_starts = doe_subgroup_starts[0];',
  '  if (doe_word < doe_start / 32u) doe_subgroup_id += countbits(doe_starts);',
  '  if (doe_word == doe_start / 32u) doe_subgroup_id += countbits(doe_starts & ((1u << (doe_start % 32u)) - 1u));',
  '  doe_num_subgroups += countbits(doe_starts);',
  '  GroupMemoryBarrierWithGroupSync();',
  '}',
];
// Constants the driver supplies for values Direct3D does not give a shader.
const HIDDEN_SPACE = 7;
const HIDDEN = Object.freeze({
  num_workgroups: { register: 0, declaration: 'uint3 doe_num_workgroups' },
  first: { register: 1, declaration: 'uint2 doe_first' },
});
const IMMEDIATES_REGISTER = 3;
const FIRST = Object.freeze({ vertex_index: 'x', instance_index: 'y' });
const ROW_BYTES = 16;
// Direct3D has no snorm10-10-10-2 format. The driver binds its bits as unsigned integers and the shader decodes them.
const SNORM10 = [
  'float4 doe_snorm10(uint4 v) {',
  '  int4 lanes = int4(v << uint4(22u, 22u, 22u, 30u)) >> uint4(22u, 22u, 22u, 30u);',
  '  return max(float4(lanes) / float4(511.0f, 511.0f, 511.0f, 1.0f), -1.0f);',
  '}',
];
const CLIP_ROW = 4; // Clip distances travel in vectors of up to four.
const MASK_LOCATIONS = 32;

const INTERLOCKED = Object.freeze({
  exchange: 'Exchange',
  store: 'Exchange',
  load: 'Or',
  add: 'Add',
  sub: 'Add',
  min: 'Min',
  max: 'Max',
  and: 'And',
  or: 'Or',
  xor: 'Xor',
});
const BARRIERS = Object.freeze({
  workgroup: 'GroupMemoryBarrierWithGroupSync()',
  storage: 'DeviceMemoryBarrierWithGroupSync()',
  texture: 'DeviceMemoryBarrierWithGroupSync()',
});

/** Direct3D pairs stages by register, so both declare locations in order, then the position, then what only one of them has. */
const registerOf = ({ builtin, location }) => location ?? (builtin === 'position' ? MASK_LOCATIONS : MASK_LOCATIONS + 1);
const byRegister = (a, b) => registerOf(a) - registerOf(b) || (a.blendSrc ?? 0) - (b.blendSrc ?? 0);
const isFlat = ({ type, interpolation }) => interpolation === 'flat' || (type !== BOOL && elementOf(type).integer);

class HlslGenerator extends HlslTextures {
  constructor(program, { interstageMask, snorm10Mask = 0 } = {}) {
    super(program);
    this.snorm10Mask = snorm10Mask;
    this.stage = program.stage;
    this.interstageMask = interstageMask;
    this.discardText = 'discard';
    this.hidden = new Set();
    // Private variables get their first value in the entry point. DXC turns an initializer into the starting value of
    // a DXIL global, and older WARP versions leave such a global unset when a shader indexes it.
    this.starts = [];
  }

  generate() {
    const { program } = this;
    for (const root of program.constants) {
      const value = this.initializer(root.type, root.init);
      this.definitions.push(`static const ${this.declaration(root.type, this.nameOf(root))} = ${value};`);
    }
    const resources = program.variables.map(root => this.variable(root));
    this.numbersSubgroups = program.interface.some(({ builtin }) => builtin === 'subgroup_id' || builtin === 'num_subgroups');
    if (this.numbersSubgroups) resources.push(subgroupStarts(this.hasRoomForStarts ? this.startsWords : 1));
    for (const fn of program.functions) this.function(fn);
    this.entry();
    const hidden = [...this.hidden].map(name => {
      const { register, declaration } = HIDDEN[name];
      return `cbuffer doe_hidden_${name} : register(b${register}, space${HIDDEN_SPACE}) { ${declaration}; };`;
    });
    const helpers = [...this.helpers.values()].flat();
    return [...this.definitions, ...resources, ...hidden, ...helpers].concat(this.lines, '').join('\n');
  }
  /** How many words hold a bit for each invocation of the workgroup. */
  get startsWords() { return Math.ceil(this.program.workgroupSize.reduce((all, size) => all * size) / STARTS_BITS); }

  get hasRoomForStarts() {
    return workgroupMemorySize(this.program.variables) + this.startsWords * Uint32Array.BYTES_PER_ELEMENT <= GROUPSHARED_BYTES;
  }

  get profile() {
    const model = this.program.subgroupSize ? MODEL.waveSize : this.usesHalf ? MODEL.half : MODEL.base;
    return `${PROFILES[this.stage]}_${model}`;
  }

  // === Module variables ===
  variable(root) {
    const { type, space, access, init, group, binding } = root;
    const name = this.nameOf(root);
    const at = letter => `register(${letter}${binding}, space${group})`;
    switch (space) {
      case 'private':
        this.starts.push(`${name} = ${(init ?? null) === null ? this.zero(type) : this.constant(type, init)}`);
        return `static ${this.declaration(type, name)};`;
      case 'workgroup':
        return `groupshared ${this.sharedDeclaration(type, name)};`;
      case 'uniform':
      case 'immediate': {
        const place =
          space === 'uniform' ? at('b') : `register(b${IMMEDIATES_REGISTER}, space${HIDDEN_SPACE})`;
        const rows = Math.ceil(type.size / ROW_BYTES);
        return `cbuffer doe_buffer_${name} : ${place} { uint4 ${name}[${rows}]; };`;
      }
      case 'storage':
        return access === 'read'
          ? `ByteAddressBuffer ${name} : ${at('t')};`
          : `RWByteAddressBuffer ${name} : ${at('u')};`;
      default:
        if (type.kind === 'sampler')
          return `${type.comparison ? 'SamplerComparisonState' : 'SamplerState'} ${name} : ${at('s')};`;
        return `${this.textureType(type)} ${name} : ${at(isWritable(type) ? 'u' : 't')};`;
    }
  }

  // Only an array at the root uses native dimensions. Members of a structure keep their value types.
  sharedDeclaration(type, name) {
    let dimensions = '';
    while (type.kind === 'array') {
      dimensions += `[${type.count}]`;
      type = type.element;
    }
    return this.declaration(type, name) + dimensions;
  }

  // === Functions ===
  function({ params, result, body, ...fn }) {
    const list = params.map(param =>
      param.kind === 'reference'
        ? // inout copies the value back. Of two arguments that name the same variable, only a written one may.
          `${param.isWritten ? 'inout ' : ''}${this.declaration(param.root.type, this.nameOf(param.root))}`
        : this.declaration(param.variable.type, this.nameOf(param.variable))
    );
    this.open(`${result ? this.type(result) : 'void'} ${this.nameOf(fn)}(${list.join(', ')})`);
    this.functionBody(body, result);
    this.close();
  }
  callText(target, args) {
    return `${this.nameOf(target)}(${args
      .map(arg => (arg.kind === 'reference' ? this.nameOf(arg.root) : this.bare(arg)))
      .join(', ')})`;
  }

  // === Entry point ===
  entry() {
    const { program, stage } = this;
    const inputs = program.interface
      .filter(({ builtin }) => !builtin || Object.hasOwn(INPUTS, builtin))
      .sort(byRegister);
    if (inputs.length) this.structureOf('DoeInputs', inputs.flatMap(item => this.inputField(item)));
    if (program.outputs.length)
      this.structureOf(
        'DoeOutputs',
        [...program.outputs].sort(byRegister).flatMap(item => this.outputField(item))
      );
    if (stage === 'compute') {
      this.write(`[numthreads(${program.workgroupSize.join(', ')})]`);
      if (program.subgroupSize) this.write(`[WaveSize(${program.subgroupSize})]`);
    }
    const parameters = inputs.length ? ['DoeInputs doe_in'] : [];
    // An input may be declared only once.
    const hasIndex = inputs.some(({ builtin }) => builtin === 'local_invocation_index');
    if (this.numbersSubgroups && !hasIndex) parameters.push('uint doe_index : SV_GroupIndex');
    this.open(`${program.outputs.length ? 'DoeOutputs' : 'void'} ${ENTRY_NAME}(${parameters.join(', ')})`);
    if (program.outputs.length) {
      this.write('DoeOutputs doe_out = (DoeOutputs)0;');
      this.returnText = 'return doe_out;';
    }
    for (const start of this.starts) this.write(`${start};`);
    if (this.numbersSubgroups) {
      const index = hasIndex ? 'doe_in.local_invocation_index' : 'doe_index';
      const lines = this.hasRoomForStarts ? numberSubgroups : numberSubgroupsInOneWord;
      for (const line of lines(this.startsWords, index)) this.write(line);
    }
    this.statements(program.body);
    this.close();
  }
  structureOf(name, fields) {
    this.open(`struct ${name}`);
    for (const field of fields) this.write(field);
    this.close('};');
  }
  /** Half floats travel as float, which needs no optional feature. */
  interfaceType({ type }) { return this.type(elementOf(type) === F16 ? withElement(type, F32) : type); }
  modifiers(item) {
    if (isFlat(item)) return 'nointerpolation ';
    const { interpolation, sampling } = item;
    return `${interpolation === 'linear' ? 'noperspective ' : ''}${
      sampling === 'centroid' || sampling === 'sample' ? `${sampling} ` : ''
    }`;
  }
  inputField(item) {
    const { builtin, location } = item;
    if (builtin) return `${this.type(item.type)} ${builtin} : ${INPUTS[builtin]};`;
    const type = this.isSnorm10(item) ? 'uint4' : this.interfaceType(item);
    return `${
      this.stage === 'fragment' ? this.modifiers(item) : ''
    }${type} location_${location} : TEXCOORD${location};`;
  }
  isSnorm10({ location }) { return location < MASK_LOCATIONS && Boolean(this.snorm10Mask >>> location & 1); }
  inputText({ index, type }) {
    const item = this.program.interface[index];
    const { builtin, location } = item;
    if (!builtin) {
      const text = `doe_in.location_${location}`;
      if (!this.isSnorm10(item)) return elementOf(type) === F16 ? `${this.type(type)}(${text})` : text;
      if (!elementOf(type).float) this.unsupported(`location ${location} has an integer type and a snorm format`);
      return `${this.type(type)}(${this.helper('snorm10', SNORM10)}(${text}).${LANES.slice(0, type.width ?? 1)})`;
    }
    if (Object.hasOwn(COMPUTED_INPUTS, builtin)) return COMPUTED_INPUTS[builtin];
    if (Object.hasOwn(HIDDEN, builtin)) {
      this.hidden.add(builtin);
      return `doe_${builtin}`;
    }
    if (!Object.hasOwn(INPUTS, builtin)) this.unsupported(`the built-in input '${builtin}' is not available in HLSL`);
    const text = `doe_in.${builtin}`;
    if (Object.hasOwn(FIRST, builtin)) {
      this.hidden.add('first');
      return `(${text} + doe_first.${FIRST[builtin]})`;
    }
    return builtin === 'position' ? `float4(${text}.xyz, 1.0f / ${text}.w)` : text; // Direct3D gives w itself.
  }

  /** Whether the next stage reads this output. */
  isDeclared({ location }) {
    if (location === undefined || this.interstageMask === undefined) return true;
    if (location >= MASK_LOCATIONS) this.unsupported(`location ${location} does not fit in interstageMask`);
    return Boolean(this.interstageMask >>> location & 1);
  }
  outputField(item) {
    if (!this.isDeclared(item)) return [];
    const { builtin, location, type, blendSrc } = item;
    if (builtin === 'clip_distances') {
      return Array.from({ length: Math.ceil(type.count / CLIP_ROW) }, (_, row) =>
        `float${Math.min(CLIP_ROW, type.count - row * CLIP_ROW)} clip_${row} : SV_ClipDistance${row};`);
    }
    if (builtin) return `${item.invariant ? 'precise ' : ''}${this.type(type)} ${builtin} : ${OUTPUTS[builtin]};`;
    if (this.stage === 'fragment')
      return `${this.interfaceType(item)} ${this.outputName(item)} : SV_Target${
        blendSrc ? blendSrc : location
      };`;
    return `${this.modifiers(item)}${this.interfaceType(item)} ${this.outputName(item)} : TEXCOORD${location};`;
  }
  outputName({ location, blendSrc }) { return `location_${location}${blendSrc ? `_${blendSrc}` : ''}`; }
  output({ index, value }) {
    const item = this.program.outputs[index];
    if (!this.isDeclared(item)) return;
    const { builtin, type } = item;
    const text = this.value(value);
    if (builtin === 'clip_distances') {
      for (let i = 0; i < type.count; i++) {
        const row = Math.floor(i / CLIP_ROW);
        const isScalar = type.count - row * CLIP_ROW === 1;
        this.write(`doe_out.clip_${row}${isScalar ? '' : `[${i % CLIP_ROW}]`} = ${text}.items[${i}];`);
      }
      return;
    }
    const converted = !builtin && elementOf(type) === F16 ? `${this.interfaceType(item)}(${text})` : text;
    this.write(`doe_out.${builtin ?? this.outputName(item)} = ${converted};`);
  }

  // === Effects ===
  storeText({ path, value }) { return `${this.pathText(path)} = ${this.bare(value)}`; }
  store(node) { this.write(`${this.storeText(node)};`); }
  storeBytes({ root, offset, value }) {
    const { type } = value;
    const name = this.nameOf(root), at = this.bare(offset), text = this.bare(value);
    if (elementOf(type) === F16) this.write(`${name}.Store<${this.type(type)}>(${at}, ${text});`);
    else this.write(`${name}.Store${type.width ?? ''}(${at}, ${this.wordsOf(type, text)});`);
  }
  wordsOf(type, text) {
    const element = elementOf(type);
    return element === F32 ? `asuint(${text})` : element === I32 ? this.unsigned(type, text) : text;
  }
  /** Every operation is interlocked, loads and stores too, so that they are atomic together. */
  atomic({ op, path, args, result, element, offset }) {
    const values = op === 'load' ? [this.zero(element)] : args.map(arg => this.bare(arg));
    if (op === 'sub') values[0] = this.unary({ op: '-', type: element, value: args[0] });
    const old = result && op !== 'compareExchange' ? this.nameOf(result) : `old_${this.program.nextId++}`;
    this.write(`${this.type(element)} ${old};`);
    const where = offset ? this.bare(offset) : this.pathText(path);
    const method = `${offset ? `${this.nameOf(path.root)}.` : ''}Interlocked${
      op === 'compareExchange' ? 'CompareExchange' : INTERLOCKED[op]
    }`;
    this.write(`${method}(${[where, ...values, old].join(', ')});`);
    if (op === 'compareExchange') this.declare(result, `${this.maker(result.type)}(${old}, ${old} == ${values[0]})`);
  }
  barrier(memory) { this.write(`${BARRIERS[memory]};`); }
}

function emitHLSL(program, options) {
  const generator = new HlslGenerator(program, options);
  const hlsl = generator.generate();
  return { hlsl, targetProfile: generator.profile, needs16BitTypes: generator.usesHalf };
}

/**
 * Shader Model 6 HLSL for one stage of a parsed module. Resources use the register equal to their WGSL
 * binding and the space equal to their group. `interstageMask` has a bit for each user output location of a
 * vertex stage that the fragment stage reads, and `snorm10Mask` one for each vertex input whose format is
 * snorm10-10-10-2; see WGSL.md.
 */
function generateHLSL(module, stage, { interstageMask, snorm10Mask } = {}) {
  const options = { interstageMask: stageOption(stage, 'vertex', 'interstageMask', interstageMask),
    snorm10Mask: stageOption(stage, 'vertex', 'snorm10Mask', snorm10Mask) };
  return generatedCode(module, stage, HLSL_TARGET, () => JSON.stringify(options), () =>
    ({ ...emitHLSL(entryProgram(module, stage, HLSL_TARGET), options), entryPoint: ENTRY_NAME }));
}

/** Parse, check and generate in one call. */
function compileWGSLToHLSL(source, entryPoint = 'main', stage = 'compute', constants) {
  const program = buildProgram(checkWGSL(source), { stage, entryPoint, constants }, HLSL_TARGET);
  return { ...emitHLSL(program), ...entryMetadata(program) };
}

export { compileWGSLToHLSL, generateHLSL };
