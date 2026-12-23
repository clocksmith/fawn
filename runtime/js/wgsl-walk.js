// Visits every node of a typed function in evaluation order. Children come before their parent.
function visitExpression(node, visit) {
  if (!node) return;
  switch (node.kind) {
    case 'unary': case 'convert': case 'splat': case 'bitcast': case 'load': visitExpression(node.value, visit); break;
    case 'binary': {
      // Operator chains lean left; walk that side with a loop.
      const chain = [];
      for (; node.kind === 'binary'; node = node.left) chain.push(node);
      visitExpression(node, visit);
      while (chain.length) {
        node = chain.pop();
        visitExpression(node.right, visit);
        visit(node);
      }
      return;
    }
    case 'member': case 'swizzle': visitExpression(node.base, visit); break;
    case 'index': visitExpression(node.base, visit); visitExpression(node.index, visit); break;
    case 'address': visitExpression(node.reference, visit); break;
    case 'deref': visitExpression(node.pointer, visit); break;
    case 'construct': case 'builtin': case 'call': for (const arg of node.args) visitExpression(arg, visit); break;
    default: // const, override, value, var, handle, current
  }
  visit(node);
}

function visitStatement(node, visit) {
  if (!node) return;
  switch (node.kind) {
    case 'block':
      for (const item of node.body) visitStatement(item, visit);
      for (const item of node.unreachable) visitStatement(item, visit);
      return;
    case 'var': visitExpression(node.init, visit); break;
    case 'let': case 'phony': case 'return': visitExpression(node.value, visit); break;
    case 'assign': visitExpression(node.target, visit); visitExpression(node.value, visit); break;
    case 'compound': visitExpression(node.target, visit); visitExpression(node.operation, visit); break;
    case 'call': visitExpression(node.call, visit); return;
    case 'if':
      for (let at = node; at; at = at.no) {
        if (at.kind !== 'if') { visitStatement(at, visit); break; }
        visitExpression(at.condition, visit);
        visit(at);
        visitStatement(at.yes, visit);
      }
      return;
    case 'switch':
      visitExpression(node.selector, visit);
      visit(node);
      for (const clause of node.clauses) visitStatement(clause.body, visit);
      return;
    case 'loop':
      visit(node);
      visitStatement(node.body, visit);
      visitStatement(node.continuing, visit);
      visitExpression(node.breakIf, visit);
      return;
    case 'for':
      visitStatement(node.init, visit);
      visitExpression(node.condition, visit);
      visit(node);
      visitStatement(node.body, visit);
      visitStatement(node.update, visit);
      return;
    default: // break, continue, discard
  }
  visit(node);
}

function visitFunction(declaration, visit) { visitStatement(declaration.body, visit); }

export { visitExpression, visitFunction };
