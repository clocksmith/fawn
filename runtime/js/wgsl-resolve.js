// Resolve references and types before choosing a target or a Metal buffer index.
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
    for (const { name, builtin, type } of entry.inputs)
      scopes[0].set(name, { kind: 'builtin', builtin, type });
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
          if (base.type !== 'vec3u' || !['x', 'y', 'z'].includes(node.member))
            fail(node, 'expected an invocation vector component');
          return { kind: 'field', base, member: node.member, type: 'u32', pos: node.pos };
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
          if (lookup(node.name) || moduleNames.has(node.name))
            unsupported(node, 'calling a user declaration is unsupported');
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
          if (left.type === 'vec3u') unsupported(node, 'vector arithmetic is unsupported');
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
        if (node.kind === 'return') return { kind: 'return' };
        if (node.kind === 'local') {
          const scope = scopes.at(-1);
          if (scope.has(node.name)) fail(node, 'duplicate local declaration');
          let value = node.value && expr(node.value);
          const type = node.annotation ?? defaultType(value.type);
          if (type === 'vec3u' && !value)
            unsupported(node, 'uninitialized vector variable is unsupported');
          if (value) value = convert(value, type);
          else value = literal(node, type, type === 'bool' ? false : type === 'f32' ? 0 : 0n);
          const variable = { kind: 'local', id: nextLocal++, type, mutable: node.mutable };
          scope.set(node.name, variable);
          return { kind: 'declare', variable, value };
        }
        const target = expr(node.target);
        if (
          target.kind === 'index'
            ? target.binding.access !== 'read_write'
            : target.kind !== 'local' || !target.mutable
        )
          fail(node, 'assignment requires writable storage or a mutable variable');
        return { kind: 'assign', target, value: convert(expr(node.value), target.type) };
      });
      if (nested) scopes.pop();
      return result;
    }
    const body = block(entry.body, false);
    const bindings = [...used].sort((a, b) => a.group - b.group || a.binding - b.binding);
    if (bindings.length > 30) unsupported(entry, 'Metal metadata requires a free buffer slot');
    resolved.push({ name: entry.name, workgroupSize: entry.size, inputs: entry.inputs, bindings, body });
  }
  return resolved;
}

export function validateWGSL(source) {
  return resolveModule(source).map((entry) => entry.name);
}

export function resolveWGSL(source, entryName) {
  const selected = resolveModule(source).find((entry) => entry.name === entryName);
  if (!selected) {
    throw new WGSLError(
      source,
      0,
      `compute entry point '${entryName}' does not exist`,
      'DOE_JS_WGSL_INVALID',
    );
  }
  return selected;
}

export function entryMetadata(ir) {
  return {
    entryPoint: 'doe_main',
    workgroupSize: ir.workgroupSize,
    bindings: ir.bindings.map(({ group, binding, access, type }, index) => ({
      group,
      binding,
      index,
      access,
      type,
    })),
  };
}
