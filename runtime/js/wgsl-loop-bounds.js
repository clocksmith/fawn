// Tells whether a lowered loop must end. Metal and Direct3D compilers may assume that every loop does and then
// remove code around one that does not, bounds checks included. Generators for them count the rounds of the others.
import { I32, U32 } from './wgsl-type-system.js';

const RANGE = new Map([[I32, { min: -2147483648, max: 2147483647 }], [U32, { min: 0, max: 4294967295 }]]);
const NEGATED = Object.freeze({ '<': '>=', '<=': '>', '>': '<=', '>=': '<', '==': '!=', '!=': '==' });
const MIRRORED = Object.freeze({ '<': '>', '<=': '>=', '>': '<', '>=': '<=', '!=': '!=' });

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

/** Whether `counter op limit` must become false when each round adds `step`. */
function runsOut(op, limit, step, { min, max }) {
  const known = limit.kind === 'const' ? limit.value : null;
  if (Math.abs(step) === 1) { // The counter takes every value, so one that fails is enough.
    if (op === '<' || op === '>') return true; // The largest or smallest value always fails.
    return known !== null && (op === '!=' || (op === '<=' ? known < max : known > min));
  }
  if (known === null || step === 0) return false;
  // The counter must not jump over the values that fail.
  if (op === '<' || op === '<=') return step > 0 && known + step <= max;
  return (op === '>' || op === '>=') && step < 0 && known + step >= min;
}

function endsLoop(list) {
  const last = list[list.length - 1];
  return last?.kind === 'break' || last?.kind === 'return';
}

/** The conditions that every round needs to go on, each with whether it is negated. */
function conditions({ condition, body, breakIf }) {
  const found = [];
  if (condition) found.push([condition, false]);
  if (breakIf) found.push([breakIf, true]);
  const first = body.find(item => item.kind !== 'let');
  if (first?.kind === 'if' && endsLoop(first.yes)) found.push([first.condition, true]);
  return found;
}

/** `start` is the number of the first write inside the loop; see `emit` in wgsl-lower-memory.js. */
function mustEnd(loop, start) {
  return conditions(loop).some(([test, negated]) => {
    let node = test, isNegated = negated;
    while (node.kind === 'unary' && node.op === '!') { node = node.value; isNegated = !isNegated; }
    if (node.kind !== 'binary' || !Object.hasOwn(NEGATED, node.op)) return false;
    const op = isNegated ? NEGATED[node.op] : node.op;
    const left = counterOf(node.left), counter = left ?? counterOf(node.right);
    if (!counter || op === '==' || counter.lastWrite < start || counter.earlierWrite >= start) return false;
    const step = stepOf(loop.continuing, counter) || (loop.continues ? 0 : stepOf(loop.body, counter));
    return runsOut(left ? op : MIRRORED[op], left ? node.right : node.left, step, RANGE.get(node.left.type));
  });
}

export { mustEnd };
