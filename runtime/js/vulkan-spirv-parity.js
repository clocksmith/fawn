// Prebuilt SPIR-V 1.3 fixtures for the Vulkan graphics parity workload. A minimal word
// assembler keeps the shaders independent of the WGSL compiler and of Doe C.
// Each shader states its WGSL equivalent, which the Doe C control compiles itself.
const STORAGE = { UniformConstant: 0, Input: 1, Uniform: 2, Output: 3, Function: 7, StorageBuffer: 12 };
const DECORATION = { Block: 2, BuiltIn: 11, Flat: 14, NonWritable: 24, Location: 30, Binding: 33, DescriptorSet: 34, Offset: 35 };
const BUILTIN = { Position: 0, FragCoord: 15, GlobalInvocationId: 28 };

function literal(text) {
  const bytes = new TextEncoder().encode(text + '\0');
  const words = new Uint32Array(Math.ceil(bytes.length / 4));
  new Uint8Array(words.buffer).set(bytes);
  return [...words];
}

class Assembler {
  constructor() {
    this.bound = 1;
    this.sections = { entry: [], mode: [], deco: [], types: [], code: [] };
    this.cache = new Map();
  }
  id() { return this.bound++; }
  emit(section, opcode, ...operands) {
    const words = operands.flat();
    this.sections[section].push(((words.length + 1) << 16) | opcode, ...words);
  }
  cached(key, opcode, ...operands) {
    if (!this.cache.has(key)) {
      const id = this.id();
      this.emit('types', opcode, id, ...operands);
      this.cache.set(key, id);
    }
    return this.cache.get(key);
  }
  get void() { return this.cached('void', 19); }
  get f32() { return this.cached('f32', 22, 32); }
  get u32() { return this.cached('u32', 21, 32, 0); }
  get i32() { return this.cached('i32', 21, 32, 1); }
  vec(type, count) { return this.cached(`vec${count}:${type}`, 23, type, count); }
  pointer(storage, type) { return this.cached(`ptr${storage}:${type}`, 32, storage, type); }
  constant(type, value, float = type === this.f32) {
    const bits = float ? new Uint32Array(Float32Array.of(value).buffer)[0] : value >>> 0;
    const key = `const:${type}:${bits}`;
    if (!this.cache.has(key)) {
      const id = this.id();
      this.emit('types', 43, type, id, bits);
      this.cache.set(key, id);
    }
    return this.cache.get(key);
  }
  block(member, storage, set, binding, nonWritable = false) {
    const struct = this.id();
    this.emit('types', 30, struct, member);
    this.emit('deco', 71, struct, DECORATION.Block);
    this.emit('deco', 72, struct, 0, DECORATION.Offset, 0);
    if (nonWritable) this.emit('deco', 72, struct, 0, DECORATION.NonWritable);
    return this.global(struct, storage, [DECORATION.DescriptorSet, set], [DECORATION.Binding, binding]);
  }
  global(type, storage, ...decorations) {
    const id = this.id();
    this.emit('types', 59, this.pointer(storage, type), id, storage);
    for (const decoration of decorations) this.emit('deco', 71, id, ...decoration);
    return id;
  }
  op(opcode, type, ...operands) {
    const id = this.id();
    this.emit('code', opcode, type, id, ...operands);
    return id;
  }
  statement(opcode, ...operands) { this.emit('code', opcode, ...operands); }
  load(type, pointer) { return this.op(61, type, pointer); }
  member(storage, type, variable) { return this.load(type, this.op(65, this.pointer(storage, type), variable, this.constant(this.i32, 0))); }
  // model: Vertex 0, Fragment 4, GLCompute 5.
  finish(model, interfaces, modes) {
    const main = this.id(), label = this.id();
    const fnType = this.cached('fn:void', 33, this.void);
    this.emit('entry', 15, model, main, literal('main'), interfaces);
    for (const mode of modes) this.emit('mode', 16, main, ...mode);
    const body = this.sections.code;
    const words = [0x07230203, 0x00010300, 0, this.bound, 0,
      (2 << 16) | 17, 1, // OpCapability Shader
      (3 << 16) | 14, 0, 1, // OpMemoryModel Logical GLSL450
      ...this.sections.entry, ...this.sections.mode, ...this.sections.deco, ...this.sections.types,
      (5 << 16) | 54, this.void, main, 0, fnType, (2 << 16) | 248, label, ...body,
      (1 << 16) | 253, (1 << 16) | 56];
    words[3] = this.bound;
    return Uint32Array.from(words);
  }
}

// @group(0) @binding(0) var<uniform> shift: vec4f;
// @vertex fn vs(@location(0) pos: vec3f, @location(1) color: vec4f, @location(2) offset: vec2f) -> VOut {
//   return VOut(vec4f(pos.xy + offset + shift.xy, pos.z, 1), color); }
export function sceneVertex() {
  const a = new Assembler();
  const v2 = a.vec(a.f32, 2), v3 = a.vec(a.f32, 3), v4 = a.vec(a.f32, 4);
  const pos = a.global(v3, STORAGE.Input, [DECORATION.Location, 0]);
  const color = a.global(v4, STORAGE.Input, [DECORATION.Location, 1]);
  const offset = a.global(v2, STORAGE.Input, [DECORATION.Location, 2]);
  const position = a.global(v4, STORAGE.Output, [DECORATION.BuiltIn, BUILTIN.Position]);
  const out = a.global(v4, STORAGE.Output, [DECORATION.Location, 0]);
  const shift = a.block(v4, STORAGE.Uniform, 0, 0);
  const one = a.constant(a.f32, 1);
  const p = a.load(v3, pos), c = a.load(v4, color), o = a.load(v2, offset);
  const s = a.member(STORAGE.Uniform, v4, shift);
  const xy = a.op(129, v2, a.op(129, v2, a.op(79, v2, p, p, 0, 1), o), a.op(79, v2, s, s, 0, 1));
  const result = a.op(80, v4, a.op(81, a.f32, xy, 0), a.op(81, a.f32, xy, 1), a.op(81, a.f32, p, 2), one);
  a.statement(62, position, result);
  a.statement(62, out, c);
  return a.finish(0, [pos, color, offset, position, out], []);
}

// @group(0) @binding(1) var<storage, read> bias: vec4f;
// @group(0) @binding(2) var tex: texture_2d<f32>; @group(0) @binding(3) var smp: sampler;
// @fragment fn fs(@builtin(position) fc: vec4f, @location(0) @interpolate(flat) c: vec4f) -> @location(0) vec4f {
//   return c + bias + textureSampleLevel(tex, smp, fc.xy * 0.125, 0); }
export function sceneFragment() {
  const a = new Assembler();
  const v2 = a.vec(a.f32, 2), v4 = a.vec(a.f32, 4);
  const color = a.global(v4, STORAGE.Input, [DECORATION.Location, 0], [DECORATION.Flat]);
  const coord = a.global(v4, STORAGE.Input, [DECORATION.BuiltIn, BUILTIN.FragCoord]);
  const out = a.global(v4, STORAGE.Output, [DECORATION.Location, 0]);
  const bias = a.block(v4, STORAGE.StorageBuffer, 0, 1, true);
  const image = a.cached('image2d', 25, a.f32, 1, 0, 0, 0, 1, 0);
  const sampler = a.cached('sampler', 26);
  const sampled = a.cached('sampled2d', 27, image);
  const tex = a.global(image, STORAGE.UniformConstant, [DECORATION.DescriptorSet, 0], [DECORATION.Binding, 2]);
  const smp = a.global(sampler, STORAGE.UniformConstant, [DECORATION.DescriptorSet, 0], [DECORATION.Binding, 3]);
  const eighth = a.constant(a.f32, 0.125), zero = a.constant(a.f32, 0);
  const fc = a.load(v4, coord);
  const uv = a.op(142, v2, a.op(79, v2, fc, fc, 0, 1), eighth);
  const combined = a.op(86, sampled, a.load(image, tex), a.load(sampler, smp));
  const texel = a.op(88, v4, combined, uv, 2, zero);
  const sum = a.op(129, v4, a.op(129, v4, a.load(v4, color), a.member(STORAGE.StorageBuffer, v4, bias)), texel);
  a.statement(62, out, sum);
  return a.finish(4, [color, coord, out], [[7]]);
}

// @vertex fn vs(@location(0) pos: vec2f, @location(1) color: vec4f) -> VOut { return VOut(vec4f(pos, 0, 1), color); }
export function flatVertex() {
  const a = new Assembler();
  const v2 = a.vec(a.f32, 2), v4 = a.vec(a.f32, 4);
  const pos = a.global(v2, STORAGE.Input, [DECORATION.Location, 0]);
  const color = a.global(v4, STORAGE.Input, [DECORATION.Location, 1]);
  const position = a.global(v4, STORAGE.Output, [DECORATION.BuiltIn, BUILTIN.Position]);
  const out = a.global(v4, STORAGE.Output, [DECORATION.Location, 0]);
  const p = a.load(v2, pos);
  const result = a.op(80, v4, a.op(81, a.f32, p, 0), a.op(81, a.f32, p, 1), a.constant(a.f32, 0), a.constant(a.f32, 1));
  a.statement(62, position, result);
  a.statement(62, out, a.load(v4, color));
  return a.finish(0, [pos, color, position, out], []);
}

// @fragment fn fs(@location(0) @interpolate(flat) c: vec4f) -> @location(0) vec4f { return c; }
export function flatFragment() {
  const a = new Assembler();
  const v4 = a.vec(a.f32, 4);
  const color = a.global(v4, STORAGE.Input, [DECORATION.Location, 0], [DECORATION.Flat]);
  const out = a.global(v4, STORAGE.Output, [DECORATION.Location, 0]);
  a.statement(62, out, a.load(v4, color));
  return a.finish(4, [color, out], [[7]]);
}

// @group(0) @binding(0) var<uniform> base: vec4u;
// @group(0) @binding(1) var img: texture_storage_2d<r32uint, write>;
// @compute @workgroup_size(4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
//   textureStore(img, id.xy, vec4u(base.x + id.x * base.y + id.y * base.z, 0, 0, 1)); }
export function storageCompute() {
  const a = new Assembler();
  const u2 = a.vec(a.u32, 2), u3 = a.vec(a.u32, 3), u4 = a.vec(a.u32, 4);
  const gid = a.global(u3, STORAGE.Input, [DECORATION.BuiltIn, BUILTIN.GlobalInvocationId]);
  const base = a.block(u4, STORAGE.Uniform, 0, 0);
  const image = a.cached('r32ui', 25, a.u32, 1, 0, 0, 0, 2, 33);
  const img = a.global(image, STORAGE.UniformConstant, [DECORATION.DescriptorSet, 0], [DECORATION.Binding, 1]);
  const id = a.load(u3, gid), b = a.member(STORAGE.Uniform, u4, base);
  const part = (vector, index) => a.op(81, a.u32, vector, index);
  const value = a.op(128, a.u32, a.op(128, a.u32, part(b, 0), a.op(132, a.u32, part(id, 0), part(b, 1))),
    a.op(132, a.u32, part(id, 1), part(b, 2)));
  const texel = a.op(80, u4, value, a.constant(a.u32, 0), a.constant(a.u32, 0), a.constant(a.u32, 1));
  a.statement(99, a.load(image, img), a.op(79, u2, id, id, 0, 1), texel);
  return a.finish(5, [gid], [[17, 4, 4, 1]]);
}

export const WGSL = {
  scene: `
struct VOut { @builtin(position) p: vec4f, @location(0) @interpolate(flat) c: vec4f }
@group(0) @binding(0) var<uniform> shift: vec4f;
@group(0) @binding(1) var<storage, read> bias: vec4f;
@group(0) @binding(2) var tex: texture_2d<f32>;
@group(0) @binding(3) var smp: sampler;
@vertex fn vs(@location(0) pos: vec3f, @location(1) color: vec4f, @location(2) offset: vec2f) -> VOut {
  return VOut(vec4f(pos.xy + offset + shift.xy, pos.z, 1.0), color);
}
@fragment fn fs(@builtin(position) fc: vec4f, @location(0) @interpolate(flat) c: vec4f) -> @location(0) vec4f {
  return c + bias + textureSampleLevel(tex, smp, fc.xy * 0.125, 0.0);
}`,
  flat: `
struct VOut { @builtin(position) p: vec4f, @location(0) @interpolate(flat) c: vec4f }
@vertex fn vs(@location(0) pos: vec2f, @location(1) color: vec4f) -> VOut { return VOut(vec4f(pos, 0.0, 1.0), color); }
@fragment fn fs(@location(0) @interpolate(flat) c: vec4f) -> @location(0) vec4f { return c; }`,
  storage: `
@group(0) @binding(0) var<uniform> base: vec4u;
@group(0) @binding(1) var img: texture_storage_2d<r32uint, write>;
@compute @workgroup_size(4, 4) fn cs(@builtin(global_invocation_id) id: vec3u) {
  textureStore(img, id.xy, vec4u(base.x + id.x * base.y + id.y * base.z, 0u, 0u, 1u));
}`,
};
