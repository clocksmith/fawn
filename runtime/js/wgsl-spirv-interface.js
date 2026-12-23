// SPIR-V module-scope variables: stage inputs and outputs, buffers, textures and workgroup memory.
import { STORAGE, SpirvModule } from './wgsl-spirv-binary.js';
import { BOOL, F16, F32, TEXEL_FORMATS, U32, arrayOf, elementOf, vectorOf, withElement } from './wgsl-type-system.js';

const BUILTIN = Object.freeze({
  position: 0,
  point_size: 1,
  clip_distances: 3,
  primitive_index: 7,
  front_facing: 17,
  sample_index: 18,
  sample_mask: 20,
  frag_depth: 22,
  num_workgroups: 24,
  workgroup_id: 26,
  local_invocation_id: 27,
  global_invocation_id: 28,
  local_invocation_index: 29,
  subgroup_size: 36,
  num_subgroups: 38,
  subgroup_id: 40,
  subgroup_invocation_id: 41,
  vertex_index: 42,
  instance_index: 43,
});
const FRAG_COORD = 15;
const DIMENSION = Object.freeze({ '1d': 0, '2d': 1, '2d-array': 1, '3d': 2, cube: 3, 'cube-array': 3 });
const FORMAT = Object.freeze({
  rgba32float: 1,
  rgba16float: 2,
  r32float: 3,
  rgba8unorm: 4,
  rgba8snorm: 5,
  rg32float: 6,
  rg16float: 7,
  rg11b10ufloat: 8,
  r16float: 9,
  rgba16unorm: 10,
  rgb10a2unorm: 11,
  rg16unorm: 12,
  rg8unorm: 13,
  r16unorm: 14,
  r8unorm: 15,
  rgba16snorm: 16,
  rg16snorm: 17,
  rg8snorm: 18,
  r16snorm: 19,
  r8snorm: 20,
  rgba32sint: 21,
  rgba16sint: 22,
  rgba8sint: 23,
  r32sint: 24,
  rg32sint: 25,
  rg16sint: 26,
  rg8sint: 27,
  r16sint: 28,
  r8sint: 29,
  rgba32uint: 30,
  rgba16uint: 31,
  rgba8uint: 32,
  r32uint: 33,
  rgb10a2uint: 34,
  rg32uint: 35,
  rg16uint: 36,
  rg8uint: 37,
  r16uint: 38,
  r8uint: 39,
  bgra8unorm: 0,
});
// Formats every Vulkan implementation with storage images supports without an extra capability.
const BASIC_FORMATS = new Set([
  'rgba32float',
  'rgba16float',
  'r32float',
  'rgba8unorm',
  'rgba8snorm',
  'rgba32sint',
  'rgba16sint',
  'rgba8sint',
  'r32sint',
  'rgba32uint',
  'rgba16uint',
  'rgba8uint',
  'r32uint',
  'bgra8unorm',
]);
const WORDS_STRIDE = 16;
const VEC4U = vectorOf(U32, 4);
const HALF_ACCESS = Object.freeze({ storage: 'StorageBuffer16BitAccess', uniform: 'UniformAndStorageBuffer16BitAccess',
  immediate: 'StoragePushConstant16' });

function containsHalf(type) {
  if (type.kind === 'struct') return type.members.some(member => containsHalf(member.type));
  return type.kind === 'array' ? containsHalf(type.element) : elementOf(type) === F16;
}

class SpirvInterface extends SpirvModule {
  constructor(program) {
    super();
    this.program = program;
    this.stage = program.stage;
    this.roots = new Map(); // Variable id -> { id, storage, explicit, wrapped }.
    this.entryVariables = [];
    this.capability('Shader');
  }

  // === Resources and module-scope memory ===
  declareVariables() {
    for (const root of [...this.program.variables, ...this.program.constants]) this.declareRoot(root);
  }
  declareRoot(root) {
    const { space, type, init } = root;
    const storage = STORAGE[space];
    if (space === 'handle') { this.declareHandle(root); return; }
    if (space === 'storage' || space === 'uniform' || space === 'immediate') {
      this.declareBuffer(root, storage);
      return;
    }
    const pointer = this.pointer(storage, this.type(type));
    const operands = [storage];
    if (storage === STORAGE.private)
      operands.push(init === null || init === undefined ? this.zero(type) : this.constant(type, init));
    this.roots.set(root.id, {
      id: this.declareTyped('Variable', pointer, ...operands),
      storage,
      explicit: false,
      wrapped: false,
    });
  }

  // Buffer memory is a Block structure. Only a structure that ends in a runtime-sized array is its own block.
  declareBuffer(root, storage) {
    const { space, type, layout, group, binding } = root;
    if (containsHalf(type) && layout !== 'words') this.capability(HALF_ACCESS[space]);
    const store = layout === 'words' ? arrayOf(VEC4U, Math.ceil(type.size / WORDS_STRIDE)) : type;
    const wrapped = !(type.kind === 'struct' && type.runtime);
    let block;
    if (wrapped) {
      block = this.declare('TypeStruct', this.type(store, true));
      this.layoutMember(block, 0, store, 0);
    } else block = this.type(type, true);
    if (wrapped || !this.blocks?.has(block)) this.decorate(block, 'Block');
    (this.blocks ??= new Set()).add(block);
    const id = this.declareTyped('Variable', this.pointer(storage, block), storage);
    if (space !== 'immediate') this.place(id, group, binding);
    if (space === 'storage') {
      if (root.access === 'read') this.decorate(id, 'NonWritable');
      else if (this.program.barriers.has('storage')) this.decorate(id, 'Coherent');
    }
    this.roots.set(root.id, { id, storage, explicit: true, wrapped });
  }
  place(id, group, binding) {
    this.decorate(id, 'DescriptorSet', group);
    this.decorate(id, 'Binding', binding);
  }

  declareHandle(root) {
    const { type, group, binding } = root;
    const typeId = type.kind === 'sampler' ? this.samplerType() : this.imageType(type);
    const id = this.declareTyped('Variable', this.pointer(STORAGE.handle, typeId), STORAGE.handle);
    this.place(id, group, binding);
    if (type.shape === 'storage') {
      if (type.access === 'read') this.decorate(id, 'NonWritable');
      if (type.access === 'write') this.decorate(id, 'NonReadable');
      else if (type.access === 'read_write' && this.program.barriers.has('texture')) this.decorate(id, 'Coherent');
    }
    this.roots.set(root.id, { id, storage: STORAGE.handle, typeId });
  }
  samplerType() {
    this.sampler ??= this.declare('TypeSampler');
    return this.sampler;
  }
  imageType(type) {
    const known = this.plainTypes.get(type);
    if (known !== undefined) return known;
    const storage = type.shape === 'storage';
    if (type.dimension === '1d') this.capability(storage ? 'Image1D' : 'Sampled1D');
    if (type.dimension === 'cube-array') this.capability('SampledCubeArray');
    if (storage && !BASIC_FORMATS.has(type.format)) this.capability('StorageImageExtendedFormats');
    if (storage && FORMAT[type.format] === 0) this.capability('StorageImageWriteWithoutFormat');
    const channel = storage ? TEXEL_FORMATS.get(type.format).channel : type.sampled ?? F32;
    const id = this.declare('TypeImage', this.type(channel), DIMENSION[type.dimension], type.depthTexture ? 1 : 0,
      type.arrayed ? 1 : 0, type.multisampled ? 1 : 0, storage ? 2 : 1, storage ? FORMAT[type.format] : 0);
    this.plainTypes.set(type, id);
    return id;
  }
  sampledImageType(imageType) {
    this.sampledImages ??= new Map();
    if (!this.sampledImages.has(imageType))
      this.sampledImages.set(imageType, this.declare('TypeSampledImage', imageType));
    return this.sampledImages.get(imageType);
  }

  // === Stage interface ===
  /** The type a value has in the interface. Half floats travel as f32, which needs no extra feature. */
  interfaceType(item) {
    if (item.builtin === 'sample_mask') return arrayOf(U32, 1);
    return elementOf(item.type) === F16 ? withElement(item.type, F32) : item.type;
  }
  declareInterface() {
    this.inputVariables = this.program.interface.map(item => this.interfaceVariable(item, 'input'));
    this.outputVariables = this.program.outputs.map(item => this.interfaceVariable(item, 'output'));
    if (this.stage === 'vertex')
      this.pointSize = this.interfaceVariable({ builtin: 'point_size', type: F32 }, 'output');
  }
  interfaceVariable(item, direction) {
    const storage = STORAGE[direction];
    const type = this.interfaceType(item);
    const typeId = this.type(type);
    const id = this.declareTyped('Variable', this.pointer(storage, typeId), storage);
    this.entryVariables.push(id);
    const { builtin } = item;
    if (builtin) {
      this.decorate(id, 'BuiltIn', builtin === 'position' && direction === 'input' ? FRAG_COORD : BUILTIN[builtin]);
      this.requireBuiltin(builtin);
      if (item.invariant) this.decorate(id, 'Invariant');
    } else {
      this.decorate(id, 'Location', item.location);
      if (item.blendSrc !== null && item.blendSrc !== undefined) this.decorate(id, 'Index', item.blendSrc);
    }
    if (this.stage === 'fragment' && direction === 'input') this.interpolate(id, item);
    return { id, type, typeId };
  }
  interpolate(id, { builtin, type, interpolation, sampling }) {
    if (interpolation === 'flat' || (builtin && type !== BOOL && elementOf(type).integer)) this.decorate(id, 'Flat');
    if (interpolation === 'linear') this.decorate(id, 'NoPerspective');
    if (sampling === 'centroid') this.decorate(id, 'Centroid');
    if (sampling === 'sample') {
      this.decorate(id, 'Sample');
      this.capability('SampleRateShading');
    }
  }
  requireBuiltin(builtin) {
    if (builtin === 'clip_distances') this.capability('ClipDistance');
    if (builtin === 'sample_index') this.capability('SampleRateShading');
    if (builtin === 'primitive_index') this.capability('Geometry');
    if (builtin.includes('subgroup')) this.capability('GroupNonUniform');
  }
}

export { SpirvInterface };
