// Alias analysis: a function must not reach one variable through two names when either access writes.
// Functions are analysed callees first, so each call can use the finished summary of its target.
import { visitFunction } from './wgsl-walk.js';

/** The variable or pointer parameter that a reference or pointer expression starts from. */
function rootOf(node) {
  for (;;) {
    switch (node.kind) {
      case 'var': return node.variable;
      case 'value': {
        const { variable } = node;
        if (variable.kind === 'param') return variable;
        node = variable.pointer;
        break;
      }
      case 'address': node = node.reference; break;
      case 'deref': node = node.pointer; break;
      default: node = node.base; // member, index or swizzle
    }
  }
}

/** Record what `declaration` reads and writes, and check each call it makes. */
function checkAliases(checker, declaration) {
  const reads = new Set(), writes = new Set(); // Module-scope variables and pointer parameters.
  const note = (set, root) => { if (root.kind === 'param' || root.space !== 'function') set.add(root); };
  visitFunction(declaration, node => {
    switch (node.kind) {
      case 'let':
        if (node.value.type.kind === 'pointer') node.variable.pointer = node.value;
        break;
      case 'load': note(reads, rootOf(node.value)); break;
      case 'assign': note(writes, rootOf(node.target)); break;
      case 'compound':
        note(reads, rootOf(node.target));
        note(writes, rootOf(node.target));
        break;
      case 'builtin': {
        const [first] = node.args;
        if (first?.type.kind !== 'pointer' || node.name === 'arrayLength') break;
        const root = rootOf(first);
        if (node.name !== 'atomicStore') note(reads, root);
        if (node.builtin.writes) note(writes, root);
        break;
      }
      case 'call': checkCall(checker, node, { reads, writes, note }); break;
      default:
    }
  });
  Object.assign(declaration, { reads, writes });
}

function checkCall(checker, { target, args, pos }, { reads, writes, note }) {
  const roots = new Map();
  args.forEach((arg, i) => {
    if (arg.type.kind !== 'pointer') return;
    const root = rootOf(arg);
    const param = target.params[i];
    const written = target.writes.has(param), read = target.reads.has(param);
    const other = roots.get(root);
    if (other && ((written && (other.read || other.written)) || (other.written && read))) {
      checker.fail(
        arg.pos ?? pos,
        `'${root.name}' is passed twice to '${target.name}', which writes through one of the pointers`
      );
    }
    roots.set(root, { written: written || other?.written, read: read || other?.read });
    if (root.kind !== 'param' && root.space !== 'function' &&
        ((written && (target.reads.has(root) || target.writes.has(root))) || (read && target.writes.has(root)))) {
      checker.fail(arg.pos ?? pos, `'${target.name}' accesses '${root.name}' both directly and through this pointer`);
    }
    if (read) note(reads, root);
    if (written) note(writes, root);
  });
  for (const root of target.reads) if (root.kind !== 'param') reads.add(root);
  for (const root of target.writes) if (root.kind !== 'param') writes.add(root);
}

export { checkAliases };
