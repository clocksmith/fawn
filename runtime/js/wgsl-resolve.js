// Resolve references and types before choosing a target or a Metal buffer index.
import { publicIO, resolveInterface } from './wgsl-interfaces.js';
import { vectorType, vectorTypes } from './wgsl-types.js';
import { parseWGSL, WGSLError } from './wgsl-parse.js';

const scalars = new Set(['u32', 'i32', 'f32']);
const integers = new Set(['u32', 'i32', 'abstract-int']);
const comparisons = new Set(['<', '<=', '>', '>=', '==', '!=']);
const abstract = (type) => type === 'abstract-int' || type === 'abstract-float';
const defaultType = (type) =>
  type === 'abstract-int' ? 'i32' : type === 'abstract-float' ? 'f32' : type;

function resolveModule(source) {
  const module = parseWGSL(source);
  const fail = (node, message) => {
    throw new WGSLError(source, node.pos, message, 'DOE_JS_WGSL_INVALID');
  };
  const unsupported = (node, message) => {
    throw new WGSLError(source, node.pos, message);
  };
  const moduleNames = new Set();
  const structures = new Map(module.structures.map(item => [item.name, item]));
  const valueTypes = new Map();
  for (const structure of structures.values()) {
    if (!structure.fields) continue;
    structure.id = `doe_struct_${valueTypes.size}`;
    valueTypes.set(structure.id, structure);
  }
  const resources = new Map();
  const slots = new Set();
  for (const declaration of [...module.structures, ...module.bindings, ...module.entries]) {
    if (moduleNames.has(declaration.name)) fail(declaration, 'duplicate module declaration');
    moduleNames.add(declaration.name);
  }
  for (const b of module.bindings) {
    const key = `${b.group}/${b.binding}`;
    if (slots.has(key)) fail(b, `duplicate binding ${key}`);
    if (b.group > 3 || b.binding > 999) unsupported(b, 'binding exceeds supported WebGPU limits');
    slots.add(key);
    const structure = structures.get(b.structure);
    if (b.structure !== null && !structure) fail(b, 'unknown storage structure');
    if (structure?.fields) unsupported(b, 'fixed-size storage structures are unsupported');
    resources.set(b.name, { ...b, type: structure?.type ?? b.type, member: structure?.member });
  }

  function literal(node, type, raw) {
    let value = raw;
    if (type === 'f32') value = Math.fround(Number(raw));
    if ((type === 'abstract-float' || type === 'f32') && !Number.isFinite(value))
      fail(node, 'floating-point literal or result outside supported range');
    if (type === 'abstract-int' && (value < -(1n << 63n) || value >= 1n << 63n))
      fail(node, 'integer outside abstract-int range');
    if (type === 'u32' && (value < 0n || value > 0xffffffffn))
      fail(node, 'integer outside u32 range');
    if (type === 'i32' && (value < -2147483648n || value > 2147483647n))
      fail(node, 'integer outside i32 range');
    return { kind: 'literal', type, value, pos: node.pos };
  }
  function parseLiteral(node) {
    const s = node.text;
    if (s === 'true' || s === 'false') return literal(node, 'bool', s === 'true');
    const hex = s.startsWith('0x');
    if (
      !hex &&
      !/^(?:0|[1-9][0-9]*)[iu]?$/.test(s) &&
      !/^(?:(?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?f?|[0-9]+[eE][+-]?[0-9]+f?|(?:0|[1-9][0-9]*)f)$/.test(
        s,
      )
    )
      fail(node, 'invalid numeric literal');
    if (!hex && /[eE.f]/.test(s))
      return literal(node, s.endsWith('f') ? 'f32' : 'abstract-float', Number(s.replace(/f$/, '')));
    if (s.length > 24) unsupported(node, 'integer literal exceeds supported width');
    return literal(
      node,
      s.endsWith('u') ? 'u32' : s.endsWith('i') ? 'i32' : 'abstract-int',
      BigInt(s.replace(/[iu]$/, '')),
    );
  }
  function convert(value, type) {
    if (value.type === type) return value;
    if (
      value.kind === 'literal' &&
      value.type === 'abstract-int' &&
      (scalars.has(type) || type === 'abstract-float')
    )
      return literal(
        value,
        type,
        type.endsWith('float') || type === 'f32' ? Number(value.value) : value.value,
      );
    if (value.kind === 'literal' && value.type === 'abstract-float' && type === 'f32')
      return literal(value, 'f32', value.value);
    fail(value, `expected ${type}, got ${value.type}`);
  }
  function align(a, b) {
    if (a.type === b.type) return [a, b];
    if (a.type === 'abstract-int' || (abstract(a.type) && !abstract(b.type)))
      return [convert(a, b.type), b];
    return [a, convert(b, a.type)];
  }
  function fold(node, op, left, right, type) {
    const a = left.value,
      b = right.value;
    let result;
    switch (op) {
      case '+':
        result = a + b;
        break;
      case '-':
        result = a - b;
        break;
      case '*':
        result = a * b;
        break;
      case '/':
      case '%':
        if (b === 0 || b === 0n) fail(node, 'division by zero in a constant expression');
        if (b === -1n && ((left.type === 'i32' && a === -2147483648n) ||
            (left.type === 'abstract-int' && a === -(1n << 63n))))
          fail(node, 'integer division overflow in a constant expression');
        result = op === '/' ? a / b : a % b;
        break;
      case '<':
        result = a < b;
        break;
      case '>':
        result = a > b;
        break;
      case '<=':
        result = a <= b;
        break;
      case '>=':
        result = a >= b;
        break;
      case '==':
        result = a === b;
        break;
      case '!=':
        result = a !== b;
        break;
      case '&':
        result = type === 'bool' ? a && b : a & b;
        break;
      case '|':
        result = type === 'bool' ? a || b : a | b;
        break;
      case '^':
        result = a ^ b;
        break;
      case '&&':
        result = a && b;
        break;
      case '||':
        result = a || b;
        break;
      default:
        fail(node, 'unsupported constant operator');
    }
    return literal(node, type, result);
  }

  const resolved = [];
  for (const entry of module.entries) {
    const used = new Set();
    let nextLocal = 0;
    const scopes = [new Map()];
    const { stage, output } = entry;
    const io = resolveInterface(entry, structures, fail, unsupported);
    for (const [name, parameter] of io.parameters) scopes[0].set(name, parameter);
    function lookup(name) {
      for (let i = scopes.length - 1; i >= 0; i--)
        if (scopes[i].has(name)) return scopes[i].get(name);
      const binding = resources.get(name);
      return binding && { kind: 'storage', binding };
    }
    function storage(node) {
      const base = node.kind === 'field' ? node.base : node;
      const ref = base.kind === 'ref' && lookup(base.name);
      if (ref?.kind !== 'storage' || ref.binding.member !== node.member) {
        fail(node, 'expected a storage array or its declared structure member');
      }
      used.add(ref.binding);
      return ref.binding;
    }
    function vector(node, type, args) {
      const { width, element } = vectorTypes.get(type);
      if (!args.length) args = [literal(node, element,
        element === 'bool' ? false : element === 'f32' ? 0 : 0n)];
      if (args.length === 1 && args[0].type === type) return args[0];
      let components = 0;
      const values = args.map(value => {
        const part = vectorTypes.get(value.type);
        if (part) {
          if (part.element !== element) unsupported(node, 'vector element conversion is unsupported');
          components += part.width;
          return value;
        }
        components++;
        return convert(value, element);
      });
      if (components !== width && components !== 1) fail(node, 'incorrect vector constructor component count');
      const splat = components === 1;
      const result = { kind: 'vector', type, values, splat, pos: node.pos };
      if (values.every(value => value.kind === 'literal' || value.constantComponents)) {
        result.constantComponents = splat ? Array(width).fill(values[0]) :
          values.flatMap(value => value.constantComponents ?? [value]);
      }
      return result;
    }
    function zero(node, type) {
      if (vectorTypes.has(type)) return vector(node, type, []);
      if (valueTypes.has(type)) return constructStructure(node, valueTypes.get(type), []);
      return literal(node, type, type === 'bool' ? false : type === 'f32' ? 0 : 0n);
    }
    function constructStructure(node, structure, args) {
      if (args.length && args.length !== structure.fields.length) fail(node, 'incorrect number of structure members');
      return { kind: 'structure', type: structure.id, pos: node.pos,
        values: structure.fields.map((field, i) => args.length ? convert(args[i], field.type) : zero(node, field.type)) };
    }
    function expr(node, depth = 0) {
      if (depth > 80) unsupported(node, 'expression exceeds supported depth');
      const sub = (n) => expr(n, depth + 1);
      switch (node.kind) {
        case 'literal':
          return parseLiteral(node);
        case 'ref': {
          const ref = lookup(node.name);
          if (!ref || ref.kind === 'storage') fail(node, `unknown scalar or vector '${node.name}'`);
          return { ...ref, pos: node.pos };
        }
        case 'field': {
          const base = sub(node.base);
          const structure = valueTypes.get(base.type);
          if (structure) {
            const index = structure.fields.findIndex(field => field.name === node.member);
            if (index < 0) fail(node, 'unknown structure member');
            if (base.kind === 'structure' && base.values.every(value =>
              value.kind === 'literal' || value.constantComponents)) return base.values[index];
            return { kind: 'member', base, index, type: structure.fields[index].type, pos: node.pos };
          }
          const type = vectorTypes.get(base.type);
          if (!type) fail(node, 'swizzles require a vector');
          const alphabet = /^[xyzw]{1,4}$/.test(node.member) ? 'xyzw' :
            /^[rgba]{1,4}$/.test(node.member) ? 'rgba' : '';
          if (!alphabet) fail(node, 'invalid vector swizzle');
          const indices = [...node.member].map(c => alphabet.indexOf(c));
          if (indices.some(i => i >= type.width)) fail(node, 'swizzle exceeds vector width');
          const resultType = indices.length === 1 ? type.element : vectorType(indices.length, type.element);
          if (base.constantComponents) {
            const values = indices.map(i => base.constantComponents[i]);
            return values.length === 1 ? values[0] : vector(node, resultType, values);
          }
          return { kind: 'field', base, indices, type: resultType, pos: node.pos };
        }
        case 'index': {
          const binding = storage(node.base);
          let index = sub(node.index);
          if (abstract(index.type)) index = convert(index, 'i32');
          if (!['u32', 'i32'].includes(index.type))
            fail(node, 'storage subscript must be an integer');
          return { kind: 'index', binding, index, type: binding.type, pos: node.pos };
        }
        case 'call': {
          const structure = structures.get(node.name);
          if (!lookup(node.name) && structure?.fields) return constructStructure(node, structure, node.args.map(sub));
          if (lookup(node.name) || moduleNames.has(node.name))
            unsupported(node, 'calling a user declaration is unsupported');
          if (vectorTypes.has(node.name)) return vector(node, node.name, node.args.map(sub));
          if (node.name === 'arrayLength' && node.args.length === 1 && node.args[0].op === '&')
            return {
              kind: 'length',
              binding: storage(node.args[0].value),
              type: 'u32',
              pos: node.pos,
            };
          if ((node.name === 'min' || node.name === 'max') && node.args.length === 2) {
            const [a, b] = align(...node.args.map(sub));
            const type = defaultType(a.type);
            if (!scalars.has(type)) fail(node, 'min/max require numbers');
            if (a.kind === 'literal' && b.kind === 'literal') {
              const first = node.name === 'min' ? a.value <= b.value : a.value >= b.value;
              return first ? a : b;
            }
            return {
              kind: 'call',
              name: node.name,
              args: [convert(a, type), convert(b, type)],
              type,
              pos: node.pos,
            };
          }
          if (scalars.has(node.name) && node.args.length === 1) {
            const value = sub(node.args[0]);
            if (abstract(value.type)) return convert(value, node.name);
            if (value.type === node.name) return value;
            if (!scalars.has(value.type)) fail(node, 'numeric conversion requires a scalar');
            if (value.type === 'f32' && node.name !== 'f32')
              unsupported(node, 'float-to-integer conversion is unsupported');
            if (value.kind === 'literal') {
              if (node.name === 'f32') return literal(node, 'f32', Number(value.value));
              const converted =
                node.name === 'i32'
                  ? BigInt.asIntN(32, value.value)
                  : BigInt.asUintN(32, value.value);
              return literal(node, node.name, converted);
            }
            return { kind: 'cast', value, type: node.name, pos: node.pos };
          }
          unsupported(node, `unsupported function or constructor '${node.name}'`);
          break;
        }
        case 'unary': {
          const value = sub(node.value);
          if (node.op === '~') {
            if (!integers.has(value.type)) fail(node, 'bitwise complement requires an integer');
            if (value.kind === 'literal') {
              const bits = ~value.value;
              return literal(node, value.type, value.type === 'u32' ? BigInt.asUintN(32, bits) : bits);
            }
          }
          if (node.op === '!' && value.type !== 'bool')
            fail(node, 'logical negation requires bool');
          if (
            node.op === '-' &&
            !['i32', 'f32', 'abstract-int', 'abstract-float'].includes(value.type)
          )
            fail(node, 'negation requires a signed number');
          if (node.op === '&') unsupported(node, 'addresses are only supported in arrayLength');
          if (value.kind === 'literal')
            return literal(node, value.type, node.op === '!' ? !value.value : -value.value);
          return { kind: 'unary', op: node.op, value, type: value.type, pos: node.pos };
        }
        case 'binary': {
          const [left, right] = align(sub(node.left), sub(node.right));
          const { op } = node;
          if (['&&', '||'].includes(op) && left.type !== 'bool')
            fail(node, 'logical operator requires bool');
          if (['&', '|', '^'].includes(op) && !integers.has(left.type) &&
              !(left.type === 'bool' && op !== '^'))
            fail(node, 'bitwise operator requires integers or a supported boolean overload');
          if (left.type === 'bool' && !['==', '!=', '&&', '||', '&', '|'].includes(op))
            fail(node, 'operator requires a number');
          if (valueTypes.has(left.type)) fail(node, 'a binary operator cannot accept a structure');
          if (vectorTypes.has(left.type)) unsupported(node, 'vector arithmetic is unsupported');
          if (op === '%' && (left.type === 'f32' || left.type === 'abstract-float'))
            unsupported(node, 'floating-point remainder is unsupported');
          const type = comparisons.has(op) ? 'bool' : left.type;
          if (['/', '%'].includes(op) && right.kind === 'literal' && right.value === 0n)
            fail(node, 'constant integer divisor cannot be zero');
          if (left.kind === 'literal' && right.kind === 'literal')
            return fold(node, op, left, right, type);
          return { kind: 'binary', op, left, right, type, pos: node.pos };
        }
        default:
          unsupported(node, 'unsupported expression');
      }
    }
    function block(statements, nested, inLoop = false) {
      if (nested) scopes.push(new Map());
      const result = statements.map((node) => {
        if (node.kind === 'if') {
          const condition = convert(expr(node.condition), 'bool');
          return {
            kind: 'if',
            condition,
            yes: block(node.yes, true, inLoop),
            no: node.no && block(node.no, true, inLoop),
          };
        }
        if (node.kind === 'while') {
          const condition = convert(expr(node.condition), 'bool');
          return { kind: 'while', condition, body: block(node.body, true, true) };
        }
        if (node.kind === 'break' || node.kind === 'continue') {
          if (!inLoop) fail(node, `${node.kind} requires an enclosing loop`);
          return { kind: node.kind };
        }
        if (node.kind === 'return') {
          if (Boolean(node.value) !== Boolean(output)) fail(node, 'return value does not match entry result');
          return node.value ? { kind: 'return', value: convert(expr(node.value), io.resultType) } :
            { kind: 'return' };
        }
        if (node.kind === 'local') {
          const scope = scopes.at(-1);
          if (scope.has(node.name)) fail(node, 'duplicate local declaration');
          let value = node.value && expr(node.value);
          const declared = node.annotation;
          if (declared && !scalars.has(declared) && declared !== 'bool' &&
              !vectorTypes.has(declared) && !structures.get(declared)?.fields)
            fail(node, 'unsupported local variable type');
          const type = structures.get(declared)?.id ?? declared ?? defaultType(value.type);
          value = value ? convert(value, type) : zero(node, type);
          const variable = { kind: 'local', id: nextLocal++, type, mutable: node.mutable };
          scope.set(node.name, variable);
          return { kind: 'declare', variable, value };
        }
        const target = expr(node.target);
        if (
          target.kind === 'index'
            ? target.binding.access !== 'read_write'
            : target.kind === 'member' ? target.base.kind !== 'local' || !target.base.mutable
            : target.kind !== 'local' || !target.mutable
        )
          fail(node, 'assignment requires writable storage or a mutable variable');
        return { kind: 'assign', target, value: convert(expr(node.value), target.type) };
      });
      if (nested) scopes.pop();
      return result;
    }
    const body = block(entry.body, false);
    function returns(statements) {
      return statements.some(s => s.kind === 'return' ||
        (s.kind === 'if' && s.no && returns(s.yes) && returns(s.no)));
    }
    if (output && !returns(body)) fail(entry, 'all paths in a value-returning entry must return');
    if (stage !== 'compute' && used.size) unsupported(entry, 'graphics resource bindings are unsupported');
    const bindings = [...used].sort((a, b) => a.group - b.group || a.binding - b.binding);
    if (bindings.length > 30) unsupported(entry, 'Metal metadata requires a free buffer slot');
    resolved.push({ name: entry.name, stage, output, valueTypes, outputs: io.outputs, resultType: io.resultType, resultStructure: io.resultStructure, workgroupSize: entry.size, inputs: io.inputs, bindings, body });
  }
  return resolved;
}

/** Validate all stages and expose the entries available for pipeline selection. */
export function validateWGSLEntryPoints(source) {
  return resolveModule(source).map(({ name, stage }) => ({ name, stage }));
}

export function validateWGSL(source) {
  return validateWGSLEntryPoints(source).map(entry => entry.name);
}

export function resolveWGSL(source, entryName, stage = 'compute') {
  const selected = resolveModule(source).find((entry) => entry.name === entryName);
  if (!selected || selected.stage !== stage) {
    throw new WGSLError(
      source,
      0,
      `${stage} entry point '${entryName}' does not exist`,
      'DOE_JS_WGSL_INVALID',
    );
  }
  return selected;
}

export function entryMetadata(ir) {
  return {
    entryPoint: 'doe_main',
    ...(ir.stage === 'compute' ? { workgroupSize: ir.workgroupSize } : {
      stage: ir.stage,
      inputs: ir.inputs.map(publicIO),
      outputs: ir.outputs.map(publicIO),
      output: ir.resultStructure ? { structure: ir.resultStructure, fields: ir.outputs.map(publicIO) } :
        ir.output && publicIO(ir.output),
    }),
    bindings: ir.bindings.map(({ group, binding, access, type }, index) => ({
      group,
      binding,
      index,
      access,
      type,
    })),
  };
}
