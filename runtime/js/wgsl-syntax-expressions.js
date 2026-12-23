// Token access and the grammar of names, types and expressions.
import { WGSLError } from './wgsl-error.js';
import { TEMPLATE_END, TEMPLATE_START, tokenize } from './wgsl-lex.js';

const MAX_EXPRESSION_DEPTH = 512; // Protects the JavaScript call stack.
const RELATIONAL = new Set(['<', '>', '<=', '>=', '==', '!=']);

class ExpressionParser {
  constructor(source) {
    const { kinds, positions, texts } = tokenize(source);
    this.source = source;
    this.kinds = kinds;
    this.positions = positions;
    this.texts = texts;
    this.at = 0;
    this.blockDepth = 0;
    this.expressionDepth = 0;
  }

  // === Token access ===
  fail(position, message) { throw new WGSLError(this.source, position, message); }
  get kind() { return this.kinds[this.at]; }
  get pos() { return this.positions[this.at]; }
  unexpected(wanted) {
    const text = this.texts[this.at];
    this.fail(this.pos, `expected ${wanted}, found ${this.kind === 'end' ? text : `'${text}'`}`);
  }
  accept(kind) {
    if (this.kinds[this.at] !== kind) return false;
    this.at++;
    return true;
  }
  expect(kind) {
    if (this.kinds[this.at] !== kind) this.unexpected(kind === TEMPLATE_END ? "'>'" : `'${kind}'`);
    return this.positions[this.at++];
  }
  name(wanted = 'an identifier') {
    if (this.kinds[this.at] !== 'name') this.unexpected(wanted);
    return this.texts[this.at++];
  }
  // Context-dependent names may also be spelled like keywords.
  anyName(wanted) {
    const text = this.texts[this.at];
    if (this.kind !== 'name' && !/^[a-z]/.test(text)) this.unexpected(wanted);
    if (this.kind === 'int' || this.kind === 'float' || this.kind === 'end') this.unexpected(wanted);
    this.at++;
    return text;
  }

  // Comma-separated items with an optional trailing comma, up to and including `close`.
  list(close, item) {
    const items = [];
    while (this.kind !== close) {
      items.push(item.call(this));
      if (!this.accept(',')) break;
    }
    this.expect(close);
    return items;
  }

  // === Names and types ===
  typeSpecifier() {
    if (this.kind !== 'name') this.unexpected('a type');
    return this.identifier();
  }

  identifier() {
    const pos = this.pos;
    const name = this.name();
    let template = null;
    if (this.accept(TEMPLATE_START)) {
      template = this.nested(() => this.list(TEMPLATE_END, this.expression));
      if (!template.length) this.fail(pos, 'template lists must not be empty');
    }
    return { kind: 'name', pos, name, template };
  }

  // === Expressions ===
  nested(action) {
    if (++this.expressionDepth > MAX_EXPRESSION_DEPTH) this.fail(this.pos, 'expression nesting is too deep');
    const result = action();
    this.expressionDepth--;
    return result;
  }

  expression() {
    if (++this.expressionDepth > MAX_EXPRESSION_DEPTH) this.fail(this.pos, 'expression nesting is too deep');
    const first = this.unary();
    const operator = this.kind;
    const result = operator === '&' || operator === '|' || operator === '^' ?
      this.chain(first, operator, this.unary) : this.logical(first);
    this.expressionDepth--;
    return result;
  }

  // Bitwise and short-circuit operators associate only with themselves.
  chain(left, operator, operand) {
    while (this.kind === operator) {
      const pos = this.pos;
      this.at++;
      left = { kind: 'binary', pos, op: operator, left, right: operand.call(this) };
    }
    return left;
  }

  logical(first) {
    const left = this.relational(first);
    const operator = this.kind;
    if (operator !== '&&' && operator !== '||') return left;
    return this.chain(left, operator, this.relationalOperand);
  }

  relationalOperand() { return this.relational(this.unary()); }

  relational(first) {
    const left = this.shift(first);
    const op = this.kind;
    if (!RELATIONAL.has(op)) return left;
    const pos = this.pos;
    this.at++;
    return { kind: 'binary', pos, op, left, right: this.shift(this.unary()) };
  }

  shift(first) {
    const op = this.kind;
    if (op !== '<<' && op !== '>>') return this.additive(first);
    const pos = this.pos;
    this.at++;
    return { kind: 'binary', pos, op, left: first, right: this.unary() };
  }

  additive(first) {
    let left = this.multiplicative(first);
    while (this.kind === '+' || this.kind === '-' || this.kind === '--') {
      const { pos } = this;
      const op = this.takeOperator();
      left = { kind: 'binary', pos, op, left, right: this.multiplicative(this.unary()) };
    }
    return left;
  }

  multiplicative(first) {
    let left = first;
    while (this.kind === '*' || this.kind === '/' || this.kind === '%') {
      const { kind: op, pos } = this;
      this.at++;
      left = { kind: 'binary', pos, op, left, right: this.unary() };
    }
    return left;
  }

  // `--` is not a valid token inside an expression, so WGSL reads it as two minus signs there. Taking the
  // first one leaves the second in its place.
  takeOperator() {
    const { at, kind } = this;
    if (kind !== '--') {
      this.at++;
      return kind;
    }
    this.kinds[at] = this.texts[at] = '-';
    this.positions[at]++;
    return '-';
  }

  unary() {
    const { pos } = this;
    const op = this.kind === '--' ? '-' : this.kind;
    if (op !== '-' && op !== '!' && op !== '~' && op !== '*' && op !== '&') return this.postfix(this.primary());
    this.takeOperator();
    const value = this.nested(() => this.unary());
    return { kind: 'unary', pos, op, value };
  }

  primary() {
    const { kind, pos } = this;
    switch (kind) {
      case 'name': {
        const callee = this.identifier();
        if (this.kind !== '(') return callee;
        this.at++;
        return { kind: 'call', pos, callee, args: this.list(')', this.expression) };
      }
      case 'int': case 'float': return { kind, pos, text: this.texts[this.at++] };
      case 'true': case 'false':
        this.at++;
        return { kind: 'bool', pos, value: kind === 'true' };
      case '(': {
        this.at++;
        const value = this.expression();
        this.expect(')');
        return { kind: 'paren', pos, value };
      }
      default: return this.unexpected('an expression');
    }
  }

  postfix(value) {
    for (;;) {
      const pos = this.pos;
      if (this.accept('.')) {
        const namePos = this.pos;
        value = { kind: 'member', pos: namePos, base: value, name: this.name('a member name') };
      } else if (this.accept('[')) {
        value = { kind: 'index', pos, base: value, index: this.expression() };
        this.expect(']');
      } else return value;
    }
  }
}

export { ExpressionParser };
