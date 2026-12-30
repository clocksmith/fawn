// The API view of a program: bindings, stage interface, memory sizes and immediate data.
import { F32, I32, U32 } from './wgsl-type-system.js';

const WORKGROUP_ALIGNMENT = 16; // Each workgroup variable counts as a multiple of this, as WebGPU requires.
const WORD = 4;
const STORAGE_ACCESS = Object.freeze({ write: 'write-only', read: 'read-only', read_write: 'read-write' });
const SAMPLE_TYPES = new Map([[I32, 'sint'], [U32, 'uint']]);

const align = (value, alignment) => Math.ceil(value / alignment) * alignment;

/** The smallest buffer that holds a value; a runtime-sized array counts as one element. */
function minimumSize(type) {
  if (!type.runtime) return type.size;
  if (type.kind === 'array') return type.stride;
  const last = type.members[type.members.length - 1];
  return align(last.offset + last.type.stride, type.align);
}

function sampleType({ type }, sampled) {
  if (type.depthTexture) return 'depth';
  if (type.sampled !== F32) return SAMPLE_TYPES.get(type.sampled);
  return sampled ? 'float' : 'unfilterable-float';
}

function bindingOf(root, sampled) {
  const { type, space, access, group, binding, name } = root;
  const common = { group, binding, name };
  if (space === 'uniform') return { ...common, kind: 'buffer', type: 'uniform', minBindingSize: minimumSize(type) };
  if (space === 'storage') {
    return {
      ...common,
      kind: 'buffer',
      type: access === 'read' ? 'read-only-storage' : 'storage',
      minBindingSize: minimumSize(type),
    };
  }
  if (type.kind === 'sampler')
    return { ...common, kind: 'sampler', type: type.comparison ? 'comparison' : 'filtering' };
  if (type.shape === 'external') return { ...common, kind: 'external-texture' };
  if (type.shape === 'storage') {
    return {
      ...common,
      kind: 'storage-texture',
      access: STORAGE_ACCESS[type.access],
      format: type.format,
      viewDimension: type.dimension,
    };
  }
  return { ...common, kind: 'texture', sampleType: sampleType(root, sampled.has(root)), viewDimension: type.dimension,
    multisampled: type.multisampled };
}

function interfaceOf({ builtin, location, type, interpolation, sampling, blendSrc = null }) {
  return builtin ? { builtin, type: type.name } : { location, type: type.name, interpolation, sampling, blendSrc };
}

/** One bit for each 4-byte word that holds data, leaving out padding. */
function wordMask(type, offset = 0) {
  if (type.kind === 'struct')
    return type.members.reduce((mask, member) => mask | wordMask(member.type, offset + member.offset), 0);
  if (type.kind === 'matrix') {
    let mask = 0;
    for (let i = 0; i < type.columns; i++) mask |= wordMask(type.column, offset + i * type.stride);
    return mask;
  }
  let mask = 0;
  for (let word = Math.floor(offset / WORD); word * WORD < offset + type.size; word++) mask |= 1 << word;
  return mask;
}

/** Bytes of `var<workgroup>` among the variables. HLSL needs no more than this for them. */
function workgroupMemorySize(variables) {
  return variables.filter(({ space }) => space === 'workgroup')
    .reduce((sum, { type }) => sum + align(type.size, WORKGROUP_ALIGNMENT), 0);
}

function reflectProgram(program) {
  const { variables, bindings } = program;
  const pairs = [...program.samplingPairs.values()];
  const sampled = new Set(pairs.map(([texture]) => texture));
  const immediate = variables.find(({ space }) => space === 'immediate');
  return {
    name: program.name,
    stage: program.stage,
    workgroupSize: program.workgroupSize ?? null,
    workgroupMemorySize: workgroupMemorySize(variables),
    bindings: bindings.map(root => bindingOf(root, sampled)),
    samplingPairs: pairs.map(pair => pair.map(root => bindings.indexOf(root))),
    inputs: program.inputs.map(interfaceOf),
    outputs: program.outputs.map(interfaceOf),
    immediateSize: immediate ? immediate.type.size : 0,
    immediateMask: immediate ? wordMask(immediate.type) >>> 0 : 0,
  };
}

function resultOf({ result }, fields) {
  return result?.kind === 'struct' ? { structure: result.name, fields } : fields[0] ?? null;
}

/** Metadata of the single-call compile functions, which list buffers only. */
function entryMetadata(program) {
  const { stage, workgroupSize, bindings, inputs, outputs, declaration } = program;
  const io = ({ builtin, location, type }) => (builtin ? { builtin, type: type.name } : { location, type: type.name });
  return {
    entryPoint: 'doe_main',
    ...(stage === 'compute' ? { workgroupSize } : { stage, inputs: inputs.map(io), outputs: outputs.map(io),
      output: resultOf(declaration, outputs.map(io)) }),
    bindings: bindings.map(({ group, binding, access, type, space }, index) => ({
      group, binding, index, ...(space === 'uniform' && { bufferType: 'uniform' }),
      ...(!type.runtime && { minBindingSize: type.size }), access, type: (type.element ?? type).name,
    })),
  };
}

export { entryMetadata, reflectProgram, workgroupMemorySize };
