// Expression typing. Every result is a node { kind, type, stage, pos, ... } where `stage` says when its
// value is known. Const-expressions always collapse to { kind: 'const', value }, so no other node ever has
// an abstract type. Expressions of reference type stay references until `value` applies the load rule.
import { TypeChecker } from './wgsl-check-types.js';
import { convertValue, zeroValue } from './wgsl-const.js';
import { CONST, OVERRIDE, RUNTIME, checkIndex, checkPartialBinary, evaluate } from './wgsl-fold.js';
import { floatLiteral, integerLiteral } from './wgsl-literals.js';
import {
  ABSTRACT_INT, BOOL, F16, I32, U32, concretize, conversionRank, elementOf, isBoolValue, isIntegerValue,
  isMatrix, isNumericValue, isScalar, isVector, matrixOf, pointerTo, referenceTo, swizzleOf, vectorOf,
  withElement,
} from './wgsl-type-system.js';

const SWIZZLE = /^(?:[xyzw]{1,4}|[rgba]{1,4})$/;
const COMPONENTS = Object.freeze({ x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 });
const COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const NOT_EVALUATED = Symbol('evaluation error in a skipped operand');

/** The element type both operands convert to, or null. */
function commonElement(a, b) {
  if (conversionRank(a, b) !== Infinity) return b;
  return conversionRank(b, a) !== Infinity ? a : null;
}

function stageOf(nodes) {
  let stage = CONST;
  for (const node of nodes) if (node.stage > stage) stage = node.stage;
  return stage;
}

class ExpressionChecker extends TypeChecker {
  // === Building nodes ===
  constant(type, value, pos) { return { kind: 'const', type, value, stage: CONST, pos }; }

  // Evaluation errors do not count inside an operand that a short circuit skips.
  evaluationFail = (message, pos) => {
    if (this.unevaluated) throw NOT_EVALUATED;
    this.fail(pos, message);
  };

  /** Finish a node from its operands, folding it when all of them are constant. */
  finish(node, operands) {
    node.stage = stageOf(operands);
    if (node.stage !== CONST) return node;
    try {
      return this.constant(node.type, evaluate(node, null, this.evaluationFail), node.pos);
    } catch (error) {
      if (error !== NOT_EVALUATED) throw error;
      return this.constant(node.type, zeroValue(node.type), node.pos);
    }
  }

  /** Run a check that may report an evaluation error, unless the operand is skipped. */
  check(pos, action) {
    if (!this.unevaluated) action(message => this.fail(pos, message));
  }

  /** Apply an automatic conversion, or fail. `what` names the target for the message. */
  convert(node, type, what = 'use') {
    if (node.type === type) return node;
    if (conversionRank(node.type, type) === Infinity) {
      this.fail(node.pos, `cannot ${what} a value of type ${node.type.name} as ${type.name}`);
    }
    let value;
    try {
      value = convertValue(node.value, node.type, type, message => this.evaluationFail(message, node.pos));
    } catch (error) {
      if (error !== NOT_EVALUATED) throw error;
      value = zeroValue(type);
    }
    return this.constant(type, value, node.pos);
  }
  concrete(node) { return node.type.abstract ? this.convert(node, concretize(node.type)) : node; }

  load(node) {
    const { type, pos } = node;
    if (type.kind === 'reference') {
      if (!type.store.constructible) this.fail(pos, `a value of type ${type.store.name} cannot be read as a whole`);
      return { kind: 'load', type: type.store, stage: RUNTIME, pos, value: node };
    }
    if (type.kind === 'swizzle') return { kind: 'load', type: type.value, stage: RUNTIME, pos, value: node };
    return node;
  }
  value(syntax) { return this.load(this.expression(syntax)); }

  /** A value of one required type. */
  valueOf(syntax, type, what) { return this.convert(this.value(syntax), type, what); }

  // An i32 or u32 const-expression, as a number.
  constantInteger(syntax, what) {
    const node = this.value(syntax);
    if (node.stage !== CONST) this.fail(syntax.pos, `${what} must be a const-expression`);
    if (!isScalar(node.type) || !node.type.integer) this.fail(syntax.pos, `${what} must be i32 or u32`);
    return this.concreteInteger(node).value;
  }
  concreteInteger(node) { return node.type === ABSTRACT_INT ? this.convert(node, I32) : node; }

  // === Dispatch ===
  expression(syntax) {
    switch (syntax.kind) {
      case 'name': return this.nameExpression(syntax);
      case 'int': case 'float': return this.literal(syntax);
      case 'bool': return this.constant(BOOL, syntax.value, syntax.pos);
      case 'paren': return this.expression(syntax.value);
      case 'unary': return this.unary(syntax);
      case 'binary': return this.binary(syntax);
      case 'member': return this.member(syntax);
      case 'index': return this.index(syntax);
      case 'call': {
        const result = this.call(syntax);
        if (!result.type) this.fail(syntax.pos, `'${syntax.callee.name}' does not return a value`);
        return result;
      }
      default: return this.fail(syntax.pos, 'unexpected expression');
    }
  }

  literal({ kind, text, pos }) {
    const read = kind === 'int' ? integerLiteral : floatLiteral;
    const { type, value } = read(text, message => this.fail(pos, message));
    if (type === F16) this.requireExtension('f16', pos, 'an f16 literal');
    return this.constant(type, value, pos);
  }

  nameExpression(syntax) {
    const { name, pos } = syntax;
    const declaration = this.resolve(name, pos);
    if (!declaration || syntax.template) {
      if (this.isTypeName(syntax)) this.fail(pos, `'${name}' is a type, not a value`);
      if (declaration) this.fail(pos, `'${name}' does not take a template list`);
      if (Object.hasOwn(this.builtins, name)) this.fail(pos, `built-in function '${name}' must be called`);
      this.fail(pos, `unresolved name '${name}'`);
    }
    switch (declaration.kind) {
      case 'const': return this.constant(declaration.type, declaration.value, pos);
      case 'override': return { kind: 'override', type: declaration.type, stage: OVERRIDE, pos, declaration };
      case 'let': case 'param':
        // A handle is only a name for its variable, so a `let` of one stands for that variable.
        if (declaration.alias) return { ...declaration.alias, pos };
        return { kind: 'value', type: declaration.type, stage: RUNTIME, pos, variable: declaration };
      case 'var': {
        const { space, type, access } = declaration;
        if (space === 'handle') return { kind: 'handle', type, stage: RUNTIME, pos, variable: declaration };
        return { kind: 'var', type: referenceTo(space, type, access), stage: RUNTIME, pos, variable: declaration };
      }
      case 'fn': return this.fail(pos, `function '${name}' must be called`);
      default: return this.fail(pos, `'${name}' is a type, not a value`);
    }
  }

  // === Operators ===
  unary(syntax) {
    const { op, pos } = syntax;
    if (op === '&') return this.addressOf(this.expression(syntax.value), pos);
    const value = this.value(syntax.value);
    const { type } = value;
    if (op === '*') {
      if (type.kind !== 'pointer') this.fail(pos, `cannot dereference ${type.name}`);
      return this.dereference(value, pos);
    }
    const allowed =
      op === '!'
        ? isBoolValue(type)
        : op === '~'
        ? isIntegerValue(type)
        : isNumericValue(type) && type.signed;
    if (!allowed) this.fail(pos, `operator '${op}' cannot be applied to ${type.name}`);
    return this.finish({ kind: 'unary', op, type, pos, value }, [value]);
  }

  addressOf(reference, pos) {
    const { type } = reference;
    if (type.kind !== 'reference') {
      const what = type.kind === 'texture' || type.kind === 'sampler' ? 'a texture or sampler' : 'a value';
      this.fail(pos, `cannot take the address of ${what}`);
    }
    if (reference.component) this.fail(pos, 'cannot take the address of a vector component');
    if (reference.kind === 'deref') return reference.pointer;
    return { kind: 'address', type: pointerTo(type.space, type.store, type.access), stage: RUNTIME, pos, reference };
  }

  dereference(pointer, pos) {
    if (pointer.kind === 'address') return pointer.reference;
    const { space, store, access } = pointer.type;
    return { kind: 'deref', type: referenceTo(space, store, access), stage: RUNTIME, pos, pointer };
  }

  // Long operator chains lean left, so walk that side with a loop instead of recursion.
  binary(syntax) {
    const chain = [];
    let first = syntax;
    for (; first.kind === 'binary'; first = first.left) chain.push(first);
    let left = this.value(first);
    while (chain.length) {
      const { op, pos, right } = chain.pop();
      const skipped =
        left.stage === CONST &&
        ((op === '&&' && left.value === false) || (op === '||' && left.value === true));
      if (skipped) this.unevaluated++;
      const operand = this.value(right);
      if (skipped) this.unevaluated--;
      left = this.operation(op, left, operand, pos);
    }
    return left;
  }

  /** Type `left op right`; compound assignment uses it too. */
  operation(op, left, right, pos) {
    const reject = () =>
      this.fail(pos, `operator '${op}' cannot be applied to ${left.type.name} and ${right.type.name}`);
    if (op === '&&' || op === '||') {
      if (left.type !== BOOL || right.type !== BOOL) reject();
      return this.finish({ kind: 'binary', op, type: BOOL, pos, left, right }, [left, right]);
    }
    if (op === '<<' || op === '>>') return this.shift(op, left, right, pos, reject);
    const matrix = isMatrix(left.type) || isMatrix(right.type);
    if (
      !matrix &&
      ((!isScalar(left.type) && !isVector(left.type)) || (!isScalar(right.type) && !isVector(right.type)))
    )
      reject();
    if (matrix && (!elementOf(left.type)?.numeric || !elementOf(right.type)?.numeric)) reject();
    const element = commonElement(elementOf(left.type), elementOf(right.type));
    if (!element) reject();
    const type = this.operationType(op, left.type, right.type, element);
    if (!type) reject();
    const a = this.convert(left, withElement(left.type, element));
    const b = this.convert(right, withElement(right.type, element));
    if (b.stage === CONST && a.stage !== CONST) this.check(pos, fail => checkPartialBinary(op, element, b.value, fail));
    return this.finish({ kind: 'binary', op, type, pos, left: a, right: b }, [a, b]);
  }

  /** Result type of an operator over operands that share the element type, or null when undefined. */
  operationType(op, left, right, element) {
    const sameShape =
      left.kind === right.kind &&
      left.width === right.width &&
      left.columns === right.columns &&
      left.rows === right.rows;
    if (COMPARISONS.has(op)) {
      if (!sameShape || isMatrix(left) || (element === BOOL && op !== '==' && op !== '!=')) return null;
      return withElement(left, BOOL);
    }
    if (!ARITHMETIC.has(op)) {
      if (!sameShape || isMatrix(left) || !(element.integer || (element === BOOL && op !== '^'))) return null;
      return withElement(left, element);
    }
    if (!element.numeric) return null;
    if (isMatrix(left) || isMatrix(right)) {
      if (op === '+' || op === '-') return sameShape ? withElement(left, element) : null;
      return op === '*' ? this.productType(left, right, element) : null;
    }
    if (sameShape || isScalar(right)) return withElement(left, element);
    return isScalar(left) ? withElement(right, element) : null;
  }

  productType(left, right, element) {
    if (isScalar(left)) return withElement(right, element);
    if (isScalar(right)) return withElement(left, element);
    if (isVector(right)) return left.columns === right.width ? vectorOf(element, left.rows) : null;
    if (isVector(left)) return left.width === right.rows ? vectorOf(element, right.columns) : null;
    return left.columns === right.rows ? matrixOf(element, right.columns, left.rows) : null;
  }

  shift(op, value, amount, pos, reject) {
    if (!isIntegerValue(value.type) || !isIntegerValue(amount.type)) reject();
    if (value.type.kind !== amount.type.kind || value.type.width !== amount.type.width) reject();
    if (elementOf(amount.type) === I32) reject();
    const right = this.convert(amount, withElement(amount.type, U32));
    const left = right.stage === CONST ? value : this.concrete(value);
    if (right.stage === CONST && left.stage !== CONST) {
      this.check(pos, fail => checkPartialBinary(op, elementOf(left.type), right.value, fail));
    }
    return this.finish({ kind: 'binary', op, type: left.type, pos, left, right }, [left, right]);
  }

  // === Members, swizzles and elements ===
  // A pointer to a composite can be used in place of a reference to it.
  accessBase(syntax) {
    const base = this.expression(syntax);
    return base.type.kind === 'pointer' ? this.dereference(base, base.pos) : base;
  }

  member(syntax) {
    const base = this.accessBase(syntax.base);
    const { type, pos } = { type: base.type, pos: syntax.pos };
    const store = type.kind === 'reference' ? type.store : type.kind === 'swizzle' ? type.value : type;
    if (store.kind === 'struct') {
      const member = store.byName.get(syntax.name);
      if (!member) this.fail(pos, `${store.name} has no member '${syntax.name}'`);
      const node = { kind: 'member', pos, base, index: member.index };
      if (type.kind === 'reference') {
        node.type = referenceTo(type.space, member.type, type.access);
        node.stage = RUNTIME;
        return node;
      }
      node.type = member.type;
      return this.finish(node, [base]);
    }
    if (store.kind !== 'vector') this.fail(pos, `${store.name} has no member '${syntax.name}'`);
    return this.swizzle(base, store, syntax.name, pos);
  }

  swizzle(base, vector, letters, pos) {
    if (!SWIZZLE.test(letters)) this.fail(pos, `'${letters}' is not a vector swizzle`);
    const indices = [...letters].map(letter => COMPONENTS[letter]);
    if (indices.some(i => i >= vector.width)) this.fail(pos, `'${letters}' reads past the end of ${vector.name}`);
    const { type } = base;
    if (type.kind === 'swizzle') return this.swizzleReference(base.base, indices.map(i => base.indices[i]), pos);
    if (type.kind === 'reference' && (indices.length === 1 || type.access === 'read_write')) {
      return this.swizzleReference(base, indices, pos);
    }
    const value = this.load(base);
    if (indices.length === 1) {
      return this.finish(
        { kind: 'index', type: vector.element, pos, base: value, index: this.constant(U32, indices[0], pos) },
        [value]
      );
    }
    return this.finish(
      { kind: 'swizzle', type: vectorOf(vector.element, indices.length), pos, base: value, indices },
      [value]
    );
  }

  // One component is an ordinary reference; several form a swizzle view that can be read or assigned.
  swizzleReference(base, indices, pos) {
    if (indices.length === 1) return this.componentReference(base, this.constant(U32, indices[0], pos), pos);
    return { kind: 'swizzle', type: swizzleOf(base.type, indices.length), stage: RUNTIME, pos, base, indices };
  }
  componentReference(base, index, pos) {
    const { space, store, access } = base.type;
    return {
      kind: 'index',
      type: referenceTo(space, store.element, access),
      stage: RUNTIME,
      pos,
      base,
      index,
      component: true,
    };
  }

  index(syntax) {
    let base = this.accessBase(syntax.base);
    const { pos } = syntax;
    const { unevaluated } = this;
    let index = this.value(syntax.index);
    if (index.type !== I32 && index.type !== U32 && index.type !== ABSTRACT_INT) {
      this.fail(syntax.index.pos, `an index must be i32 or u32, not ${index.type.name}`);
    }
    index = this.concreteInteger(index);
    this.unevaluated = unevaluated;
    const { type } = base;
    const store = type.kind === 'reference' ? type.store : type.kind === 'swizzle' ? type.value : type;
    if (store.kind !== 'vector' && store.kind !== 'matrix' && store.kind !== 'array') {
      this.fail(pos, `${store.name} cannot be indexed`);
    }
    const count = store.width ?? store.columns ?? store.count;
    if (index.stage === CONST) this.check(syntax.index.pos, fail => checkIndex(index.value, count, fail));
    if (type.kind === 'swizzle') return this.swizzleElement(base, index, pos);
    const element = store.kind === 'matrix' ? store.column : store.element;
    if (type.kind === 'reference') {
      if (store.kind === 'vector') return this.componentReference(base, index, pos);
      return { kind: 'index', type: referenceTo(type.space, element, type.access), stage: RUNTIME, pos, base, index };
    }
    if (index.stage !== CONST && base.type.abstract) {
      base = this.concrete(base);
      return this.finish({ kind: 'index', type: concretize(element), pos, base, index }, [base, index]);
    }
    return this.finish({ kind: 'index', type: element, pos, base, index }, [base, index]);
  }

  // Element of a swizzle view: look the index up in the view's list of components.
  swizzleElement(view, index, pos) {
    if (index.stage === CONST) {
      return this.componentReference(view.base, this.constant(U32, view.indices[index.value] ?? 0, pos), pos);
    }
    const table = this.constant(vectorOf(U32, view.indices.length), view.indices, pos);
    return this.componentReference(
      view.base,
      this.finish({ kind: 'index', type: U32, pos, base: table, index }, [table, index]),
      pos
    );
  }
}

export { ExpressionChecker, commonElement };
