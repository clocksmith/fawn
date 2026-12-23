// Resolve references and types before choosing a target or a Metal buffer index.
import { publicIO, resolveInterface } from './wgsl-interfaces.js';
import { textTypes, vectorType, vectorTypes } from './wgsl-types.js';
import { SyntaxFailure, parseWGSL } from './wgsl-parse.js';

const scalars = new Set(['u32', 'i32', 'f32']);
const integers = new Set(['u32', 'i32', 'abstract-int']);
const comparisons = new Set(['<', '<=', '>', '>=', '==', '!=']);
const abstract = (type) => type === 'abstract-int' || type === 'abstract-float';
function defaultType(type) {
  const vector = vectorTypes.get(type);
  if (vector && abstract(vector.element)) return vectorType(vector.width, defaultType(vector.element));
  return type === 'abstract-int' ? 'i32' : type === 'abstract-float' ? 'f32' : type;
}

function resolveModule(source, selection) {
  const module = parseWGSL(source);
  const fail = (node, message) => {
    throw new SyntaxFailure(source, node.pos, message, 'DOE_JS_WGSL_INVALID');
  };
  const unsupported = (node, message) => {
    throw new SyntaxFailure(source, node.pos, message);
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
  const memory = new Map(module.variables.map((v, i) => [v.name, { ...v, id: 'doe_memory_' + i }]));
  const helpers = new Map(module.functions.map((fn, i) => [fn.name, { ...fn, id: 'doe_function_' + i }]));
  const globals = new Map(module.declarations.map(decl => [decl.name, decl]));
  const overrides = new Map();
  for (const decl of module.declarations.filter(d => d.overridable)) {
    const key = decl.id === undefined ? decl.name : String(decl.id);
    if (overrides.has(key)) fail(decl, 'duplicate pipeline override identifier');
    overrides.set(key, decl);
  }
  for (const declaration of [...module.structures, ...module.bindings, ...module.entries, ...module.functions, ...module.declarations, ...module.variables]) {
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
    if (structure?.fields) {
      const members = new Map();
      let words = 0;
      let alignment = 1;
      // WGSL SizeOf(vec3<T>) is three words, while AlignOf(vec3<T>) is four.
      for (const field of structure.fields) {
        const vector = vectorTypes.get(field.type);
        const element = vector?.element ?? field.type;
        if (!scalars.has(element)) fail(field, 'storage structure members must be host-shareable');
        const width = vector?.width ?? 1;
        const align = width === 3 ? 4 : width;
        const offset = Math.ceil(words / align) * align;
        members.set(field.name, { type: field.type, offset });
        words = offset + width;
        alignment = Math.max(alignment, align);
      }
      resources.set(b.name, { ...b, type: 'u32', members, elementCount: Math.ceil(words / alignment) * alignment });
      continue;
    }
    const shape = vectorTypes.get(b.valueType);
    const element = shape?.element ?? b.valueType;
    if (b.valueType && !scalars.has(element)) fail(b, 'storage requires a host-shareable numeric type');
    resources.set(b.name, { ...b, type: element ?? structure?.type ?? b.type, member: structure?.member,
      elementCount: b.valueType ? shape?.width ?? 1 : undefined,
      countExpression: structure?.countExpression ?? b.countExpression });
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
    const from = vectorTypes.get(value.type), to = vectorTypes.get(type);
    if (from && to && from.width === to.width && abstract(from.element)) {
      const values = value.constantComponents.map(v => convert(v, to.element));
      return { kind: 'vector', type, constantComponents: values, values, pos: value.pos };
    }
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
  const declarationTypes = new Map();
  const specializedValues = new Map();
  const moduleScope = { stage: 'compute', inputs: [], size: [], body: [], pos: 0 };
  function resolveEntry(entry, specialize) {
    const referenced = new Set();
    const variables = new Map();
    const arrayTypes = new Map();
    const arrayTemporaries = [];
    const cached = new Map();
    const resolving = new Set();
    let attributeScope = false;
    const inGlobal = () => attributeScope || resolving.size !== 0;
    function globalValue(decl) {
      if (decl.overridable) referenced.add(decl);
      if (cached.has(decl)) return cached.get(decl);
      if (resolving.has(decl)) fail(decl, 'cyclic module declaration');
      if (resolving.size > 80) unsupported(decl, 'module constant dependency depth exceeds supported limit');
      resolving.add(decl);
      let value;
      if (specialize && specializedValues.has(decl)) value = specializedValues.get(decl);
      // Evaluate defaults in module scope even when a local shadows their dependencies.
      else if (decl.value) value = expr(decl.value);
      if (typeof decl.annotation === 'string' && !scalars.has(decl.annotation) &&
          decl.annotation !== 'bool' && !vectorTypes.has(decl.annotation)) unsupported(decl, 'unsupported module value type');
      const annotation = decl.annotation?.kind === 'array-type' ? arrayType(decl.annotation).type : decl.annotation;
      const type = annotation ?? (decl.overridable ? defaultType(value.type) : value.type);
      if (decl.overridable && !scalars.has(type) && type !== 'bool')
        fail(decl, 'pipeline overrides require a concrete scalar type');
      if (value) value = convert(value, type);
      if (!specialize) {
        declarationTypes.set(decl, type);
        if (decl.overridable) value = { kind: 'override', type, pos: decl.pos };
        else if (value.kind !== 'literal' && !value.constantComponents && !value.constantArray)
          fail(decl, 'const initializer must be a constant expression');
      } else if (!value) fail(decl, `missing pipeline constant '${decl.id ?? decl.name}'`);
      resolving.delete(decl);
      cached.set(decl, value);
      return value;
    }
    const used = new Set();
    let nextLocal = 0;
    let scopes = [new Map()];
    const functions = new Map();
    const resolvingFunctions = new Set();
    let pointerRoots = new Set();
    let temporaries = arrayTemporaries;
    const { stage, output } = entry;
    const io = resolveInterface(entry, structures, fail, unsupported);
    let returnType = io.resultType;
    let possiblyExited = false;
    for (const [name, parameter] of io.parameters) scopes[0].set(name, parameter);
    function lookup(name) {
      if (inGlobal()) return globals.has(name) ? globalValue(globals.get(name)) : undefined;
      for (let i = scopes.length - 1; i >= 0; i--)
        if (scopes[i].has(name)) return scopes[i].get(name);
      if (globals.has(name)) return globalValue(globals.get(name));
      if (memory.has(name)) {
        const decl = memory.get(name);
        if (pointerRoots.has(decl.id)) unsupported(decl, 'overlapping direct and pointer access in a helper');
        return memoryValue(decl);
      }
      const binding = resources.get(name);
      return binding && { kind: 'storage', binding };
    }
    function storage(node) {
      const base = node.kind === 'field' ? node.base : node;
      const ref = base.kind === 'ref' && lookup(base.name);
      if (ref?.kind !== 'storage' || ref.binding.members || ref.binding.member !== node.member) {
        fail(node, 'expected a storage array or its declared structure member');
      }
      used.add(ref.binding);
      return ref.binding;
    }
    function arrayType(descriptor, allowOverride = false) {
      const element = descriptor.element?.kind === 'array-type' ? arrayType(descriptor.element).type : descriptor.element;
      const nested = arrayTypes.get(element);
      if (!nested && !textTypes[element]) unsupported(descriptor, 'unsupported array element type');
      const count = expr(descriptor.count);
      if (!integers.has(count.type)) fail(descriptor, 'array size must be an integer');
      const symbolic = count.kind !== 'literal';
      if (symbolic && (!allowOverride || specialize)) fail(descriptor, 'expected a constant array size');
      if (!symbolic && count.value < 1n) fail(descriptor, 'array size must be positive');
      const n = symbolic ? 1 : Number(count.value);
      const width = vectorTypes.get(element)?.width ?? 1;
      const stride = nested?.bytes ?? (width === 3 ? 16 : width * 4);
      if (n > 2047 || n * stride > (allowOverride ? 16384 : 8192)) unsupported(descriptor, 'array exceeds supported size');
      const key = descriptor.count.kind === 'ref' && globals.has(descriptor.count.name) ?
        module.declarations.indexOf(globals.get(descriptor.count.name)) : 'at_' + descriptor.count.pos;
      const type = `doe_array_${textTypes[element] ?? element}_${symbolic ? 'override_' + key : n}`;
      if (arrayTypes.has(type)) return arrayTypes.get(type);
      const array = { type, element, count: n, bytes: n * stride, symbolic };
      arrayTypes.set(type, array);
      return array;
    }
    function declaredType(annotation, node, allowOverride = false) {
      if (annotation?.kind === 'array-type') return arrayType(annotation, allowOverride).type;
      if (scalars.has(annotation) || annotation === 'bool' || vectorTypes.has(annotation)) return annotation;
      const struct = structures.get(annotation);
      if (struct?.fields) return struct.id;
      unsupported(node, 'unsupported variable or function type');
    }
    function memoryValue(decl) {
      if (variables.has(decl.id)) return variables.get(decl.id);
      if (decl.space === 'workgroup' && stage !== 'compute') fail(decl, 'workgroup memory requires the compute stage');
      const outerAttribute = attributeScope;
      attributeScope = true;
      let initializer = decl.value ? expr(decl.value) : null;
      if (initializer && initializer.kind !== 'literal' && !initializer.constantComponents && !initializer.constantArray)
        fail(decl, 'private initializer must be a constant expression');
      const type = decl.annotation ? declaredType(decl.annotation, decl, decl.space === 'workgroup') : defaultType(initializer.type);
      initializer = initializer ? convert(initializer, type) : zero(decl, type);
      attributeScope = outerAttribute;
      function layout(type) {
        const array = arrayTypes.get(type);
        if (array) return { size: array.bytes, align: layout(array.element).align };
        const structure = valueTypes.get(type);
        if (structure) {
          let size = 0, align = 1;
          for (const field of structure.fields) {
            const member = layout(field.type);
            align = Math.max(align, member.align);
            size = Math.ceil(size / member.align) * member.align + member.size;
          }
          return { size: Math.ceil(size / align) * align, align };
        }
        const width = vectorTypes.get(type)?.width ?? 1;
        return { size: 4 * width, align: width === 3 ? 16 : 4 * width };
      }
      const variable = { kind: 'global-variable', id: decl.id, type, space: decl.space, mutable: true,
        initializer, bytes: layout(type).size };
      variables.set(decl.id, variable);
      return variable;
    }
    function functionType(decl) {
      if (decl.builtin !== undefined || decl.location !== undefined) fail(decl, 'entry attributes on an ordinary function');
      return declaredType(decl.type, decl);
    }
    function resolveFunction(fn, args) {
      const roots = args?.filter(arg => arg.kind === 'pointer').map(arg => arg.base.id) ?? [];
      const key = [fn.id, ...roots].join('_');
      if (functions.has(key)) return functions.get(key);
      if (functions.size >= 2048) unsupported(fn, 'function specialization limit exceeded');
      if (new Set(roots).size !== roots.length) unsupported(fn, 'overlapping pointer arguments');
      if (resolvingFunctions.has(fn)) fail(fn, 'recursive function calls are invalid');
      if (resolvingFunctions.size >= 64) unsupported(fn, 'function call depth exceeds supported limit');
      resolvingFunctions.add(fn);
      const outerScopes = scopes, outerType = returnType, outerTemporaries = temporaries, outerRoots = pointerRoots;
      pointerRoots = new Set([...outerRoots, ...roots]);
      scopes = [new Map()];
      temporaries = [];
      const params = [];
      fn.inputs.forEach((parameter, i) => {
        if (parameter.type.kind === 'pointer-type') {
          if (parameter.builtin || parameter.location !== undefined) fail(parameter, 'unexpected function parameter attribute');
          const { space, pointee } = parameter.type;
          const type = declaredType(pointee, parameter, space === 'workgroup');
          const arg = args?.[i];
          if (args && (arg?.kind !== 'pointer' || arg.base.type !== type || arg.base.space !== space))
            fail(parameter, 'incompatible pointer argument');
          const base = arg?.base ?? { kind: 'global-variable', id: 'unbound_' + i, type, space, mutable: true };
          scopes[0].set(parameter.name, { kind: 'pointer', type: 'pointer', base });
          return;
        }
        const value = { kind: 'parameter', id: params.length, type: functionType(parameter) };
        scopes[0].set(parameter.name, value);
        params.push(value);
      });
      returnType = fn.output ? functionType(fn.output) : undefined;
      const body = block(fn.body, false);
      if (returnType && !returns(body)) fail(fn, 'all paths in a value-returning function must return');
      const resolved = { id: key, params, body, resultType: returnType, temporaries };
      functions.set(key, resolved);
      scopes = outerScopes;
      pointerRoots = outerRoots;
      returnType = outerType;
      temporaries = outerTemporaries;
      resolvingFunctions.delete(fn);
      return resolved;
    }
    function indexValue(node) {
      let index = expr(node);
      if (abstract(index.type)) index = convert(index, 'i32');
      if (index.type !== 'u32' && index.type !== 'i32') fail(node, 'subscript must be an integer');
      return index;
    }
    function checkIndex(index, length) {
      if (length !== undefined && index.kind === 'literal' && (index.value < 0n || index.value >= BigInt(length)))
        fail(index, 'constant subscript outside the declared array');
    }
    function storageValue(binding, type, offset, node) {
      used.add(binding);
      const vector = vectorTypes.get(type);
      const lane = (i) => ({ kind: 'index', binding, type: vector?.element ?? type, pos: node.pos,
        index: literal(node, 'u32', BigInt(offset + i)) });
      if (!vector) return lane(0);
      const values = Array.from({ length: vector.width }, (_, i) => lane(i));
      return { kind: 'vector', type, values, storageBinding: binding, pos: node.pos };
    }
    function castScalar(node, type, value) {
      if (value.type === type) return value;
      if (!scalars.has(value.type) && !abstract(value.type) && value.type !== 'bool')
        fail(node, 'scalar conversion requires a scalar operand');
      if (value.kind === 'literal') {
        if (type === 'bool') return literal(node, type, Boolean(value.value));
        if (type === 'f32') return literal(node, type, Number(value.value));
        if (value.type === 'f32' || value.type === 'abstract-float') {
          // Clamp to an integer representable in both the source and destination.
          const low = type === 'u32' ? 0 : -2147483648;
          const high = value.type === 'f32' ? (type === 'u32' ? 4294967040 : 2147483520) :
            (type === 'u32' ? 4294967295 : 2147483647);
          return literal(node, type, BigInt(Math.trunc(Math.min(high, Math.max(low, value.value)))));
        }
        if (abstract(value.type)) return convert(value, type);
        const bits = BigInt(value.value);
        return literal(node, type, type === 'i32' ? BigInt.asIntN(32, bits) : BigInt.asUintN(32, bits));
      }
      return { kind: 'cast', value, type, pos: node.pos };
    }
    function inferredVector(node, args) {
      const width = Number(node.name[3]);
      const elements = args.map(value => vectorTypes.get(value.type)?.element ?? value.type);
      if (elements.some(type => !abstract(type) && !scalars.has(type) && type !== 'bool'))
        fail(node, 'vectors require scalar or vector arguments');
      const concrete = new Set(elements.filter(type => !abstract(type)));
      if (concrete.size > 1) fail(node, 'vector arguments have incompatible concrete element types');
      const inferred = concrete.size ? [...concrete][0] :
        elements.includes('abstract-float') ? 'abstract-float' : 'abstract-int';
      return vector(node, vectorType(width, inferred), args);
    }
    function vector(node, type, args) {
      const { width, element } = vectorTypes.get(type);
      if (!args.length) args = [literal(node, element,
        element === 'bool' ? false : element === 'f32' ? 0 : 0n)];
      if (args.length === 1) {
        const value = args[0];
        if (value.type === type) return value;
        if (vectorTypes.get(value.type)?.width === width) {
          if (value.constantComponents) {
            const values = value.constantComponents.map(v => castScalar(node, element, v));
            return { kind: 'vector', type, values, constantComponents: values, pos: node.pos };
          }
          return { kind: 'vector-cast', type, value, pos: node.pos };
        }
      }
      let components = 0;
      const values = args.map(value => {
        const part = vectorTypes.get(value.type);
        if (part) {
          components += part.width;
          return convert(value, vectorType(part.width, element));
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
      if (arrayTypes.has(type)) return { kind: 'array', array: arrayTypes.get(type), type, values: [], pos: node.pos };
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
          if (ref?.kind === 'storage' && ref.binding.valueType) {
            return storageValue(ref.binding, ref.binding.valueType, 0, node);
          }
          if (ref?.kind === 'storage' && ref.binding.members)
            unsupported(node, 'whole storage structure values are unsupported');
          if (!ref || ref.kind === 'storage') fail(node, `unknown scalar or vector '${node.name}'`);
          return { ...ref, pos: node.pos };
        }
        case 'field': {
          const ref = node.base.kind === 'ref' && lookup(node.base.name);
          if (ref?.kind === 'storage' && ref.binding.members) {
            const field = ref.binding.members.get(node.member);
            if (!field) fail(node, 'unknown storage structure member');
            return storageValue(ref.binding, field.type, field.offset, node);
          }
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
          if (['ref', 'field'].includes(node.base.kind) && indices.length === 1 && base.storageBinding)
            return base.values[indices[0]];
          const resultType = indices.length === 1 ? type.element : vectorType(indices.length, type.element);
          if (base.constantComponents) {
            const values = indices.map(i => base.constantComponents[i]);
            return values.length === 1 ? values[0] : vector(node, resultType, values);
          }
          return { kind: 'field', base, indices, type: resultType, pos: node.pos };
        }
        case 'array': {
          const array = arrayType(node.array);
          if (node.args.length && node.args.length !== array.count) fail(node, 'array constructor count mismatch');
          const values = node.args.map(arg => convert(sub(arg), array.element));
          return { kind: 'array', type: array.type, array, values, pos: node.pos,
            constantArray: values.every(value => value.kind === 'literal' || value.constantComponents) };
        }
        case 'index': {
          const named = node.base.kind === 'field' ? node.base.base : node.base;
          if (named.kind === 'ref' && lookup(named.name)?.kind === 'storage') {
            const binding = storage(node.base);
            if (binding.valueType && !vectorTypes.has(binding.valueType)) fail(node, 'cannot subscript a scalar');
            const index = indexValue(node.index);
            checkIndex(index, binding.elementCount);
            return { kind: 'index', binding, index, type: binding.type, pos: node.pos };
          }
          const base = sub(node.base);
          const shape = vectorTypes.get(base.type);
          if (shape) {
            const index = indexValue(node.index);
            checkIndex(index, shape.width);
            if (index.kind === 'literal' && base.constantComponents) return base.constantComponents[Number(index.value)];
            const value = convert(base, defaultType(base.type));
            return { kind: 'vector-index', base: value, index, width: shape.width,
              type: vectorTypes.get(value.type).element, pos: node.pos };
          }
          const array = arrayTypes.get(base.type);
          if (!array) unsupported(node, 'only local array and storage subscripts are supported');
          const index = indexValue(node.index);
          checkIndex(index, array.symbolic ? undefined : array.count);
          if (base.kind === 'array' && index.kind === 'literal')
            return base.values[Number(index.value)] ?? zero(node, array.element);
          const temporary = ['local', 'global-variable', 'array-index'].includes(base.kind) ? undefined : nextLocal++;
          if (temporary !== undefined) temporaries.push({ id: temporary, type: array.type });
          return { kind: 'array-index', array, base, temporary, index, type: array.element, pos: node.pos };
        }
        case 'call': {
          if (node.name === 'workgroupBarrier' && !moduleNames.has(node.name) && !lookup(node.name)) {
            if (node.args.length || stage !== 'compute' || inGlobal()) fail(node, 'invalid workgroupBarrier call');
            if (resolvingFunctions.size || scopes.length !== 1 || possiblyExited)
              unsupported(node, 'barriers require a uniformly reached entry statement');
            return { kind: 'barrier', type: 'void', pos: node.pos };
          }
          const fn = helpers.get(node.name);
          if (fn && !lookup(node.name)) {
            if (inGlobal()) fail(node, 'user calls are not constant expressions');
            if (fn.inputs.length !== node.args.length) fail(node, 'wrong number of function arguments');
            const args = node.args.map(sub);
            const resolved = resolveFunction(fn, args);
            return { kind: 'function-call', id: resolved.id, type: resolved.resultType ?? 'void', pos: node.pos,
              args: args.filter((_, i) => fn.inputs[i].type.kind !== 'pointer-type').map((arg, i) => convert(arg, resolved.params[i].type)) };
          }
          const structure = structures.get(node.name);
          if (!lookup(node.name) && structure?.fields) return constructStructure(node, structure, node.args.map(sub));
          if (lookup(node.name) || moduleNames.has(node.name))
            unsupported(node, 'calling a user declaration is unsupported');
          if (/^vec[234]$/.test(node.name)) return inferredVector(node, node.args.map(sub));
          if (vectorTypes.has(node.name)) return vector(node, node.name, node.args.map(sub));
          if (node.name === 'arrayLength' && node.args.length === 1 && node.args[0].op === '&') {
            const binding = storage(node.args[0].value);
            if (binding.elementCount !== undefined) fail(node, 'arrayLength requires a runtime-sized array');
            return { kind: 'length', binding, type: 'u32', pos: node.pos };
          }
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
          if ((scalars.has(node.name) || node.name === 'bool') && node.args.length === 0) return zero(node, node.name);
          if ((scalars.has(node.name) || node.name === 'bool') && node.args.length === 1) {
            const type = node.name;
            const value = sub(node.args[0]);
            return castScalar(node, type, value);
          }
          unsupported(node, `unsupported function or constructor '${node.name}'`);
          break;
        }
        case 'unary': {
          const value = sub(node.value);
          if (node.op === '&') {
            if (value.kind !== 'global-variable') unsupported(node, 'expected a private or workgroup variable address');
            return { kind: 'pointer', type: 'pointer', base: value, pos: node.pos };
          }
          if (node.op === '*') {
            if (value.kind !== 'pointer') fail(node, 'cannot dereference a non-pointer');
            return value.base;
          }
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
          if (valueTypes.has(left.type) || arrayTypes.has(left.type)) fail(node, 'a binary operator cannot accept this composite type');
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
    function checkAssertion(node) {
      const value = expr(node.value);
      if (value.kind !== 'literal' || value.type !== 'bool' || !value.value)
        fail(node, 'const_assert requires a true constant boolean expression');
    }
    function block(statements, nested, inLoop = false) {
      if (nested) scopes.push(new Map());
      const result = statements.map((node) => {
        if (node.kind === 'const-assert') {
          checkAssertion(node);
          return { kind: 'alias' };
        }
        if (node.kind === 'call-statement') {
          const value = expr(node.value);
          if (value.kind !== 'function-call' && value.kind !== 'barrier') fail(node, 'expected a function call');
          return { kind: 'call-statement', value };
        }
        if (node.kind === 'phony') {
          const value = expr(node.value);
          if (value.type === 'void') fail(node, 'void calls have no value');
          return { kind: 'phony', value: convert(value, defaultType(value.type)) };
        }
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
          if (!resolvingFunctions.size) possiblyExited = true;
          const condition = convert(expr(node.condition), 'bool');
          return { kind: 'while', condition, body: block(node.body, true, true) };
        }
        if (node.kind === 'break' || node.kind === 'continue') {
          if (!inLoop) fail(node, `${node.kind} requires an enclosing loop`);
          return { kind: node.kind };
        }
        if (node.kind === 'return') {
          if (!resolvingFunctions.size) possiblyExited = true;
          if (Boolean(node.value) !== Boolean(returnType)) fail(node, 'return value does not match entry result');
          return node.value ? { kind: 'return', value: convert(expr(node.value), returnType) } :
            { kind: 'return' };
        }
        if (node.kind === 'local') {
          const scope = scopes.at(-1);
          if (scope.has(node.name)) fail(node, 'duplicate local declaration');
          let value = node.value && expr(node.value);
          if (value?.type === 'void') fail(node, 'void calls have no value');
          if (node.constant && value.kind !== 'literal' && !value.constantComponents && !value.constantArray)
            fail(node, 'const initializer must be a constant expression');
          if (value?.kind === 'pointer') {
            if (node.mutable) fail(node, 'a pointer is not storable');
            if (node.annotation && (node.annotation.kind !== 'pointer-type' || node.annotation.space !== value.base.space ||
                declaredType(node.annotation.pointee, node, value.base.space === 'workgroup') !== value.base.type))
              fail(node, 'incompatible pointer annotation');
            scope.set(node.name, value);
            return { kind: 'alias' };
          }
          const declared = node.annotation?.kind === 'array-type' ? arrayType(node.annotation).type : node.annotation;
          if (declared && !scalars.has(declared) && declared !== 'bool' &&
              node.annotation?.kind !== 'array-type' && !vectorTypes.has(declared) && !structures.get(declared)?.fields)
            fail(node, 'unsupported local variable type');
          const type = node.annotation?.kind === 'array-type' ? declared :
            structures.get(declared)?.id ?? declared ?? (node.constant ? value.type : defaultType(value.type));
          value = value ? convert(value, type) : zero(node, type);
          if (node.constant) {
            scope.set(node.name, value);
            return { kind: 'alias' };
          }
          const variable = { kind: 'local', id: nextLocal++, type, mutable: node.mutable };
          scope.set(node.name, variable);
          return { kind: 'declare', variable, value };
        }
        let base = node.target;
        while (base.kind === 'field' || base.kind === 'index') base = base.base;
        if (base.kind !== 'ref' && !(base.kind === 'unary' && base.op === '*')) fail(node, 'invalid assignment target');
        const target = expr(node.target);
        if (target.storageBinding) {
          if (target.storageBinding.access !== 'read_write') fail(node, 'assignment requires writable storage');
          // Save all components before writing any; the RHS may read the same binding.
          const variable = { kind: 'local', id: nextLocal++, type: target.type, mutable: false };
          const value = convert(expr(node.value), target.type);
          return [{ kind: 'declare', variable, value }, ...target.values.map((lane, i) => ({
            kind: 'assign', target: lane, value: { kind: 'field', base: variable, indices: [i], type: lane.type },
          }))];
        }
        let root = target;
        while (root.kind === 'array-index') root = root.base;
        if (
          target.kind === 'index'
            ? target.binding.access !== 'read_write'
            : target.kind === 'array-index' ? !root.mutable
            : target.kind === 'member' ? target.base.kind !== 'local' || !target.base.mutable
            : !['local', 'global-variable'].includes(target.kind) || !target.mutable
        )
          fail(node, 'assignment requires writable storage or a mutable variable');
        return { kind: 'assign', target, value: convert(expr(node.value), target.type) };
      });
      if (nested) scopes.pop();
      return result.flat();
    }
    if (entry === moduleScope) {
      for (const decl of globals.values()) globalValue(decl);
      attributeScope = true;
      for (const assertion of module.assertions) checkAssertion(assertion);
      for (const declaration of [...structures.values(), ...resources.values()]) {
        if (!declaration.countExpression) continue;
        const count = expr(declaration.countExpression);
        if (count.kind !== 'literal' || !integers.has(count.type) || count.value < 1n || count.value > 0xffffffffn)
          fail(count, 'storage array size must be a positive constant integer in range');
        declaration.elementCount = Number(count.value);
      }
      attributeScope = false;
      for (const decl of memory.values()) memoryValue(decl);
      for (const fn of helpers.values()) resolveFunction(fn);
      return;
    }
    let workgroupSize;
    if (entry.stage === 'compute') {
      attributeScope = true;
      const dimensions = entry.size.map(node => expr(node));
      attributeScope = false;
      if (dimensions.some(n => !integers.has(n.type))) fail(entry, 'workgroup size requires integers');
      const concreteTypes = new Set(dimensions.map(n => n.type).filter(t => !abstract(t)));
      if (concreteTypes.size > 1) fail(entry, 'workgroup size component types disagree');
      workgroupSize = dimensions.map(n => {
        if (n.kind !== 'literal') {
          if (specialize) fail(n, 'workgroup size must specialize to an integer');
          return 1;
        }
        const size = Number(n.value);
        if (size < 1 || size > 256) fail(n, 'workgroup size exceeds supported limits');
        return size;
      });
      while (workgroupSize.length < 3) workgroupSize.push(1);
      if (workgroupSize[2] > 64 || workgroupSize.reduce((a, b) => a * b, 1) > 256)
        fail(entry, 'workgroup size exceeds supported limits');
    }
    const body = block(entry.body, false);
    const shared = [...variables.values()].filter(v => v.space === 'workgroup');
    if (shared.reduce((bytes, v) => bytes + Math.ceil(v.bytes / 16) * 16, 0) > 16384)
      fail(entry, 'workgroup storage exceeds device limit');
    if (shared.length && !io.inputs.some(p => p.builtin === 'local_invocation_index'))
      io.inputs.push({ builtin: 'local_invocation_index', type: 'u32' });
    function returns(statements) {
      return statements.some(s => s.kind === 'return' ||
        (s.kind === 'if' && s.no && returns(s.yes) && returns(s.no)));
    }
    if (output && !returns(body)) fail(entry, 'all paths in a value-returning entry must return');
    if (stage !== 'compute' && used.size) unsupported(entry, 'graphics resource bindings are unsupported');
    const bindings = [...used].sort((a, b) => a.group - b.group || a.binding - b.binding);
    if (bindings.length > 30) unsupported(entry, 'Metal metadata requires a free buffer slot');
    return { name: entry.name, stage, output, referenced, valueTypes, functions, variables, arrayTypes, arrayTemporaries, outputs: io.outputs, resultType: io.resultType, resultStructure: io.resultStructure, workgroupSize, inputs: io.inputs, bindings, body };
  }
  resolveEntry(moduleScope, false);
  for (const entry of module.entries) resolved.push(resolveEntry(entry, false));
  if (!selection) {
    return { entries: resolved, overrides: module.declarations.filter(decl => decl.overridable).map(decl => ({
      name: decl.name, id: decl.id ?? null, type: declarationTypes.get(decl), hasDefault: decl.value !== null })) };
  }
  const selected = module.entries.find(e => e.name === selection.entryName && e.stage === selection.stage);
  if (!selected) fail(moduleScope, `${selection.stage} entry point '${selection.entryName}' does not exist`);
  for (const [key, number] of Object.entries(selection.constants ?? {})) {
    const decl = overrides.get(key);
    if (!decl) fail(selected, `unknown pipeline constant '${key}'`);
    const type = declarationTypes.get(decl);
    if (!Number.isFinite(number)) fail(decl, 'pipeline constants must be finite');
    const value = type === 'bool' ? Boolean(number) : type === 'f32' ? Math.fround(number) : BigInt(Math.trunc(number));
    specializedValues.set(decl, literal(decl, type, value));
  }
  const validated = resolved.find(entry => entry.name === selected.name);
  for (const decl of validated.referenced) {
    if (!decl.value && !specializedValues.has(decl)) fail(decl, `missing pipeline constant '${decl.id ?? decl.name}'`);
  }
  return validated.referenced.size ? resolveEntry(selected, true) : validated;
}

/** Validate the whole module and list what a pipeline can select. */
export function inspectWGSL(source) {
  const { entries, overrides } = resolveModule(source);
  return { entryPoints: entries.map(({ name, stage }) => ({ name, stage })), overrides };
}

/** Validate all stages and expose the entries available for pipeline selection. */
export function validateWGSLEntryPoints(source) {
  return inspectWGSL(source).entryPoints;
}

export function validateWGSL(source) {
  return validateWGSLEntryPoints(source).map(entry => entry.name);
}

export function resolveWGSL(source, entryName, stage = 'compute', constants) {
  return resolveModule(source, { entryName, stage, constants });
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
    bindings: ir.bindings.map(({ group, binding, access, type, elementCount, bufferType }, index) => ({
      group,
      binding,
      index,
      ...(bufferType && { bufferType }),
      ...(elementCount !== undefined && { minBindingSize: elementCount * (bufferType === 'uniform' ? 16 : 4) }),
      access,
      type,
    })),
  };
}
