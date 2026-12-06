// Produces Shader Model 6 HLSL. The native DXC toolchain owns final DXIL generation.
import { entryMetadata, resolveWGSL } from './wgsl-resolve.js';
import { emitStatements, textTypes } from './wgsl-text.js';

const HLSL_INPUTS = Object.freeze({
  global_invocation_id: 'SV_DispatchThreadID',
  local_invocation_id: 'SV_GroupThreadID',
  local_invocation_index: 'SV_GroupIndex',
  workgroup_id: 'SV_GroupID',
});

export function compileWGSLToHLSL(source, entryPoint = 'main') {
  const ir = resolveWGSL(source, entryPoint);
  const metadata = entryMetadata(ir);
  const slots = new Map(ir.bindings.map((binding, index) => [binding, index]));
  const declarations = [];
  for (const { group, binding, index, access, type } of metadata.bindings) {
    const element = textTypes[type];
    const writable = access === 'read_write';
    const resource = writable ? 'RWStructuredBuffer' : 'StructuredBuffer';
    const register = writable ? 'u' : 't';
    declarations.push(
      `${resource}<${element}> b${index} : register(${register}${binding}, space${group});`,
      `uint doe_length_${index}() {`,
      '  uint count, stride;',
      `  b${index}.GetDimensions(count, stride);`,
      '  return count;',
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
  const { statements, helpers } = emitStatements(ir.body, {
    length: (binding) => `doe_length_${slots.get(binding)}()`,
    load: (binding, index) => `doe_load_${slots.get(binding)}(${index})`,
    store: (binding, index, value) => `doe_store_${slots.get(binding)}(${index}, ${value});`,
    asInt: (value) => `asint(${value})`,
    // The source is always i32 here. An integer conversion preserves its low
    // 32 bits and avoids the HLSL literal overloads of asuint.
    asUint: (value) => `uint(${value})`,
  });
  const inputs = ir.inputs.map(({ builtin, type }) =>
    `${textTypes[type]} doe_${builtin} : ${HLSL_INPUTS[builtin]}`);
  const hlsl = [
    ...declarations,
    ...helpers,
    `[numthreads(${ir.workgroupSize.join(', ')})]`,
    `void doe_main(${inputs.join(', ')}) {`,
    ...statements,
    '}',
    '',
  ].join('\n');
  return { hlsl, targetProfile: 'cs_6_0', ...metadata };
}
