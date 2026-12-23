// HLSL types and constants. A WGSL matrix with C columns of R rows is an HLSL matrix with C rows, so `m[i]`
// is a column in both. Arrays are wrapped in structures, because HLSL functions cannot return bare arrays.
import { TextOutput, decimal, integer, isSubnormal, plainName, sameValues } from './wgsl-text-output.js';
import { BOOL, F16, F32, I32 } from './wgsl-type-system.js';

const SCALARS = new Map([['bool', 'bool'], ['i32', 'int'], ['u32', 'uint'], ['f32', 'float'], ['f16', 'float16_t']]);

class HlslTypes extends TextOutput {
  constructor(program) {
    super(program);
    this.usesHalf = false;
    this.makers = new Set(); // Structures and arrays with a function that builds a value.
    this.tables = new Map(); // Text of a constant -> name of the static variable that holds it.
  }

  type(type) {
    switch (type.kind) {
      case 'scalar': if (type === F16) this.usesHalf = true; return SCALARS.get(type.name);
      case 'vector': return this.type(type.element) + type.width;
      case 'matrix': return `${this.type(type.element)}${type.columns}x${type.rows}`;
      case 'atomic': return this.type(type.element);
      case 'array': case 'struct': return this.structure(type);
      default: throw new Error(`no HLSL type for ${type.name}`);
    }
  }
  declaration(type, name) { return `${this.type(type)} ${name}`; }
  structure(type) {
    const known = this.structures.get(type);
    if (known) return known;
    const isArray = type.kind === 'array';
    const fields = isArray ? [`  ${this.type(type.element)} items[${type.count}];`] :
      type.members.map(member => `  ${this.type(member.type)} ${this.memberName(member)};`);
    const name = `${isArray ? 'Array' : plainName(type.name)}_s${this.structures.size}`;
    this.structures.set(type, name);
    this.definitions.push(`struct ${name} {`, ...fields, '};');
    return name;
  }
  /** A function that builds a structure or array, since HLSL has no expression for that. */
  maker(type) {
    const name = this.structure(type);
    if (!this.makers.has(type)) {
      this.makers.add(type);
      const parts =
        type.kind === 'array'
          ? Array.from({ length: type.count }, (_, i) => [type.element, `items[${i}]`])
          : type.members.map(member => [member.type, this.memberName(member)]);
      this.definitions.push(
        `${name} make_${name}(${parts.map(([part], i) => `${this.type(part)} p${i}`).join(', ')}) {`,
        `  ${name} made;`,
        ...parts.map(([, field], i) => `  made.${field} = p${i};`),
        '  return made;',
        '}'
      );
    }
    return `make_${name}`;
  }

  // === Constants ===
  zero(type) {
    if (type.kind === 'scalar') return this.scalar(type, type === BOOL ? false : 0);
    return `((${this.type(type)})0)`;
  }
  scalar(type, value) {
    if (type === BOOL) return String(value);
    if (type === I32) return `int(${integer(value, type)})`; // A bare literal would leave overloads ambiguous.
    if (type.integer) return integer(value, type);
    if (type === F32 && isSubnormal(value)) return `asfloat(${new Uint32Array(Float32Array.of(value).buffer)[0]}u)`;
    const text = `${decimal(value)}f`;
    if (type === F16) return `${this.type(type)}(${text})`;
    return text.startsWith('-') ? `(${text})` : text;
  }
  constant(type, value) {
    switch (type.kind) {
      case 'scalar': return this.scalar(type, value);
      case 'vector':
        if (sameValues(value)) return `((${this.type(type)})${this.scalar(type.element, value[0])})`;
        return `${this.type(type)}(${value.map(item => this.scalar(type.element, item)).join(', ')})`;
      case 'matrix': return `${this.type(type)}(${value.map(item => this.constant(type.column, item)).join(', ')})`;
      default: return this.table(type, value);
    }
  }
  /** Constant structures and arrays live in static variables, where HLSL accepts initializer lists. */
  table(type, value) {
    const text = `${this.type(type)} = ${this.initializer(type, value)}`;
    let name = this.tables.get(text);
    if (!name) {
      name = `table_${this.program.nextId++}`;
      this.tables.set(text, name);
      this.definitions.push(`static const ${this.type(type)} ${name} = ${this.initializer(type, value)};`);
    }
    return name;
  }
  initializer(type, value) {
    if (type.kind === 'array') return `{ { ${value.map(item => this.initializer(type.element, item)).join(', ')} } }`;
    if (type.kind === 'struct')
      return `{ ${value.map((item, i) => this.initializer(type.members[i].type, item)).join(', ')} }`;
    return this.constant(type, value);
  }
}

export { HlslTypes };
