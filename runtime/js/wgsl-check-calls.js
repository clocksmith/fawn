// Typing of everything written as a call: user functions, built-in functions and value constructors.
import { ExpressionChecker, commonElement } from './wgsl-check-expressions.js';
import { zeroValue } from './wgsl-const.js';
import { CONST, RUNTIME, checkPartialBuiltin } from './wgsl-fold.js';
import { GENERATORS, UNIFORMITY_SCOPE } from './wgsl-names.js';
import {
  ABSTRACT_FLOAT, ABSTRACT_INT, U32, arrayOf, conversionRank, elementOf, isMatrix, isNumericValue, isScalar,
  isVector, matrixOf, vectorOf, withElement,
} from './wgsl-type-system.js';

const MAX_ARRAY_ARGUMENTS = 2047;
const OFFSET_MINIMUM = -8, OFFSET_MAXIMUM = 7;
const MAX_COMPONENT = 3;
const WORD_BYTES = 4;

class CallChecker extends ExpressionChecker {
  // === Calls ===
  /** A call to a user function, a constructor or a built-in. The result has a null type for no value. */
  call(syntax) {
    const { callee, pos } = syntax;
    const { name } = callee;
    const declaration = this.resolve(name, callee.pos);
    if (declaration?.kind === 'fn') {
      if (callee.template) this.fail(pos, `'${name}' does not take a template list`);
      return this.userCall(declaration, syntax);
    }
    if (declaration && declaration.kind !== 'alias' && declaration.kind !== 'struct') {
      this.fail(pos, `'${name}' is not a function`);
    }
    const type = this.typeOrNull(callee);
    if (type) return this.construct(type, this.values(syntax.args), pos);
    if (!declaration && GENERATORS.has(name))
      return this.constructInferred(GENERATORS.get(name), name, this.values(syntax.args), pos);
    if (!declaration && name === 'bitcast') return this.bitcast(callee, syntax);
    if (!declaration && Object.hasOwn(this.builtins, name)) {
      if (callee.template) this.fail(pos, `'${name}' does not take a template list`);
      return this.builtinCall(this.builtins[name], this.values(syntax.args), pos);
    }
    return this.fail(pos, `unresolved function '${name}'`);
  }
  values(list) { return list.map(item => this.value(item)); }

  userCall(target, syntax) {
    const { pos } = syntax;
    if (target.stage) this.fail(pos, `entry point '${target.name}' cannot be called`);
    if (syntax.args.length !== target.params.length) {
      this.fail(pos, `'${target.name}' takes ${target.params.length} arguments, not ${syntax.args.length}`);
    }
    if (!this.owner || this.owner.kind !== 'fn') this.fail(pos, 'functions can only be called from a function body');
    const args = syntax.args.map((item, i) => this.valueOf(item, target.params[i].type, `pass`));
    const node = { kind: 'call', type: target.result, stage: RUNTIME, pos, target, args };
    this.owner.calls.push(node);
    return node;
  }

  bitcast(callee, { args, pos }) {
    if (callee.template?.length !== 1) this.fail(pos, 'bitcast takes one template argument');
    if (args.length !== 1) this.fail(pos, 'bitcast takes one argument');
    const type = this.templateType(callee.template[0]);
    let value = this.value(args[0]);
    if (elementOf(value.type) === ABSTRACT_INT && elementOf(type) === U32 && value.type.kind === type.kind) {
      value = this.convert(value, withElement(value.type, U32));
    } else value = this.concrete(value);
    const from = value.type;
    const sameWords = type.size === from.size && type.size % WORD_BYTES === 0;
    if (!isNumericValue(type) || !isNumericValue(from) || (from !== type && !sameWords)) {
      this.fail(pos, `cannot bitcast ${from.name} to ${type.name}`);
    }
    if (from === type) return value;
    return this.finish({ kind: 'bitcast', type, pos, value }, [value]);
  }

  builtinCall(builtin, args, pos) {
    const { name } = builtin;
    const allConstant = args.every(arg => arg.stage === CONST);
    const match = builtin.resolve(args.map(arg => arg.type), allConstant);
    if (!match) this.fail(pos, `no form of '${name}' takes (${args.map(arg => arg.type.name).join(', ')})`);
    if (builtin.subgroup) this.requireExtension('subgroups', pos, `'${name}'`);
    const converted = args.map((arg, i) => this.convert(arg, match.params[i], 'pass'));
    const node = { kind: 'builtin', name, builtin, type: match.result, pos, args: converted, roles: match.roles };
    if (builtin.texture || builtin.constantArgument !== undefined) this.checkConstantArguments(node);
    if (!allConstant || !builtin.constant) {
      this.check(pos, fail => checkPartialBuiltin(name, converted,
        i => (converted[i].stage === CONST ? converted[i].value : undefined), fail));
    }
    if (builtin.constant) return this.finish(node, converted);
    node.stage = RUNTIME;
    this.useRuntimeBuiltin(node);
    return node;
  }

  /** Record what limits where a runtime built-in may be used. */
  useRuntimeBuiltin(node) {
    const { builtin, pos } = node;
    if (this.owner?.kind !== 'fn') this.fail(pos, `'${builtin.name}' can only be used in a function body`);
    if (builtin.stages) this.owner.requirements.push({ stages: builtin.stages, what: `'${builtin.name}'`, pos });
    if (builtin.derivative) node.severity = this.severity('derivative_uniformity');
    if (builtin.subgroup) node.severity = this.severity('subgroup_uniformity');
    if (builtin.barrier) node.severity = 'error'; // No diagnostic rule covers these.
    if (node.severity && node.severity !== 'off')
      this.uniformScopes.add(builtin.subgroup ? UNIFORMITY_SCOPE.SUBGROUP : UNIFORMITY_SCOPE.WHOLE);
    if (builtin.texture) this.owner.textureCalls.push(node);
  }

  // Texel offsets, gather components and subgroup lanes must be constants in a small range.
  checkConstantArguments({ name, builtin, args, roles }) {
    const range = (arg, low, high, what) => {
      if (arg.stage !== CONST) this.fail(arg.pos, `the ${what} of '${name}' must be a const-expression`);
      const values = Array.isArray(arg.value) ? arg.value : [arg.value];
      if (values.some(value => value < low || value > high))
        this.fail(arg.pos, `the ${what} of '${name}' must be from ${low} to ${high}`);
    };
    roles?.forEach((role, i) => {
      if (role === 'offset') range(args[i], OFFSET_MINIMUM, OFFSET_MAXIMUM, 'offset');
      if (role === 'component') range(args[i], 0, MAX_COMPONENT, 'component');
    });
    if (builtin.constantArgument !== undefined) range(args[builtin.constantArgument], 0, builtin.maximum, 'index');
  }

  // === Value constructors ===
  construct(type, args, pos) {
    if (!type.constructible) this.fail(pos, `${type.name} cannot be constructed`);
    if (!args.length) return this.constant(type, zeroValue(type), pos);
    switch (type.kind) {
      case 'scalar':
        if (args.length !== 1 || !isScalar(args[0].type)) this.badConstructor(type.name, args, pos);
        return this.conversion(type, args[0], pos);
      case 'vector': return this.constructVector(type.element, type.width, args, type.name, pos);
      case 'matrix': return this.constructMatrix(type.element, type.columns, type.rows, args, type.name, pos);
      case 'array': return this.constructMembers(type, new Array(type.count).fill(type.element), args, pos);
      default: return this.constructMembers(type, type.members.map(member => member.type), args, pos);
    }
  }
  badConstructor(name, args, pos) {
    this.fail(pos, `no constructor ${name} takes (${args.map(arg => arg.type.name).join(', ')})`);
  }

  constructInferred(generator, name, args, pos) {
    if (generator.kind === 'vector') {
      if (!args.length)
        return this.constant(
          vectorOf(ABSTRACT_INT, generator.width),
          new Array(generator.width).fill(0n),
          pos
        );
      return this.constructVector(null, generator.width, args, name, pos);
    }
    if (generator.kind === 'matrix' && args.length) {
      return this.constructMatrix(null, generator.columns, generator.rows, args, name, pos);
    }
    if (generator.kind === 'array' && args.length) return this.constructArray(args, pos);
    return this.fail(pos, `'${name}' needs a template list here`);
  }

  // An explicit scalar conversion such as f32(x), or the same per component.
  conversion(type, value, pos) {
    if (value.type === type) return value;
    return this.finish({ kind: 'convert', type, pos, value }, [value]);
  }

  constructVector(element, width, args, name, pos) {
    const [first] = args;
    if (args.some(arg => !isScalar(arg.type) && !isVector(arg.type))) this.badConstructor(name, args, pos);
    if (args.length === 1 && isScalar(first.type)) {
      const value = element ? this.convert(first, element) : first;
      return this.finish({ kind: 'splat', type: vectorOf(value.type, width), pos, value }, [value]);
    }
    if (args.length === 1 && first.type.width === width) {
      return this.conversion(vectorOf(element ?? first.type.element, width), first, pos);
    }
    const total = args.reduce((sum, arg) => sum + (arg.type.width ?? 1), 0);
    const target = element ?? this.sharedElement(args);
    if (total !== width || !target || args.length === 1) this.badConstructor(name, args, pos);
    const parts = args.map(arg => this.convert(arg, withElement(arg.type, target)));
    return this.finish({ kind: 'construct', type: vectorOf(target, width), pos, args: parts }, parts);
  }

  // The element type every argument converts to, or null.
  sharedElement(args) {
    return args.reduce(
      (element, arg) => element && commonElement(element, elementOf(arg.type)),
      elementOf(args[0].type)
    );
  }

  constructMatrix(element, columns, rows, args, name, pos) {
    const [first] = args;
    if (args.some(arg => !elementOf(arg.type)?.numeric)) this.badConstructor(name, args, pos);
    if (args.length === 1 && isMatrix(first.type) && first.type.columns === columns && first.type.rows === rows) {
      return this.conversion(matrixOf(element ?? first.type.element, columns, rows), first, pos);
    }
    const byColumn = args.length === columns && args.every(arg => isVector(arg.type) && arg.type.width === rows);
    const byElement = args.length === columns * rows && args.every(arg => isScalar(arg.type));
    let target = element ?? this.sharedElement(args);
    if (target === ABSTRACT_INT) target = ABSTRACT_FLOAT;
    if ((!byColumn && !byElement) || !target?.float) this.badConstructor(name, args, pos);
    const parts = args.map(arg => this.convert(arg, withElement(arg.type, target)));
    const vector = vectorOf(target, rows);
    const vectors = byColumn ? parts : Array.from({ length: columns }, (_, c) => {
      const list = parts.slice(c * rows, (c + 1) * rows);
      return this.finish({ kind: 'construct', type: vector, pos, args: list }, list);
    });
    return this.finish({ kind: 'construct', type: matrixOf(target, columns, rows), pos, args: vectors }, vectors);
  }

  constructArray(args, pos) {
    let type = args[0].type;
    for (const arg of args) {
      if (conversionRank(type, arg.type) !== Infinity) type = arg.type;
      else if (conversionRank(arg.type, type) === Infinity) this.badConstructor('array', args, pos);
    }
    if (!type.constructible) this.fail(pos, `${type.name} cannot be an array element`);
    return this.constructMembers(arrayOf(type, args.length), new Array(args.length).fill(type), args, pos);
  }

  constructMembers(type, types, args, pos) {
    if (args.length > MAX_ARRAY_ARGUMENTS && type.kind === 'array')
      this.fail(pos, 'an array constructor has too many arguments');
    if (args.length !== types.length) this.fail(pos, `${type.name} needs ${types.length} values, not ${args.length}`);
    const parts = args.map((arg, i) => this.convert(arg, types[i]));
    return this.finish({ kind: 'construct', type, pos, args: parts }, parts);
  }
}

export { CallChecker };
