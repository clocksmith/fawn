// Lowering of expressions. WGSL evaluates operands from left to right; the result here is a pure tree, and
// anything with an effect has already been emitted as a statement.
import { OVERRIDE, RUNTIME, checkPartialBinary, checkPartialBuiltin } from './wgsl-fold.js';
import { BUILTIN_LOWERING } from './wgsl-lower-builtins.js';
import {
  MemoryLowering, binary, constant, construct, extract, isConst, native, raw, splat, u32, unary,
} from './wgsl-lower-memory.js';
import { BOOL, F16, F32, I32, U32, elementOf } from './wgsl-type-system.js';

const LONG_CHAIN = 32; // Operators after which a chain is cut, so generators never nest deeply.
const SHIFT_MASK = 31;
// Float ranges that truncate to a value inside the integer type.
const INTEGER_RANGE = new Map([
  [F32, new Map([[I32, [-2147483648, 2147483520]], [U32, [0, 4294967040]]])],
  [F16, new Map([[I32, [-65504, 65504]], [U32, [0, 65504]]])],
]);

const isZero = value => value === 0;
const scalars = value => (Array.isArray(value) ? value : [value]);

class ExpressionLowering extends MemoryLowering {
  constructor(program) {
    super(program);
    this.values = new Map(); // let or param -> lowered value, or path for one kept in memory or a pointer
    this.current = null; // Old value of a compound assignment.
    this.calls = new Set(); // Lowered functions this one calls.
  }

  /** Lower several operands in order. Each is a value, a pointer's path or a handle's variable. */
  list(nodes) {
    const values = [];
    for (const node of nodes) {
      const at = this.out.length;
      const value = this.argument(node);
      if (this.out.length > at) this.spill(values, at);
      values.push(value);
    }
    return values;
  }
  argument(node) {
    const { kind } = node.type;
    if (kind === 'pointer') return this.pointer(node);
    return kind === 'texture' || kind === 'sampler' ? this.handle(node) : this.expression(node);
  }
  handle(node) {
    return node.kind === 'handle' ? this.program.global(node.variable) : this.values.get(node.variable);
  }

  expression(node) {
    if (node.stage !== RUNTIME) return constant(node.type, this.program.evaluate(node));
    switch (node.kind) {
      case 'value': {
        const value = this.values.get(node.variable);
        return value.steps ? this.load(value) : value;
      }
      case 'load': return this.loadNode(node);
      case 'current': return this.current;
      case 'unary': return unary(node.op, this.expression(node.value));
      case 'binary': return this.binaryChain(node);
      case 'convert': return this.convert(node.type, this.expression(node.value));
      case 'splat': return splat(node.type, this.expression(node.value));
      case 'construct': return construct(node.type, this.list(node.args));
      case 'bitcast': return raw('bitcast', node.type, this.expression(node.value));
      case 'member': return extract(node.type, this.expression(node.base), node.index);
      case 'swizzle': return this.swizzle(node.type, this.expression(node.base), node.indices);
      case 'index': return this.index(node);
      case 'builtin': return this.builtin(node);
      case 'call': return this.call(node);
      default: throw new Error(`cannot lower ${node.kind}`);
    }
  }

  swizzle(type, value, indices) {
    if (isConst(value)) return constant(type, indices.map(i => value.value[i]));
    return { kind: 'swizzle', type, value, indices, reads: value.reads };
  }

  // === Memory ===
  loadNode({ value: reference, type }) {
    if (reference.kind !== 'swizzle') return this.load(this.path(reference));
    return this.swizzle(type, this.load(this.path(reference.base)), reference.indices);
  }
  /** The path a reference expression names. */
  path(node) {
    switch (node.kind) {
      case 'var': {
        const { variable } = node;
        return this.values.get(variable) ?? this.rootPath(this.program.global(variable));
      }
      case 'deref': return this.pointer(node.pointer);
      case 'member': return this.member(this.path(node.base), node.index);
      case 'index': return this.indexed(this.path(node.base), node);
      default: throw new Error(`cannot lower a reference ${node.kind}`);
    }
  }
  pointer(node) {
    return node.kind === 'address' ? this.path(node.reference) : this.values.get(node.variable);
  }
  indexed(path, node) {
    const at = this.out.length;
    const index = this.expression(node.index);
    return this.element(this.out.length > at ? this.spillPath(path, at) : path, index,
      node.index.stage === RUNTIME ? undefined : node.index.pos);
  }

  index(node) {
    const { base, index, type } = node;
    if (index.stage !== RUNTIME) {
      const value = this.expression(base);
      const count = base.type.width ?? base.type.columns ?? base.type.count;
      return extract(type, value, this.bounded(this.expression(index), count, null, index.pos).value);
    }
    if (base.type.kind !== 'vector') return this.load(this.indexed(this.addressable(base), node));
    const [value, at] = this.list([base, index]);
    const bounded = this.bounded(at, base.type.width);
    if (isConst(bounded)) return extract(type, value, bounded.value);
    return { kind: 'component', type, value, index: bounded, reads: value.reads || bounded.reads };
  }
  // Arrays and matrices can only be indexed dynamically in memory, so a value moves into a variable.
  addressable(node) {
    const existing = this.memoryOf(node);
    if (existing) return existing;
    const value = this.expression(node);
    return this.rootPath(isConst(value) ? this.program.constantRoot(value.type, value.value) :
      this.variable(value.type, value));
  }
  memoryOf(node) {
    if (node.stage !== RUNTIME) return null;
    if (node.kind === 'load') return this.path(node.value);
    if (node.kind === 'value') {
      const value = this.values.get(node.variable);
      return value.steps ? value : null;
    }
    if (node.kind !== 'member' && node.kind !== 'index') return null;
    const base = this.memoryOf(node.base);
    if (!base || base.type.kind === 'vector') return null;
    return node.kind === 'member' ? this.member(base, node.index) : this.indexed(base, node);
  }

  // === Operators ===
  // Chains lean left and can be very long, so they are walked with a loop.
  binaryChain(node) {
    const chain = [];
    let first = node;
    for (; first.kind === 'binary' && first.stage === RUNTIME; first = first.left) chain.push(first);
    let left = this.expression(first);
    for (let length = 1; chain.length; length++) {
      const { op, type, right: operand, pos } = chain.pop();
      if (op === '&&' || op === '||') left = this.logical(op, left, operand);
      else {
        const at = this.out.length;
        const right = this.expression(operand);
        if (this.out.length > at && left.reads) left = this.spillAt(left, at);
        if (operand.stage === OVERRIDE) {
          checkPartialBinary(op, elementOf(left.type), right.value, message => this.fail(pos, message));
        }
        left = this.operation(op, type, left, right);
      }
      if (length % LONG_CHAIN === 0 && chain.length) left = this.hoist(left);
    }
    return left;
  }

  logical(op, left, operand) {
    const stop = op === '||';
    if (isConst(left)) return left.value === stop ? left : this.expression(operand);
    let right;
    const statements = this.nested(() => { right = this.expression(operand); });
    if (!statements.length) return binary(op, BOOL, left, right);
    // The right side has effects, so it only runs when the left side does not decide.
    const result = this.rootPath(this.variable(BOOL, left, 'both'));
    const condition = this.hoist(this.load(result));
    this.emit({ kind: 'if', condition: stop ? unary('!', condition) : condition, no: [],
      yes: [...statements, ...this.nested(() => this.store(result, right))] });
    return this.hoist(this.load(result));
  }

  operation(op, type, left, right) {
    const element = elementOf(left.type);
    if (op === '<<' || op === '>>') {
      const masked = value => (Array.isArray(value) ? value.map(x => x & SHIFT_MASK) : value & SHIFT_MASK);
      const amount = isConst(right) ? constant(right.type, masked(right.value)) :
        binary('&', right.type, right, splat(right.type, u32(SHIFT_MASK)));
      return binary(op, type, left, amount);
    }
    if (op === '%' && element.float && this.target.missing.has('floatRemainder')) {
      return this.polyfill('floatRemainder', type, [splat(type, left), splat(type, right)]);
    }
    if ((op !== '/' && op !== '%') || !element.integer) return binary(op, type, left, right);
    const safe = isConst(right) && !scalars(right.value).some(x => isZero(x) || (element === I32 && x === -1));
    if (safe && (op === '/' || element === U32)) return binary(op, type, splat(type, left), splat(type, right));
    return this.polyfill(op === '/' ? 'divide' : 'remainder', type, [splat(type, left), splat(type, right)]);
  }

  /** Value conversion between numeric or bool types of one shape. */
  convert(type, value) {
    const from = elementOf(value.type), to = elementOf(type);
    if (from === to) return value;
    // A `let` can hold a constant. Converting it is a runtime operation, so overflow is not an error here.
    const converted = isConst(value) ? this.program.convertConstant(value, type) : undefined;
    if (converted !== undefined) return constant(type, converted);
    if (type.kind === 'matrix') {
      const whole = this.once(value);
      return construct(type, Array.from({ length: type.columns }, (_, i) =>
        raw('convert', type.column, extract(whole.type.column, whole, i))));
    }
    const all = number => splat(type, constant(to, number));
    if (from === BOOL) return native('select', type, [all(0), all(1), value]);
    if (to === BOOL) return binary('!=', type, value, splat(value.type, constant(from, 0)));
    if (from.float && to.integer) {
      const [low, high] = INTEGER_RANGE.get(from).get(to).map(limit => splat(value.type, constant(from, limit)));
      return raw('convert', type, native('min', value.type, [native('max', value.type, [value, low]), high]));
    }
    return raw('convert', type, value);
  }

  // === Calls ===
  /** Call a function written in WGSL that stands in for something the target lacks. It has no effects. */
  polyfill(name, type, args) {
    const target = this.program.polyfill(name, type);
    this.calls.add(target);
    return { kind: 'invoke', type: target.result, target, args, reads: args.some(arg => arg.reads) };
  }

  builtin(node) {
    const { name, args: nodes, type, builtin, pos } = node;
    const args = this.list(nodes);
    if (nodes.some(arg => arg.stage === OVERRIDE)) {
      const known = i => (nodes[i]?.stage !== RUNTIME && nodes[i] ? args[i].value : undefined);
      checkPartialBuiltin(name, nodes, known, message => this.fail(pos, message));
    }
    const lower = Object.hasOwn(BUILTIN_LOWERING, name) ? BUILTIN_LOWERING[name] : null;
    if (lower) return lower(this, args, type, node);
    if (this.target.missing.has(name)) return this.polyfill(name, args[0].type, args);
    const value = native(name, type, args);
    // The result depends on which invocations run it, so its place in the control flow is fixed.
    return builtin.subgroup ? this.hoist(value) : value;
  }

  call(node) {
    const { target, args: nodes, type } = node;
    const args = this.list(nodes).map(arg => (arg.steps ? this.stablePath(arg) : arg));
    const { lowered, values } = this.program.specialize(target, args);
    this.calls.add(lowered);
    const result = type ? this.temporary(type, target.name) : null;
    this.emit({ kind: 'call', target: lowered, args: values, result });
    return result;
  }
}

export { ExpressionLowering };
