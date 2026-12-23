// Finds the variables that lowered statements use.

// Keys that hold child expressions, by node kind.
const CHILDREN = Object.freeze({
  unary: ['value'],
  binary: ['left', 'right'],
  convert: ['value'],
  splat: ['value'],
  bitcast: ['value'],
  extract: ['value'],
  component: ['value', 'index'],
  swizzle: ['value'],
  uniformRow: ['index'],
  loadBytes: ['offset'],
});

function visitExpression(node, found) {
  if (!node) return;
  switch (node.kind) {
    case 'temp': found.add(node.id); return;
    case 'load': visitPath(node.path, found); return;
    case 'reference': found.add(node.root.id); return;
    case 'construct': case 'native': case 'invoke': for (const arg of node.args) visitExpression(arg, found); return;
    case 'texture': for (const arg of Object.values(node.args)) if (arg?.kind) visitExpression(arg, found); return;
    default: for (const key of CHILDREN[node.kind] ?? []) visitExpression(node[key], found);
  }
}
function visitPath({ root, steps }, found) {
  found.add(root.id);
  for (const { index } of steps) if (typeof index !== 'number') visitExpression(index, found);
}

function visitStatement(node, found) {
  switch (node.kind) {
    case 'let': case 'output': case 'return': visitExpression(node.value, found); return;
    case 'var': visitExpression(node.init, found); return;
    case 'store': visitPath(node.path, found); visitExpression(node.value, found); return;
    case 'storeBytes': visitExpression(node.offset, found); visitExpression(node.value, found); return;
    case 'call': for (const arg of node.args) visitExpression(arg, found); return;
    case 'atomic':
      visitPath(node.path, found);
      visitExpression(node.offset, found);
      for (const arg of node.args) visitExpression(arg, found);
      return;
    case 'textureStore': for (const arg of Object.values(node.args)) visitExpression(arg, found); return;
    case 'if': visitExpression(node.condition, found); visitList(node.yes, found); visitList(node.no, found); return;
    case 'switch':
      visitExpression(node.selector, found);
      for (const { body } of node.clauses) visitList(body, found);
      return;
    case 'loop':
      visitExpression(node.condition, found); visitExpression(node.breakIf, found);
      visitList(node.body, found); visitList(node.continuing, found);
      return;
    default:
  }
}
function visitList(list, found) { for (const item of list) visitStatement(item, found); }

/** Ids of the temporaries and variables used by some statements and one more expression, which may be null. */
function usedVariables(statements, expression) {
  const found = new Set();
  visitList(statements, found);
  visitExpression(expression, found);
  return found;
}

export { usedVariables };
