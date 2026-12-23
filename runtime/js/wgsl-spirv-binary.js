// SPIR-V encoding: instruction numbers, module sections, and ids for types and constants. Numbers come from
// the Khronos SPIR-V unified grammar.
import { f16Bits, f32Bits, isZeroValue } from './wgsl-const.js';
import { BOOL, F16, F32, I32, U32 } from './wgsl-type-system.js';

const MAGIC = 0x07230203, VERSION = 0x00010300; // SPIR-V 1.3, for Vulkan 1.1.
const WORD_COUNT_SHIFT = 16;

const OP = Object.freeze({
  Extension: 10, ExtInstImport: 11, ExtInst: 12, MemoryModel: 14, EntryPoint: 15, ExecutionMode: 16, Capability: 17,
  TypeVoid: 19, TypeBool: 20, TypeInt: 21, TypeFloat: 22, TypeVector: 23, TypeMatrix: 24, TypeImage: 25,
  TypeSampler: 26,
  TypeSampledImage: 27, TypeArray: 28, TypeRuntimeArray: 29, TypeStruct: 30, TypePointer: 32, TypeFunction: 33,
  ConstantTrue: 41, ConstantFalse: 42, Constant: 43, ConstantComposite: 44, ConstantNull: 46,
  Function: 54, FunctionParameter: 55, FunctionEnd: 56, FunctionCall: 57, Variable: 59, Load: 61, Store: 62,
  AccessChain: 65, ArrayLength: 68, Decorate: 71, MemberDecorate: 72, VectorExtractDynamic: 77, VectorShuffle: 79,
  CompositeConstruct: 80, CompositeExtract: 81, Transpose: 84, SampledImage: 86, ImageSampleImplicitLod: 87,
  ImageSampleExplicitLod: 88, ImageSampleDrefImplicitLod: 89, ImageSampleDrefExplicitLod: 90, ImageFetch: 95,
  ImageGather: 96, ImageDrefGather: 97, ImageRead: 98, ImageWrite: 99, ImageQuerySizeLod: 103, ImageQuerySize: 104,
  ImageQueryLevels: 106, ImageQuerySamples: 107, ConvertFToU: 109, ConvertFToS: 110, ConvertSToF: 111, ConvertUToF: 112,
  FConvert: 115, QuantizeToF16: 116, Bitcast: 124, SNegate: 126, FNegate: 127, IAdd: 128, FAdd: 129, ISub: 130,
  FSub: 131,
  IMul: 132, FMul: 133, UDiv: 134, SDiv: 135, FDiv: 136, UMod: 137, SRem: 138, FRem: 140, VectorTimesScalar: 142,
  MatrixTimesScalar: 143, VectorTimesMatrix: 144, MatrixTimesVector: 145, MatrixTimesMatrix: 146, Dot: 148, Any: 154,
  All: 155, LogicalEqual: 164, LogicalNotEqual: 165, LogicalOr: 166, LogicalAnd: 167, LogicalNot: 168, Select: 169,
  IEqual: 170, INotEqual: 171, UGreaterThan: 172, SGreaterThan: 173, UGreaterThanEqual: 174, SGreaterThanEqual: 175,
  ULessThan: 176, SLessThan: 177, ULessThanEqual: 178, SLessThanEqual: 179, FOrdEqual: 180, FUnordNotEqual: 183,
  FOrdLessThan: 184, FOrdGreaterThan: 186, FOrdLessThanEqual: 188, FOrdGreaterThanEqual: 190, ShiftRightLogical: 194,
  ShiftRightArithmetic: 195, ShiftLeftLogical: 196, BitwiseOr: 197, BitwiseXor: 198, BitwiseAnd: 199, Not: 200,
  BitReverse: 204, BitCount: 205, DPdx: 207, DPdy: 208, Fwidth: 209, DPdxFine: 210, DPdyFine: 211, FwidthFine: 212,
  DPdxCoarse: 213, DPdyCoarse: 214, FwidthCoarse: 215, ControlBarrier: 224, AtomicLoad: 227, AtomicStore: 228,
  AtomicExchange: 229, AtomicCompareExchange: 230, AtomicIAdd: 234, AtomicISub: 235, AtomicSMin: 236, AtomicUMin: 237,
  AtomicSMax: 238, AtomicUMax: 239, AtomicAnd: 240, AtomicOr: 241, AtomicXor: 242, LoopMerge: 246, SelectionMerge: 247,
  Label: 248, Branch: 249, BranchConditional: 250, Switch: 251, Kill: 252, Return: 253, ReturnValue: 254,
  Unreachable: 255,
  GroupNonUniformElect: 333, GroupNonUniformAll: 334, GroupNonUniformAny: 335, GroupNonUniformBroadcast: 337,
  GroupNonUniformBroadcastFirst: 338, GroupNonUniformBallot: 339, GroupNonUniformShuffle: 345,
  GroupNonUniformShuffleXor: 346, GroupNonUniformShuffleUp: 347, GroupNonUniformShuffleDown: 348,
  GroupNonUniformIAdd: 349, GroupNonUniformFAdd: 350, GroupNonUniformIMul: 351, GroupNonUniformFMul: 352,
  GroupNonUniformSMin: 353, GroupNonUniformUMin: 354, GroupNonUniformFMin: 355, GroupNonUniformSMax: 356,
  GroupNonUniformUMax: 357, GroupNonUniformFMax: 358, GroupNonUniformBitwiseAnd: 359, GroupNonUniformBitwiseOr: 360,
  GroupNonUniformBitwiseXor: 361, GroupNonUniformQuadBroadcast: 365, GroupNonUniformQuadSwap: 366,
});

const CAPABILITY = Object.freeze({
  Shader: 1, Geometry: 2, Float16: 9, ClipDistance: 32, SampleRateShading: 35, Sampled1D: 43, Image1D: 44,
  SampledCubeArray: 45,
  StorageImageExtendedFormats: 49, ImageQuery: 50, DerivativeControl: 51, StorageImageWriteWithoutFormat: 56,
  GroupNonUniform: 61, GroupNonUniformVote: 62, GroupNonUniformArithmetic: 63, GroupNonUniformBallot: 64,
  GroupNonUniformShuffle: 65, GroupNonUniformShuffleRelative: 66, GroupNonUniformQuad: 68,
  StorageBuffer16BitAccess: 4433, UniformAndStorageBuffer16BitAccess: 4434, StoragePushConstant16: 4435,
});
const STORAGE = Object.freeze({ handle: 0, input: 1, uniform: 2, output: 3, workgroup: 4, private: 6, constant: 6,
  function: 7, immediate: 9, storage: 12 });
const DECORATION = Object.freeze({
  Block: 2, ColMajor: 5, ArrayStride: 6, MatrixStride: 7, BuiltIn: 11, NoPerspective: 13, Flat: 14,
  Centroid: 16, Sample: 17,
  Invariant: 18, Coherent: 23, NonWritable: 24, NonReadable: 25, Location: 30, Index: 32, Binding: 33,
  DescriptorSet: 34, Offset: 35,
});

const textEncoder = new TextEncoder();
/** A string literal: UTF-8, zero terminated and padded to whole words. */
function literalString(text) {
  const bytes = textEncoder.encode(text);
  const words = new Array((bytes.length >> 2) + 1).fill(0);
  bytes.forEach((byte, i) => { words[i >> 2] |= byte << ((i & 3) * 8); });
  return words.map(word => word >>> 0);
}

function append(target, source) { for (let i = 0; i < source.length; i++) target.push(source[i]); }

class SpirvModule {
  constructor() {
    this.nextId = 1;
    this.capabilities = new Set();
    this.decorations = [];
    this.declarations = []; // Types, constants and module-scope variables, in dependency order.
    this.functions = [];
    this.code = null; // Instructions of the function being written.
    this.plainTypes = new Map();
    this.explicitTypes = new Map();
    this.pointers = new Map();
    this.scalars = new Map();
    this.composites = new Map();
    this.imported = 0;
  }
  id() { return this.nextId++; }
  capability(name) { this.capabilities.add(CAPABILITY[name]); }
  write(section, op, operands) {
    section.push(((operands.length + 1) << WORD_COUNT_SHIFT) | OP[op]);
    append(section, operands);
  }
  /** An instruction in the current function without a result. */
  emit(op, ...operands) { this.write(this.code, op, operands); }
  /** An instruction in the current function with a result; returns its id. */
  op(op, type, ...operands) {
    const id = this.id();
    this.write(this.code, op, [type, id, ...operands]);
    return id;
  }
  declare(op, ...operands) {
    const id = this.id();
    this.write(this.declarations, op, [id, ...operands]);
    return id;
  }
  declareTyped(op, type, ...operands) {
    const id = this.id();
    this.write(this.declarations, op, [type, id, ...operands]);
    return id;
  }
  decorate(id, name, ...values) { this.write(this.decorations, 'Decorate', [id, DECORATION[name], ...values]); }
  decorateMember(id, member, name, ...values) {
    this.write(this.decorations, 'MemberDecorate', [id, member, DECORATION[name], ...values]);
  }

  // === Types ===
  /**
   * The id of a value type. Memory of buffers uses `explicit` types, which carry offsets and strides; the
   * same type in a variable or a value must not have them.
   */
  type(type, explicit = false) {
    const different = explicit && (type.kind === 'array' || type.kind === 'struct');
    const known = different ? this.explicitTypes : this.plainTypes;
    let id = known.get(type);
    if (id === undefined) {
      id = this.declareType(type, different);
      known.set(type, id);
    }
    return id;
  }
  declareType(type, explicit) {
    switch (type.kind) {
      case 'scalar':
        if (type === BOOL) return this.declare('TypeBool');
        if (type === F16) this.capability('Float16');
        if (type.float) return this.declare('TypeFloat', type.size * 8);
        return this.declare('TypeInt', 32, type === I32 ? 1 : 0);
      case 'vector': return this.declare('TypeVector', this.type(type.element), type.width);
      case 'matrix': return this.declare('TypeMatrix', this.type(type.column), type.columns);
      case 'atomic': return this.type(type.element);
      case 'array': {
        const element = this.type(type.element, explicit);
        const id = type.count === null ? this.declare('TypeRuntimeArray', element) :
          this.declare('TypeArray', element, this.constant(U32, type.count));
        if (explicit) this.decorate(id, 'ArrayStride', type.stride);
        return id;
      }
      default: {
        const id = this.declare('TypeStruct', ...type.members.map(member => this.type(member.type, explicit)));
        if (explicit) type.members.forEach((member, i) => this.layoutMember(id, i, member.type, member.offset));
        return id;
      }
    }
  }
  layoutMember(id, index, type, offset) {
    this.decorateMember(id, index, 'Offset', offset);
    let inner = type;
    while (inner.kind === 'array') inner = inner.element;
    if (inner.kind !== 'matrix') return;
    this.decorateMember(id, index, 'ColMajor');
    this.decorateMember(id, index, 'MatrixStride', inner.stride);
  }
  void() {
    this.voidType ??= this.declare('TypeVoid');
    return this.voidType;
  }
  pointer(storage, typeId) {
    const key = typeId * 16 + storage;
    let id = this.pointers.get(key);
    if (id === undefined) {
      id = this.declare('TypePointer', storage, typeId);
      this.pointers.set(key, id);
    }
    return id;
  }
  functionType(result, params) {
    const key = [result, ...params].join();
    this.functionTypes ??= new Map();
    let id = this.functionTypes.get(key);
    if (id === undefined) {
      id = this.declare('TypeFunction', result, ...params);
      this.functionTypes.set(key, id);
    }
    return id;
  }

  // === Constants ===
  constant(type, value) {
    if (type.kind !== 'scalar') return this.compositeConstant(type, value);
    let known = this.scalars.get(type);
    if (!known) this.scalars.set(type, known = new Map());
    const bits = type === BOOL ? Number(value) : type === F32 ? f32Bits(value) : type === F16 ? f16Bits(value) : value >>> 0;
    let id = known.get(bits);
    if (id === undefined) {
      const typeId = this.type(type);
      id = type === BOOL ? this.declareTyped(value ? 'ConstantTrue' : 'ConstantFalse', typeId) :
        this.declareTyped('Constant', typeId, bits);
      known.set(bits, id);
    }
    return id;
  }
  compositeConstant(type, value) {
    if (isZeroValue(value)) return this.zero(type);
    const known = this.composites;
    const element = type.kind === 'matrix' ? type.column : type.element;
    const parts = value.map((item, i) => this.constant(element ?? type.members[i].type, item));
    const typeId = this.type(type);
    const key = `${typeId}:${parts.join()}`;
    let id = known.get(key);
    if (id === undefined) {
      id = this.declareTyped('ConstantComposite', typeId, ...parts);
      known.set(key, id);
    }
    return id;
  }
  zero(type) {
    if (type.kind === 'scalar') return this.constant(type, 0);
    const typeId = this.type(type);
    let id = this.composites.get(typeId);
    if (id === undefined) {
      id = this.declareTyped('ConstantNull', typeId);
      this.composites.set(typeId, id);
    }
    return id;
  }

  /** Join the sections. `entry` is { model, id, name, variables, modes: [[mode, ...values]] }. */
  assemble({ model, id, name, variables, modes }) {
    const head = [];
    for (const capability of [...this.capabilities].sort((a, b) => a - b)) this.write(head, 'Capability', [capability]);
    if (this.imported) this.write(head, 'ExtInstImport', [this.imported, ...literalString('GLSL.std.450')]);
    this.write(head, 'MemoryModel', [0, 1]); // Logical addressing, GLSL450 memory model.
    this.write(head, 'EntryPoint', [model, id, ...literalString(name), ...variables]);
    for (const mode of modes) this.write(head, 'ExecutionMode', [id, ...mode]);
    const sections = [[MAGIC, VERSION, 0, this.nextId, 0], head, this.decorations, this.declarations, this.functions];
    const words = new Uint32Array(sections.reduce((sum, section) => sum + section.length, 0));
    let at = 0;
    for (const section of sections) {
      words.set(section, at);
      at += section.length;
    }
    return words;
  }
}

export { STORAGE, SpirvModule, append };
