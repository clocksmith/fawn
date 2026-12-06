// Independent typed WGSL compute frontend and Metal lowering. No native compiler dependency.
import { resolveWGSL, entryMetadata } from './wgsl-resolve.js';
import { emitStatements, textTypes } from './wgsl-text.js';
export { validateWGSL } from './wgsl-resolve.js';
export { WGSLError } from './wgsl-parse.js';

const METAL_INPUTS = Object.freeze({
  global_invocation_id: 'thread_position_in_grid',
  local_invocation_id: 'thread_position_in_threadgroup',
  local_invocation_index: 'thread_index_in_threadgroup',
  workgroup_id: 'threadgroup_position_in_grid',
});

function emitMetal(ir) {
  const slots = new Map(ir.bindings.map((binding, index) => [binding, index]));
  const length = (binding) => `(doe_sizes[${slots.get(binding)}] / 4u)`;
  const { statements, helpers } = emitStatements(ir.body, {
    length,
    load: (binding, index) => `doe_load(b${slots.get(binding)}, ${index}, ${length(binding)})`,
    store: (binding, index, value) =>
      `doe_store(b${slots.get(binding)}, ${index}, ${length(binding)}, ${value});`,
    asInt: (value) => `as_type<int>(${value})`,
    asUint: (value) => `as_type<uint>(${value})`,
  });
  const args = ir.bindings.map(
    (b, i) =>
      `device ${b.access === 'read' ? 'const ' : ''}${textTypes[b.type]} *b${i} [[buffer(${i})]]`,
  );
  if (args.length) args.push('constant uint *doe_sizes [[buffer(30)]]');
  for (const { builtin, type } of ir.inputs)
    args.push(`${textTypes[type]} doe_${builtin} [[${METAL_INPUTS[builtin]}]]`);
  return [
    '#include <metal_stdlib>',
    'using namespace metal;',
    'template<typename T> inline T doe_load(device const T *p, uint i, uint count) {',
    '  return i < count ? p[i] : T(0);',
    '}',
    'template<typename T> inline void doe_store(device T *p, uint i, uint count, T v) {',
    '  if (i < count) p[i] = v;',
    '}',
    ...helpers,
    `kernel void doe_main(${args.join(',\n    ')}) {`,
    ...statements,
    '}',
    '',
  ].join('\n');
}

export function compileWGSL(source, entryPoint = 'main') {
  const ir = resolveWGSL(source, entryPoint);
  return {
    msl: emitMetal(ir),
    ...entryMetadata(ir),
  };
}
