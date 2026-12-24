// Tells whether a lowered loop must end. Metal and Direct3D compilers may assume that every loop does and then
// remove code around one that does not, bounds checks included. Generators for them count the rounds of the others.
import { constant, native } from './wgsl-lower-memory.js';
import { usedVariables, waysOut } from './wgsl-lower-walk.js';
import { I32, U32 } from './wgsl-type-system.js';

const RANGE = new Map([[I32, { min: -2147483648, max: 2147483647 }], [U32, { min: 0, max: 4294967295 }]]);
const NEGATED = Object.freeze({ '<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': '!=', '!=': '==' });
const MIRRORED = Object.freeze({ '<': '>', '<=': '>=', '>': '<', '>=': '<=', '==': '==', '!=': '!=' });

/** The local integer variable that an expression reads whole, or null. */
function counterOf(node) {
  if (node.kind !== 'load' || node.path.steps.length || node.path.root.space !== 'function') return null;
  return RANGE.has(node.type) ? node.path.root : null;
}

/** What one round adds to the counter, when a statement of `list` does nothing else. */
function stepOf(list, counter) {
  const store = list.findLast(item => item.kind === 'store' && item.path.root === counter);
  const { op, left, right } = store?.value ?? {};
  if (op === '+' && right.kind === 'const' && counterOf(left) === counter) return right.value;
  if (op === '+' && left.kind === 'const' && counterOf(right) === counter) return left.value;
  return op === '-' && right.kind === 'const' && counterOf(left) === counter ? -right.value : 0;
}

/**
 * Whether `counter op limit` becomes false at some point when each round adds `step`, which is not 0. The counter
 * wraps, so in the end it takes every value that differs from its start by a multiple of `gap`.
 *
 * With a larger gap it could jump over a limit near the end of the range, wrap, and never stop. An upward loop gets
 * such a limit lowered a little when the limit is always the same and `isOnlyExit` says that nothing else leaves the
 * loop: then that changes only loops that would not end. With another way out, a loop may still end after the
 * counter has wrapped, and a lower limit would stop it too early.
 */
function runsOut(test, side, op, step, isFixed, isOnlyExit) {
  const { type } = test[side], { min, max } = RANGE.get(type);
  const gap = (step & -step) >>> 0;
  if (gap === 1 && (op === '<' || op === '>')) return true; // The largest or smallest value always fails.
  const limit = test[side];
  if (!isFixed(limit)) return false;
  if (op === '!=') return gap === 1;
  const isUp = op === '<' || op === '<=';
  const last = isUp ? max - gap + (op === '<' ? 1 : 0) : min + gap - (op === '>' ? 1 : 0);
  if (limit.kind === 'const' && (isUp ? limit.value <= last : limit.value >= last)) return true;
  if (!isUp || step < 0 || !isOnlyExit()) return false;
  test[side] = limit.kind === 'const' ? constant(type, last) : native('min', type, [limit, constant(type, last)]);
  return true;
}

const BRANCHES = new Set(['if', 'switch', 'loop']);

/** Whether a branch always leaves the loop. With `continues`, a branch inside it could go on instead. */
function leavesLoop(list, continues) {
  const last = list[list.length - 1];
  if (last?.kind !== 'break' && last?.kind !== 'return') return false;
  return !continues || !list.some(item => BRANCHES.has(item.kind));
}

/** The conditions that every round needs to go on, each with whether it is negated. */
function conditions({ condition, body, breakIf, continues }) {
  const found = [];
  if (condition) found.push([condition, false]);
  if (breakIf) found.push([breakIf, true]);
  for (const item of body) {
    const leaves = item.kind === 'if' && leavesLoop(item.yes, continues);
    if (leaves) found.push([item.condition, true]);
    if (continues && item.kind !== 'let' && !(leaves && !item.no.length)) break; // The rest can be skipped.
  }
  return found;
}

/**
 * Split `a && b`, of which one must fail, into comparisons { test, op, isPart } that hold while the loop goes on.
 * `isPart` tells that the other half of such a pair can end the loop as well.
 */
function comparisons(list) {
  const found = [];
  while (list.length) {
    const [node, negated, isPart = false] = list.pop();
    const both = negated ? ['||', '|'] : ['&&', '&'];
    if (node.kind === 'unary' && node.op === '!') list.push([node.value, !negated, isPart]);
    else if (node.kind !== 'binary') continue;
    else if (both.includes(node.op)) list.push([node.left, negated, true], [node.right, negated, true]);
    else if (Object.hasOwn(NEGATED, node.op)) {
      found.push({ test: node, op: negated ? NEGATED[node.op] : node.op, isPart });
    }
  }
  return found;
}

/**
 * `start` has the numbers of the next temporary and the next write from before the loop; see `emit` in
 * wgsl-lower-memory.js. May lower the limit of the loop.
 */
function mustEnd(loop, start) {
  const isFixed = node => !node.reads && [...usedVariables([], node)].every(id => id < start.nextId);
  const isSingleExit = () => {
    const { breaks, returns } = waysOut(loop);
    return breaks + returns === 1;
  };
  const isCounter = ({ test, isPart }, op, side, other) => {
    const counter = counterOf(test[side]);
    if (!counter || counter.lastWrite < start.writes || counter.earlierWrite >= start.writes) return false;
    const step = stepOf(loop.continuing, counter) || (loop.continues ? 0 : stepOf(loop.body, counter));
    return step !== 0 && runsOut(test, other, op, step, isFixed, () => !isPart && isSingleExit());
  };
  return comparisons(conditions(loop)).some(item => item.op !== '==' &&
    (isCounter(item, item.op, 'left', 'right') || isCounter(item, MIRRORED[item.op], 'right', 'left')));
}

export { mustEnd };
