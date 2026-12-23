// Produces Shader Model 6 HLSL. The native DXC toolchain owns final DXIL generation.
import { vectorTypes } from './wgsl-types.js';
import { legacyProgram, stageMask } from './wgsl-module.js';
import { entryMetadata, resolveWGSL } from './wgsl-resolve.js';
import { emitProgram, stageOutput, textStructures, textTypes } from './wgsl-text.js';
import { SyntaxFailure } from './wgsl-parse.js';

const HLSL_INPUTS = Object.freeze({
  position: 'SV_Position',
  front_facing: 'SV_IsFrontFace',
  vertex_index: 'SV_VertexID',
  instance_index: 'SV_InstanceID',
  global_invocation_id: 'SV_DispatchThreadID',
  local_invocation_id: 'SV_GroupThreadID',
  local_invocation_index: 'SV_GroupIndex',
  workgroup_id: 'SV_GroupID',
});

/**
 * Shader Model 6 HLSL for one stage of a parsed module. Resources use the register equal to their WGSL
 * binding and the space equal to their group. `interstageMask` has a bit for each user output location of a
 * vertex stage that the fragment stage reads; see WGSL.md.
 */
export function generateHLSL(module, stage, { interstageMask } = {}) {
  if (stageMask(stage, 'vertex', 'interstageMask', interstageMask) !== undefined) {
    throw new SyntaxFailure(module.code, 0, 'interstageMask is not implemented in the HLSL generator yet');
  }
  const { hlsl, targetProfile } = emitHLSL(legacyProgram(module, stage));
  return { hlsl, targetProfile, entryPoint: 'doe_main' };
}

export function compileWGSLToHLSL(source, entryPoint = 'main', stage = 'compute', constants) {
  return emitHLSL(resolveWGSL(source, entryPoint, stage, constants));
}

function emitHLSL(ir) {
  const { stage } = ir;
  const metadata = entryMetadata(ir);
  const slots = new Map(ir.bindings.map((binding, index) => [binding, index]));
  const declarations = [];
  for (const { group, binding, index, access, type, bufferType } of metadata.bindings) {
    const element = textTypes[type];
    if (bufferType === 'uniform') {
      const count = ir.bindings[index].elementCount;
      const zero = Array(vectorTypes.get(type).width).fill('0').join(', ');
      declarations.push(`cbuffer doe_cb_${index} : register(b${binding}, space${group}) { ${element} b${index}[${count}]; };`,
        `${element} doe_load_${index}(uint i) {`, `  if (i < ${count}u) return b${index}[i];`,
        `  return ${element}(${zero});`, '}');
      continue;
    }
    const writable = access === 'read_write';
    const resource = writable ? 'RWStructuredBuffer' : 'StructuredBuffer';
    const register = writable ? 'u' : 't';
    declarations.push(
      `${resource}<${element}> b${index} : register(${register}${binding}, space${group});`,
      `uint doe_length_${index}() {`,
      '  uint count, stride;',
      `  b${index}.GetDimensions(count, stride);`,
      ir.bindings[index].elementCount === undefined ? '  return count;' :
        `  return min(count, ${ir.bindings[index].elementCount}u);`,
      '}',
      `${element} doe_load_${index}(uint i) {`,
      `  if (i < doe_length_${index}()) return b${index}[i];`,
      `  return ${element}(0);`,
      '}',
    );
    if (writable) {
      declarations.push(
        `void doe_store_${index}(uint i, ${element} value) {`,
        `  if (i < doe_length_${index}()) b${index}[i] = value;`,
        '}',
      );
    }
  }
  const { statements, helpers } = emitProgram(ir, {
    workgroupBarrier: 'GroupMemoryBarrierWithGroupSync()',
    returnValue: value => `return doe_pack_output(${value});`,
    length: (binding) => `doe_length_${slots.get(binding)}()`,
    load: (binding, index) => `doe_load_${slots.get(binding)}(${index})`,
    store: (binding, index, value) => `doe_store_${slots.get(binding)}(${index}, ${value});`,
    bitcast: (type, value) => `as${textTypes[type]}(${value})`,
    asInt: (value) => `asint(${value})`,
    // The source is always i32 here. An integer conversion preserves its low
    // 32 bits and avoids the HLSL literal overloads of asuint.
    asUint: (value) => `uint(${value})`,
  });
  const inputs = ir.inputs.map(({ builtin, location, type }) => {
    const name = builtin ?? `location_${location}`;
    const semantic = HLSL_INPUTS[builtin] ?? `TEXCOORD${location}`;
    return `${textTypes[type]} doe_${name} : ${semantic}`;
  });
  const output = stageOutput(ir, ({ builtin, location }) => {
    if (builtin === 'position') return ': SV_Position';
    return stage === 'vertex' ? `: TEXCOORD${location}` : `: SV_Target${location}`;
  });
  const hlsl = [
    ...declarations,
    ...textStructures(ir),
    ...[...ir.variables.values()].map(v => `${v.space === 'workgroup' ? 'groupshared' : 'static'} ${textTypes[v.type] ?? v.type} ${v.id};`),
    ...output,
    ...helpers,
    ...(stage === 'compute' ? [`[numthreads(${ir.workgroupSize.join(', ')})]`] : []),
    `${ir.output ? 'DoeOutput' : 'void'} doe_main(${inputs.join(', ')}) {`,
    ...statements,
    '}',
    '',
  ].join('\n');
  return { hlsl, targetProfile: { compute: 'cs_6_0', vertex: 'vs_6_0', fragment: 'ps_6_0' }[stage], ...metadata };
}
