// Independent typed WGSL frontend and Metal lowering. No native compiler dependency.
import { resolveWGSL, entryMetadata } from './wgsl-resolve.js';
import { emitProgram, stageOutput, textStructures, textTypes } from './wgsl-text.js';
export { validateWGSL, validateWGSLEntryPoints } from './wgsl-resolve.js';
export { WGSLError } from './wgsl-parse.js';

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

function emitMetal(ir) {
  const slots = new Map(ir.bindings.map((binding, index) => [binding, index]));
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
  const { statements, helpers } = emitProgram(ir, {
    extraParams: ir.bindings.map(bufferParameter)
      .concat(ir.bindings.length ? ['constant uint *doe_sizes'] : [], memory.map(v => `${memoryType(v)} &${v.id}`)),
    extraArgs: ir.bindings.map((_, i) => 'b' + i).concat(ir.bindings.length ? ['doe_sizes'] : [], memory.map(v => v.id)),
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
  const args = ir.bindings.map(
    (b, i) =>
      `${bufferParameter(b, i)} [[buffer(${i})]]`,
  );
  if (args.length) args.push('constant uint *doe_sizes [[buffer(30)]]');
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

export function compileWGSL(source, entryPoint = 'main', stage = 'compute', constants) {
  const ir = resolveWGSL(source, entryPoint, stage, constants);
  return {
    msl: emitMetal(ir),
    ...entryMetadata(ir),
  };
}
