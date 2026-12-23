// Metal Shading Language output.
import { legacyProgram, stageMask } from './wgsl-module.js';
import { emitProgram, stageOutput, textStructures, textTypes } from './wgsl-text.js';
import { SyntaxFailure } from './wgsl-parse.js';

const METAL_INPUTS = Object.freeze({
  position: 'position',
  front_facing: 'front_facing',
  vertex_index: 'vertex_id',
  instance_index: 'instance_id',
  global_invocation_id: 'thread_position_in_grid',
  local_invocation_id: 'thread_position_in_threadgroup',
  local_invocation_index: 'thread_index_in_threadgroup',
  workgroup_id: 'threadgroup_position_in_grid',
});

// Bytes bound at each Metal buffer slot, as an array of uint indexed by that slot.
const BUFFER_SIZES_SLOT = 30;
const ALL_SAMPLES = 0xffffffff;

// The Metal argument table of each resource kind. Everything else is a buffer.
const TABLES = Object.freeze({ sampler: 'sampler', texture: 'texture', 'storage-texture': 'texture', 'external-texture': 'texture' });
function tableOf({ kind }) { return TABLES[kind] ?? 'buffer'; }

// Number the bindings one stage uses from zero, separately for each table.
function denseSlots(bindings) {
  const next = { buffer: 0, texture: 0, sampler: 0 };
  return new Map(bindings.map(binding => [binding, next[tableOf(binding)]++]));
}

function emitMetal(ir, slots) {
  const bufferParameter = (binding, i) => {
    const qualifier = binding.bufferType === 'uniform' ? 'constant' : binding.access === 'read' ? 'device const' : 'device';
    return `${qualifier} ${textTypes[binding.type]} *b${i}`;
  };
  const length = (binding) => {
    const available = `(doe_sizes[${slots.get(binding)}] / ${binding.bufferType === 'uniform' ? 16 : 4}u)`;
    return binding.elementCount === undefined ? available : `min(${available}, ${binding.elementCount}u)`;
  };
  const memory = [...ir.variables.values()];
  const memoryType = v => `${v.space === 'workgroup' ? 'threadgroup' : 'thread'} ${textTypes[v.type] ?? v.type}`;
  const parameters = ir.bindings.map(binding => bufferParameter(binding, slots.get(binding)));
  const { statements, helpers } = emitProgram(ir, {
    extraParams: parameters
      .concat(ir.bindings.length ? ['constant uint *doe_sizes'] : [], memory.map(v => `${memoryType(v)} &${v.id}`)),
    extraArgs: ir.bindings.map(binding => 'b' + slots.get(binding)).concat(ir.bindings.length ? ['doe_sizes'] : [], memory.map(v => v.id)),
    workgroupBarrier: 'threadgroup_barrier(mem_flags::mem_threadgroup)',
    returnValue: value => `return doe_pack_output(${value});`,
    length,
    load: (binding, index) => `doe_load(b${slots.get(binding)}, ${index}, ${length(binding)})`,
    store: (binding, index, value) =>
      `doe_store(b${slots.get(binding)}, ${index}, ${length(binding)}, ${value});`,
    bitcast: (type, value) => `as_type<${textTypes[type]}>(${value})`,
    asInt: (value) => `as_type<int>(${value})`,
    asUint: (value) => `as_type<uint>(${value})`,
  });
  const args = ir.bindings.map((binding, i) => `${parameters[i]} [[buffer(${slots.get(binding)})]]`);
  if (args.length) args.push(`constant uint *doe_sizes [[buffer(${BUFFER_SIZES_SLOT})]]`);
  const definitions = [];
  const locations = ir.inputs.filter(input => input.location !== undefined);
  if (locations.length) {
    definitions.push('struct DoeInputs {');
    for (const { location, type } of locations) {
      const attribute = ir.stage === 'vertex' ? `attribute(${location})` : `user(locn${location})`;
      definitions.push(`  ${textTypes[type]} location_${location} [[${attribute}]];`);
    }
    definitions.push('};');
    args.push('DoeInputs doe_inputs [[stage_in]]');
  }
  for (const { builtin, type } of ir.inputs.filter(input => input.builtin))
    args.push(`${textTypes[type]} doe_${builtin} [[${METAL_INPUTS[builtin]}]]`);
  definitions.push(...stageOutput(ir, ({ builtin, location }) => {
    if (builtin === 'position') return '[[position]]';
    return ir.stage === 'vertex' ? `[[user(locn${location})]]` : `[[color(${location})]]`;
  }));
  return [
    '#include <metal_stdlib>',
    'using namespace metal;',
    'template<typename T> inline T doe_load(device const T *p, uint i, uint count) {',
    '  return i < count ? p[i] : T(0);',
    '}',
    'template<typename T> inline T doe_load(constant T *p, uint i, uint count) {',
    '  return i < count ? p[i] : T(0);',
    '}',
    'template<typename T> inline void doe_store(device T *p, uint i, uint count, T v) {',
    '  if (i < count) p[i] = v;',
    '}',
    ...textStructures(ir),
    ...helpers,
    ...definitions,
    `${ir.stage === 'compute' ? 'kernel' : ir.stage} ${ir.output ? 'DoeOutput' : 'void'} doe_main(${args.join(',\n    ')}) {`,
    ...locations.map(({ location }) => `  auto doe_location_${location} = doe_inputs.location_${location};`),
    ...memory.map(v => `  ${memoryType(v)} ${v.id};`),
    ...statements,
    '}',
    '',
  ].join('\n');
}

/**
 * Metal source for one stage of a parsed module. `slot(group, binding)` returns the index of a resource in
 * the Metal table of its kind (buffer, texture or sampler) for this stage. Without it, the bindings this
 * stage uses are numbered from zero in (group, binding) order, each kind on its own. The returned `bindings`
 * list the slots that were used. `sampleMask` is the fixed mask of a fragment stage; see WGSL.md.
 */
function generateMSL(module, stage, { slot, sampleMask } = {}) {
  if ((stageMask(stage, 'fragment', 'sampleMask', sampleMask) ?? ALL_SAMPLES) !== ALL_SAMPLES) {
    throw new SyntaxFailure(module.code, 0, 'sampleMask is not implemented in the Metal generator yet');
  }
  const program = legacyProgram(module, stage);
  const slots = slot ? new Map(program.bindings.map(item => [item, slot(item.group, item.binding)])) :
    denseSlots(program.bindings);
  return {
    msl: emitMetal(program, slots),
    entryPoint: 'doe_main',
    bindings: program.bindings.map(item =>
      ({ group: item.group, binding: item.binding, table: tableOf(item), slot: slots.get(item) })),
    usesBufferSizes: program.bindings.some(item => tableOf(item) === 'buffer'),
  };
}

export { BUFFER_SIZES_SLOT, denseSlots, emitMetal, generateMSL };
