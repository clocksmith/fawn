// What the generators of C-like source text share: names, statements and control flow. A subclass prints
// types, values, memory and effects.
import { usedVariables, waysOut } from './wgsl-lower-walk.js';
import { I32, elementOf } from './wgsl-type-system.js';

const INDENT = '  ';
const MIN_I32 = -2147483648;
const SMALLEST_NORMAL = 2 ** -126;
const MAX_ROUNDS = '4294967295u'; // for each of the two counters of a loop
const UNSAFE_IN_NAMES = /[^A-Za-z0-9_]/g;

// Statements that name a new variable, and the key that holds it.
const DECLARES = Object.freeze({ let: 'variable', var: 'variable', call: 'result', atomic: 'result' });

/** The part of a WGSL name every target accepts. Callers add a unique number, which also avoids keywords. */
function plainName(name) { return name.replace(UNSAFE_IN_NAMES, '') || 'v'; }

/** The shortest decimal text that reads back as this float, with a decimal point or exponent. */
function decimal(value) {
  if (Object.is(value, -0)) return '-0.0';
  const text = String(value);
  return /[.e]/.test(text) ? text : `${text}.0`;
}
function integer(value, type) {
  if (type !== I32) return `${value}u`;
  return value === MIN_I32 ? `(${MIN_I32 + 1} - 1)` : value < 0 ? `(${value})` : String(value);
}
const isSubnormal = value => value !== 0 && Math.abs(value) < SMALLEST_NORMAL;
const sameValues = list => list.every(item => Object.is(item, list[0]));

class TextOutput {
  constructor(program) {
    this.program = program;
    this.margin = '';
    this.lines = [];
    this.structures = new Map(); // Structure type -> name.
    this.definitions = []; // Lines that define types, in the order they are needed.
    this.early = new Set(); // Variables declared before the loop that sets them.
    this.returnText = 'return;'; // A return without a value. An entry point with outputs replaces it.
    this.result = null; // What the function being written returns, or null.
  }

  // === Lines ===
  write(text) { this.lines.push(this.margin + text); }
  open(text) {
    this.write(`${text} {`);
    this.margin += INDENT;
  }
  /** Lines that `action` writes, one level in, without adding them to the output. */
  takeLines(action) {
    const { lines, margin } = this;
    this.lines = [];
    this.margin = margin + INDENT;
    action();
    const taken = this.lines;
    this.lines = lines;
    this.margin = margin;
    return taken;
  }
  close(text = '}') {
    this.margin = this.margin.slice(INDENT.length);
    this.write(text);
  }

  // === Names ===
  nameOf({ name, id }) { return `${plainName(name)}_${id}`; }
  memberName({ name, index }) { return `${plainName(name)}_${index}`; }
  values(list) { return list.map(item => this.value(item)); }
  /** A value where no operator follows, without the parentheses of an operator. */
  bare(node) {
    const text = this.value(node);
    return node.kind === 'binary' && text.startsWith('(') ? text.slice(1, -1) : text;
  }

  // === Statements ===
  functionBody(body, result) {
    this.result = result;
    this.statements(body);
    this.result = null;
  }
  statements(list) { for (const item of list) this.statement(item); }
  statement(node) {
    switch (node.kind) {
      case 'let': this.declare(node.variable, this.bare(node.value)); return;
      case 'var': this.declare(node.variable, node.init ? this.bare(node.init) : this.zero(node.variable.type)); return;
      case 'store': this.store(node); return;
      case 'storeBytes': this.storeBytes(node); return;
      case 'call': this.call(node); return;
      case 'atomic': this.atomic(node); return;
      case 'textureStore': this.textureStore(node); return;
      case 'barrier': this.barrier(node.memory); return;
      case 'if': this.branches(node); return;
      case 'switch': this.choose(node); return;
      case 'loop': this.loop(node); return;
      case 'break': this.write('break;'); return;
      case 'continue': this.write('continue;'); return;
      case 'output': this.output(node); return;
      case 'discard': case 'kill': this.write(`${this.discardText};`); return;
      case 'return': this.write(node.value ? `return ${this.bare(node.value)};` : this.returnText); return;
      default: throw new Error(`no text for statement ${node.kind}`);
    }
  }
  declare(variable, text) {
    const name = this.nameOf(variable);
    this.write(
      this.early.has(variable.id)
        ? `${name} = ${text};`
        : `${this.declaration(variable.type, name)} = ${text};`
    );
  }
  call({ target, args, result }) {
    const text = this.callText(target, args);
    if (result) this.declare(result, text); else this.write(`${text};`);
  }

  // An else-if chain can be long, so it is walked with a loop.
  branches(node) {
    this.open(`if (${this.bare(node.condition)})`);
    this.statements(node.yes);
    let { no } = node;
    while (no.length) {
      const chained = no.length === 1 && no[0].kind === 'if';
      this.margin = this.margin.slice(INDENT.length);
      this.open(chained ? `} else if (${this.bare(no[0].condition)})` : '} else');
      this.statements(chained ? no[0].yes : no);
      no = chained ? no[0].no : [];
    }
    this.close();
  }
  choose({ selector, clauses }) {
    const type = elementOf(selector.type);
    this.open(`switch (${this.bare(selector)})`);
    for (const { values, isDefault, body } of clauses) {
      const labels = values.map(value => `case ${integer(type === I32 ? value | 0 : value >>> 0, type)}:`);
      if (isDefault) labels.push('default:');
      this.open(labels.join(' '));
      this.statements(body);
      if (!leaves(body)) this.write('break;');
      this.close();
    }
    this.close();
  }

  /**
   * C has no block that runs on `continue`. Most loops do not need one, or fit `for`. The others run the
   * continuing block at the top of every round but the first.
   */
  loop(node) {
    const { condition, body, continuing, breakIf, continues } = node;
    const test = condition ? this.bare(condition) : '';
    const update = continues && !breakIf && continuing.length < 2 ? this.updateText(continuing, body) : null;
    if (!continues || update !== null) {
      this.rounds(node, update === null ? `while (${test || 'true'})` : `for (; ${test}; ${update})`, () => {
        this.statements(body);
        if (update === null && !leaves(body)) this.nextRound(continuing, breakIf);
      });
      return;
    }
    this.declareEarly(body, usedVariables(continuing, breakIf));
    const first = `first_${this.program.nextId++}`;
    this.write(`bool ${first} = true;`);
    this.rounds(node, 'while (true)', () => {
      this.open(`if (!${first})`);
      this.nextRound(continuing, breakIf);
      this.close();
      this.write(`${first} = false;`);
      if (condition) this.write(`if (!${this.value(condition)}) { break; }`);
      this.statements(body);
    });
  }
  /**
   * Print a loop. One that may never end stops after almost 2^64 rounds, so that no compiler can call its behavior
   * undefined. A second loop around it holds the upper half of the count, because a 64-bit counter in the loop
   * itself makes small loops much slower. Stopping halfway changes nothing: the head only tests a condition.
   *
   * Nothing follows a loop that only a `return` leaves, so the way out through the count needs a return of its own.
   * Running into the end of a function that has a result is an error in HLSL and undefined in Metal's language.
   */
  rounds(node, head, printBody) {
    if (node.isBounded) {
      this.open(head);
      printBody();
      this.close();
      return;
    }
    const name = `rounds_${this.program.nextId++}`, outer = `outer_${name}`;
    this.open(`for (uint ${outer} = 0u; ${outer} != ${MAX_ROUNDS}; ${outer}++)`);
    this.write(`uint ${name} = 0u;`);
    this.open(head);
    this.write(`if (${name} == ${MAX_ROUNDS}) { break; }`);
    this.write(`${name}++;`);
    printBody();
    this.close();
    this.write(`if (${name} != ${MAX_ROUNDS}) { break; }`);
    this.close();
    if (!waysOut(node).breaks) this.write(this.result ? `return ${this.zero(this.result)};` : this.returnText);
  }
  nextRound(continuing, breakIf) {
    this.statements(continuing);
    if (breakIf) this.write(`if (${this.bare(breakIf)}) { break; }`);
  }
  /** The continuing block as the last part of a `for`, or null when it needs more than one plain store. */
  updateText([statement], body) {
    if (!statement) return '';
    if (statement.kind !== 'store') return null;
    const used = usedVariables([statement], null);
    return body.some(item => used.has(item[DECLARES[item.kind]]?.id)) ? null : this.storeText(statement);
  }
  // The continuing block can use variables of the body, which would be out of scope at the top.
  declareEarly(body, used) {
    for (const item of body) {
      const variable = item[DECLARES[item.kind]];
      if (!variable || !used.has(variable.id) || this.early.has(variable.id)) continue;
      this.early.add(variable.id);
      this.write(`${this.declaration(variable.type, this.nameOf(variable))};`);
    }
  }
}

/** Whether a statement list always ends by leaving it. */
function leaves(list) {
  const last = list[list.length - 1];
  return Boolean(last) && (last.kind === 'break' || last.kind === 'continue' || last.kind === 'return');
}

export { TextOutput, decimal, integer, isSubnormal, plainName, sameValues };
