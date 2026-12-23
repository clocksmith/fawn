// Metal types, constants and structure layout. One type serves both values and buffers, so structures that
// can be in a buffer spell out their padding.
import { TextOutput, decimal, integer, isSubnormal, plainName, sameValues } from './wgsl-text-output.js';
import { BOOL, F16, F32 } from './wgsl-type-system.js';

const SCALARS = new Map([['bool', 'bool'], ['i32', 'int'], ['u32', 'uint'], ['f32', 'float'], ['f16', 'half']]);
const PACKED_WIDTH = 3; // Metal gives float3 the size of float4.
const ARRAY_DEFINITION = [
  'template<typename T, size_t N> struct DoeArray {',
  '  T items[N];',
  '};',
];

const roundUp = (alignment, value) => Math.ceil(value / alignment) * alignment;
const isTriple = type => type.kind === 'vector' && type.width === PACKED_WIDTH;

/** Bytes a vec3 takes in Metal when it is not packed. */
const looseSize = type => (type.element === BOOL ? 1 : type.element.size) * 4;

class MetalTypes extends TextOutput {
  constructor(program) {
    super(program);
    this.layouts = new Map(); // Type -> { size, align } in Metal.
    this.usesArrays = false;
  }

  // === Types ===
  type(type) {
    switch (type.kind) {
      case 'scalar': return SCALARS.get(type.name);
      case 'vector': return SCALARS.get(type.element.name) + type.width;
      case 'matrix': return `${SCALARS.get(type.element.name)}${type.columns}x${type.rows}`;
      case 'atomic': return `atomic_${SCALARS.get(type.element.name)}`;
      case 'array':
        this.usesArrays = true;
        return `DoeArray<${this.type(type.element)}, ${type.count ?? 1}>`; // A runtime-sized array is indexed past 1.
      case 'struct': return this.structure(type);
      default: throw new Error(`no Metal type for ${type.name}`);
    }
  }
  declaration(type, name) { return `${this.type(type)} ${name}`; }

  structure(type) {
    const known = this.structures.get(type);
    if (known) return known;
    const lines = [];
    let end = 0, pads = 0;
    const pad = bytes => { if (bytes > 0) lines.push(`  char pad_${pads++}[${bytes}];`); };
    let align = 1;
    for (const member of type.members) {
      const text = this.isPacked(type, member) ? `packed_${this.type(member.type)}` : this.type(member.type);
      const layout = this.isPacked(type, member)
        ? { size: member.type.size, align: member.type.element.size }
        : this.layoutOf(member.type);
      if (type.hostShareable) pad(member.offset - roundUp(layout.align, end));
      lines.push(`  ${text} ${this.memberName(member)};`);
      end = (type.hostShareable ? member.offset : roundUp(layout.align, end)) + layout.size;
      align = Math.max(align, layout.align);
    }
    const size = roundUp(align, end);
    if (type.hostShareable && !type.runtime) pad(type.size - size);
    this.layouts.set(type, { size: type.hostShareable ? Math.max(size, type.size) : size, align });
    const name = `${plainName(type.name)}_s${this.structures.size}`;
    this.structures.set(type, name);
    this.definitions.push(`struct ${name} {`, ...lines, '};');
    return name;
  }
  /** Whether the next member, or the end of the structure, sits in the fourth lane of this vec3. */
  isPacked(structure, member) {
    if (!isTriple(member.type) || !structure.hostShareable) return false;
    const next = structure.members[member.index + 1];
    return (next ? next.offset : structure.size) < member.offset + looseSize(member.type);
  }
  layoutOf(type) {
    switch (type.kind) {
      case 'scalar': return type === BOOL ? { size: 1, align: 1 } : type;
      case 'vector': {
        const size = isTriple(type) ? looseSize(type) : (type.element === BOOL ? 1 : type.element.size) * type.width;
        return { size, align: size };
      }
      case 'array': {
        const { size, align } = this.layoutOf(type.element);
        return { size: size * (type.count ?? 1), align };
      }
      case 'struct': this.structure(type); return this.layouts.get(type);
      default: return type;
    }
  }

  // === Constants ===
  zero(type) {
    switch (type.kind) {
      case 'scalar': return this.scalar(type, type === BOOL ? false : 0);
      case 'vector': return `${this.type(type)}(${this.zero(type.element)})`;
      default: return `${this.type(type)}{}`;
    }
  }
  scalar(type, value) {
    if (type === BOOL) return String(value);
    if (type.integer) return integer(value, type);
    if (type === F32 && isSubnormal(value))
      return `as_type<float>(${new Uint32Array(Float32Array.of(value).buffer)[0]}u)`;
    const text = decimal(value) + (type === F16 ? 'h' : 'f');
    return text.startsWith('-') ? `(${text})` : text;
  }
  constant(type, value) {
    switch (type.kind) {
      case 'scalar': return this.scalar(type, value);
      case 'vector': {
        const items = sameValues(value) ? value.slice(0, 1) : value;
        return `${this.type(type)}(${items.map(item => this.scalar(type.element, item)).join(', ')})`;
      }
      case 'matrix': return `${this.type(type)}(${value.map(item => this.constant(type.column, item)).join(', ')})`;
      case 'array': return this.arrayText(type, value.map(item => this.constant(type.element, item)));
      default: return this.structText(type, value.map((item, i) => this.constant(type.members[i].type, item)));
    }
  }
  arrayText(type, items) { return `${this.type(type)}{{${items.join(', ')}}}`; }
  structText(type, items) {
    const name = this.structure(type);
    const fields = type.members.map(
      (member, i) =>
        `.${this.memberName(member)} = ${
          this.isPacked(type, member) ? `packed_${this.type(member.type)}(${items[i]})` : items[i]
        }`
    );
    return `${name}{${fields.join(', ')}}`;
  }

  /** The lines that come before the first function. */
  header() {
    return [
      '#include <metal_stdlib>',
      'using namespace metal;',
      ...(this.usesArrays ? ARRAY_DEFINITION : []),
      ...this.definitions,
    ];
  }
}

export { MetalTypes, isTriple };
