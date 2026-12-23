// Evaluation of typed expressions whose operands are all known. The checker folds const-expressions
// with it; pipeline creation folds override-expressions with it once the override values are known.
import { convertValue, evaluateBinary, evaluateUnary, narrowToF16 } from './wgsl-const.js';
import { bitcastValue, checkBitRange, evaluateBuiltin } from './wgsl-const-builtins.js';
import { ABSTRACT_INT, F16, F32, elementOf } from './wgsl-type-system.js';

const CONST = 0, OVERRIDE = 1, RUNTIME = 2;
const WORD_BITS = 32;
const MAX_SUBGROUP_INDEX = 127;
const EXPONENT_LIMIT = new Map([[F16, 16], [F32, 128]]);

const scalars = value => (Array.isArray(value) ? value : [value]);
const isZero = value => value === 0 || value === 0n;

/** The value of element `index`, or a failure when it is out of range. */
function elementAt(value, index, fail) {
  const at = Number(index);
  if (at < 0 || at >= value.length) fail(`index ${at} is out of range for ${value.length} elements`);
  return value[at];
}

function construct(type, args, values) {
  if (type.kind !== 'vector') return values;
  const result = [];
  args.forEach((arg, i) => { if (arg.type.kind === 'vector') result.push(...values[i]); else result.push(values[i]); });
  return result;
}

/**
 * Evaluate an expression. `override(declaration)` supplies override values and `fail(message, pos)` must
 * throw. Operands of a short-circuiting operator that are not reached are not evaluated.
 */
function evaluate(node, override, fail) {
  const at = message => fail(message, node.pos);
  const of = child => evaluate(child, override, fail);
  switch (node.kind) {
    case 'const': return node.value;
    case 'override': return override(node.declaration);
    case 'unary': return evaluateUnary(node.op, node.value.type, of(node.value));
    case 'binary': {
      const left = of(node.left);
      if (node.op === '&&' && !left) return false;
      if (node.op === '||' && left) return true;
      return evaluateBinary(node.op, node.left.type, node.right.type, left, of(node.right), at);
    }
    case 'convert': return convertValue(of(node.value), node.value.type, node.type, at);
    case 'splat': return new Array(node.type.width).fill(of(node.value));
    case 'construct': return construct(node.type, node.args, node.args.map(of));
    case 'bitcast': return bitcastValue(node.value.type, node.type, of(node.value), at);
    case 'member': return of(node.base)[node.index];
    case 'swizzle': {
      const base = of(node.base);
      return node.indices.map(i => base[i]);
    }
    case 'index': return elementAt(of(node.base), of(node.index), at);
    case 'builtin': return evaluateBuiltin(node.name, node.args.map(arg => arg.type), node.args.map(of), at);
    default: throw new Error(`cannot evaluate ${node.kind}`);
  }
}

// === Checks that apply when only some operands are known ===
// `known(i)` is the value of argument i, or undefined while it depends on runtime data.
const some = (value, test) => value !== undefined && scalars(value).some(test);
const pairs = (a, b, test) => a !== undefined && b !== undefined &&
  scalars(a).some((x, i) => test(x, Array.isArray(b) ? b[i] : b));

const PARTIAL = {
  clamp(known, args, fail) {
    if (pairs(known(1), known(2), (low, high) => low > high)) fail('clamp requires low <= high');
  },
  smoothstep(known, args, fail) {
    if (pairs(known(0), known(1), (low, high) => low === high)) fail('smoothstep edges must differ');
  },
  extractBits(known, args, fail) {
    if (known(1) !== undefined && known(2) !== undefined) checkBitRange(known(1), known(2), fail);
  },
  insertBits(known, args, fail) {
    if (known(2) !== undefined && known(3) !== undefined) checkBitRange(known(2), known(3), fail);
  },
  ldexp(known, args, fail) {
    const limit = EXPONENT_LIMIT.get(elementOf(args[0].type));
    if (some(known(1), exponent => exponent > limit)) fail('the ldexp exponent is too large');
  },
  pack2x16float(known, args, fail) { scalars(known(0) ?? 0).forEach(x => narrowToF16(x, fail)); },
  quantizeToF16(known, args, fail) { scalars(known(0) ?? 0).forEach(x => narrowToF16(x, fail)); },
};
for (const name of ['subgroupShuffle', 'subgroupShuffleXor', 'subgroupShuffleUp', 'subgroupShuffleDown']) {
  PARTIAL[name] = (known, args, fail) => {
    if (known(1) < 0 || known(1) > MAX_SUBGROUP_INDEX)
      fail(`the second argument of '${name}' must be from 0 to ${MAX_SUBGROUP_INDEX}`);
  };
}

function checkPartialBuiltin(name, args, known, fail) {
  if (Object.hasOwn(PARTIAL, name)) PARTIAL[name](known, args, fail);
}

/** Integer division by zero and oversized shifts are errors even when the left operand is unknown. */
function checkPartialBinary(op, element, right, fail) {
  if (right === undefined) return;
  if ((op === '/' || op === '%') && element.integer && some(right, isZero)) fail('division by zero');
  if ((op === '<<' || op === '>>') && element !== ABSTRACT_INT && some(right, bits => bits >= WORD_BITS)) {
    fail(`a shift must be smaller than the bit width of ${element.name}`);
  }
}

/** A constant index outside a known element count. `count` is null for a runtime-sized array. */
function checkIndex(index, count, fail) {
  if (index === undefined) return;
  const at = Number(index);
  if (at < 0 || (count !== null && at >= count))
    fail(`index ${at} is out of range${count === null ? '' : ` for ${count} elements`}`);
}

export { CONST, OVERRIDE, RUNTIME, checkIndex, checkPartialBinary, checkPartialBuiltin, evaluate };
