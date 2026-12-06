// Resolve graphics and compute entry interfaces before lowering to native shader stages.
import { vectorTypes } from './wgsl-types.js';

const INPUTS = Object.freeze({
  compute: { global_invocation_id: 'vec3u', workgroup_id: 'vec3u', local_invocation_index: 'u32', local_invocation_id: 'vec3u' },
  vertex: { vertex_index: 'u32', instance_index: 'u32' },
  fragment: { position: 'vec4f', front_facing: 'bool' },
});

export function ioKey(io) {
  return io.builtin ?? `location_${io.location}`;
}

export function resolveInterface(entry, structures, fail, unsupported) {
  const isFloatIO = type => type === 'f32' || vectorTypes.get(type)?.element === 'f32';
  const parameters = new Map();
  const inputs = [];
  const outputs = [];
  function add(list, item, input) {
    const { builtin, location, type } = item;
    if (location !== undefined) {
      if (entry.stage === 'compute' || !isFloatIO(type))
        unsupported(item, 'graphics locations currently require f32 elements');
    } else if (input) {
      if (!Object.hasOwn(INPUTS[entry.stage], builtin) || INPUTS[entry.stage][builtin] !== type)
        unsupported(item, 'unsupported entry input builtin or type');
    } else if (entry.stage !== 'vertex' || builtin !== 'position' || type !== 'vec4f') {
      unsupported(item, 'unsupported entry output builtin or type');
    }
    if (list.some(field => ioKey(field) === ioKey(item))) fail(item, 'duplicate shader interface attribute');
    list.push(item);
  }
  function flatten(io, list, input) {
    const structure = structures.get(io.type);
    if (structure?.fields) {
      if (io.location !== undefined || io.builtin) fail(io, 'structure interface attributes belong on members');
      for (const field of structure.fields) add(list, field, input);
      return structure;
    }
    add(list, io, input);
  }
  for (const input of entry.inputs) {
    const structure = flatten(input, inputs, true);
    const value = member => ({ kind: 'builtin', builtin: ioKey(member), type: member.type });
    parameters.set(input.name, structure ? { kind: 'structure', type: structure.id,
      values: structure.fields.map(value) } : value(input));
  }
  const resultStructure = entry.output && flatten(entry.output, outputs, false);
  if (entry.stage === 'vertex' && !outputs.some(item => item.builtin === 'position'))
    fail(entry, 'vertex entry must produce a position');
  return { parameters, inputs, outputs, resultType: resultStructure?.id ?? entry.output?.type,
    resultStructure: resultStructure?.name };
}

export function publicIO({ type, builtin, location }) {
  return builtin === undefined ? { location, type } : { builtin, type };
}
