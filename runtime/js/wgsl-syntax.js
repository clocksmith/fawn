// WGSL grammar. Produces a syntax tree of plain objects; every node keeps its source offset.
import { WGSLError } from './wgsl-error.js';
import { TEMPLATE_END, TEMPLATE_START, tokenize } from './wgsl-lex.js';

const MAX_BLOCK_DEPTH = 127; // WGSL limit for nested brace-enclosed statements.
const MAX_EXPRESSION_DEPTH = 512; // Protects the JavaScript call stack.
const MAX_ELSE_IF = 4096;

const RELATIONAL = new Set(['<', '>', '<=', '>=', '==', '!=']);
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const NO_ATTRIBUTES = Object.freeze([]);

// Number of arguments: [minimum, maximum]. A missing entry is an unknown attribute.
const ATTRIBUTE_ARGUMENTS = Object.freeze({
  align: [1, 1], binding: [1, 1], blend_src: [1, 1], builtin: [1, 1], const: [0, 0], diagnostic: [2, 2],
  group: [1, 1], id: [1, 1], interpolate: [1, 2], invariant: [0, 0], location: [1, 1], must_use: [0, 0],
  size: [1, 1], subgroup_size: [1, 1], workgroup_size: [1, 3], vertex: [0, 0], fragment: [0, 0], compute: [0, 0],
});
const NAME_ARGUMENTS = new Set(['builtin', 'interpolate']);

class Parser {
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

  // === Module ===
  module() {
    const directives = [];
    while (this.kind === 'enable' || this.kind === 'requires' || this.kind === 'diagnostic') {
      directives.push(this.directive());
    }
    const declarations = [];
    while (this.kind !== 'end') {
      if (this.accept(';')) continue;
      declarations.push(this.declaration());
    }
    return { directives, declarations };
  }

  directive() {
    const { kind, pos } = this;
    this.at++;
    if (kind === 'diagnostic') {
      const control = this.diagnosticControl();
      this.expect(';');
      return { kind, pos, ...control };
    }
    const names = [];
    do {
      if (this.kind === ';' && names.length) break;
      names.push({ pos: this.pos, name: this.anyName('an extension name') });
    } while (this.accept(','));
    this.expect(';');
    return { kind, pos, names };
  }

  diagnosticControl() {
    this.expect('(');
    const severityPos = this.pos;
    const severity = this.anyName('a severity');
    this.expect(',');
    const rulePos = this.pos;
    let rule = this.anyName('a diagnostic rule');
    if (this.accept('.')) rule += '.' + this.anyName('a diagnostic rule');
    this.accept(',');
    this.expect(')');
    return { severity, severityPos, rule, rulePos };
  }

  attributes() {
    if (this.kind !== '@') return NO_ATTRIBUTES;
    const list = [];
    while (this.kind === '@') {
      const pos = this.pos;
      this.at++;
      const name = this.anyName('an attribute name');
      if (!Object.hasOwn(ATTRIBUTE_ARGUMENTS, name)) this.fail(pos, `unknown attribute '@${name}'`);
      if (name === 'diagnostic') {
        list.push({ name, pos, args: [], ...this.diagnosticControl() });
        continue;
      }
      const [minimum, maximum] = ATTRIBUTE_ARGUMENTS[name];
      let args = [];
      if (maximum > 0) {
        this.expect('(');
        args = this.list(')', NAME_ARGUMENTS.has(name) ? this.nameArgument : this.expression);
      }
      if (args.length < minimum || args.length > maximum) {
        this.fail(pos, `@${name} takes ${minimum === maximum ? minimum : `${minimum} to ${maximum}`} arguments`);
      }
      list.push({ name, pos, args });
    }
    return list;
  }

  nameArgument() { return { pos: this.pos, name: this.anyName('a name') }; }

  declaration() {
    const attributes = this.attributes();
    const { kind, pos } = this;
    let result;
    switch (kind) {
      case 'fn': return this.functionDeclaration(attributes);
      case 'struct': return this.structure(attributes);
      case 'alias':
        this.at++;
        result = { kind, pos, namePos: this.pos, name: this.name(), attributes };
        this.expect('=');
        result.type = this.typeSpecifier();
        break;
      case 'var': result = this.variable(attributes); break;
      case 'const': case 'override': result = this.valueDeclaration(attributes); break;
      case 'const_assert': result = this.assertion(attributes); break;
      case 'enable': case 'requires': case 'diagnostic':
        return this.fail(pos, `'${kind}' directives must come before all declarations`);
      default: return this.unexpected('a declaration');
    }
    this.expect(';');
    return result;
  }

  assertion(attributes) {
    const pos = this.expect('const_assert');
    if (attributes.length) this.fail(attributes[0].pos, 'const_assert takes no attributes');
    return { kind: 'const_assert', pos, condition: this.expression() };
  }

  structure(attributes) {
    const pos = this.expect('struct');
    const namePos = this.pos;
    const name = this.name();
    this.expect('{');
    if (this.kind === '}') this.fail(this.pos, 'structures must have at least one member');
    const members = this.list('}', () => {
      const memberAttributes = this.attributes();
      const memberPos = this.pos;
      const memberName = this.name('a member name');
      this.expect(':');
      return { pos: memberPos, name: memberName, attributes: memberAttributes, type: this.typeSpecifier() };
    });
    return { kind: 'struct', pos, namePos, name, attributes, members };
  }

  functionDeclaration(attributes) {
    const pos = this.expect('fn');
    const namePos = this.pos;
    const name = this.name();
    this.expect('(');
    const params = this.list(')', () => {
      const parameterAttributes = this.attributes();
      const parameterPos = this.pos;
      const parameterName = this.name('a parameter name');
      this.expect(':');
      return { pos: parameterPos, name: parameterName, attributes: parameterAttributes, type: this.typeSpecifier() };
    });
    let result = null;
    if (this.accept('->')) {
      const resultAttributes = this.attributes();
      result = { pos: this.pos, attributes: resultAttributes, type: this.typeSpecifier() };
    }
    const body = this.block(this.attributes());
    return { kind: 'fn', pos, namePos, name, attributes, params, result, body };
  }

  variable(attributes) {
    const pos = this.expect('var');
    const template = this.accept(TEMPLATE_START) ? this.list(TEMPLATE_END, this.expression) : null;
    const namePos = this.pos;
    const name = this.name();
    const type = this.accept(':') ? this.typeSpecifier() : null;
    const value = this.accept('=') ? this.expression() : null;
    return { kind: 'var', pos, namePos, name, attributes, template, type, value };
  }

  valueDeclaration(attributes) {
    const { kind, pos } = this;
    this.at++;
    const namePos = this.pos;
    const name = this.name();
    const type = this.accept(':') ? this.typeSpecifier() : null;
    let value = null;
    if (kind !== 'override') this.expect('=');
    if (kind !== 'override' || this.accept('=')) value = this.expression();
    return { kind, pos, namePos, name, attributes, type, value };
  }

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

  // === Statements ===
  block(attributes) {
    const pos = this.expect('{');
    if (++this.blockDepth > MAX_BLOCK_DEPTH) this.fail(pos, 'statement nesting exceeds the WGSL limit');
    const body = [];
    while (this.kind !== '}') {
      if (this.kind === 'end') this.unexpected("'}'");
      const statement = this.statement();
      if (statement) body.push(statement);
    }
    const end = this.expect('}');
    this.blockDepth--;
    return { kind: 'block', pos, attributes, body, end };
  }

  statement() {
    if (this.accept(';')) return null;
    const attributes = this.attributes();
    const { kind, pos } = this;
    switch (kind) {
      case '{': return this.block(attributes);
      case 'if': return this.ifStatement(attributes);
      case 'switch': return this.switchStatement(attributes);
      case 'loop': return this.loopStatement(attributes);
      case 'for': return this.forStatement(attributes);
      case 'while': {
        this.at++;
        const condition = this.expression();
        return { kind, pos, attributes, condition, body: this.block(this.attributes()) };
      }
      default:
    }
    if (attributes.length) this.fail(attributes[0].pos, 'this statement takes no attributes');
    let result;
    switch (kind) {
      case 'return':
        this.at++;
        result = { kind, pos, value: this.kind === ';' ? null : this.expression() };
        break;
      case 'break':
        this.at++;
        if (this.kind === 'if') this.fail(this.pos, "'break if' must end a continuing block");
        result = { kind, pos };
        break;
      case 'continue': case 'discard':
        this.at++;
        result = { kind, pos };
        break;
      case 'const_assert': result = this.assertion(NO_ATTRIBUTES); break;
      default: result = this.simpleStatement();
    }
    this.expect(';');
    return result;
  }

  // Declarations, assignments and calls; also usable in a for header.
  simpleStatement() {
    const { kind, pos } = this;
    if (kind === 'var') return this.variable(NO_ATTRIBUTES);
    if (kind === 'let' || kind === 'const') return this.valueDeclaration(NO_ATTRIBUTES);
    return this.updatingStatement(kind, pos);
  }

  updatingStatement(kind, pos) {
    if (kind === '_') {
      this.at++;
      this.expect('=');
      return { kind: 'phony', pos, value: this.expression() };
    }
    if (kind !== 'name' && kind !== '(' && kind !== '*' && kind !== '&') this.unexpected('a statement');
    const target = this.unary();
    const operatorPos = this.pos;
    const operator = this.kind;
    if (operator === '=') {
      this.at++;
      return { kind: 'assign', pos: operatorPos, target, value: this.expression() };
    }
    if (COMPOUND.has(operator)) {
      this.at++;
      return { kind: 'compound', pos: operatorPos, op: operator.slice(0, -1), target, value: this.expression() };
    }
    if (operator === '++' || operator === '--') {
      this.at++;
      return { kind: 'step', pos: operatorPos, op: operator[0], target };
    }
    if (target.kind !== 'call') this.unexpected('an assignment or a function call');
    return { kind: 'call', pos, call: target };
  }

  ifStatement(attributes) {
    const pos = this.expect('if');
    const condition = this.expression();
    const result = { kind: 'if', pos, attributes, condition, yes: this.block(this.attributes()), no: null };
    let last = result;
    let count = 0;
    while (this.accept('else')) {
      if (this.kind !== 'if') {
        last.no = this.block(this.attributes());
        break;
      }
      if (++count > MAX_ELSE_IF) this.fail(this.pos, 'too many else-if clauses');
      const elsePos = this.expect('if');
      const next = { kind: 'if', pos: elsePos, attributes: NO_ATTRIBUTES, condition: this.expression(),
        yes: this.block(this.attributes()), no: null };
      last.no = next;
      last = next;
    }
    return result;
  }

  switchStatement(attributes) {
    const pos = this.expect('switch');
    const selector = this.expression();
    const bodyAttributes = this.attributes();
    this.expect('{');
    if (++this.blockDepth > MAX_BLOCK_DEPTH) this.fail(pos, 'statement nesting exceeds the WGSL limit');
    const clauses = [];
    while (!this.accept('}')) {
      const clausePos = this.pos;
      let selectors;
      if (this.accept('default')) selectors = [{ kind: 'default', pos: clausePos }];
      else {
        this.expect('case');
        selectors = [];
        do {
          if (selectors.length && (this.kind === ':' || this.kind === '{' || this.kind === '@')) break;
          const selectorPos = this.pos;
          selectors.push(this.accept('default') ? { kind: 'default', pos: selectorPos } : this.expression());
        } while (this.accept(','));
      }
      this.accept(':');
      clauses.push({ pos: clausePos, selectors, body: this.block(this.attributes()) });
    }
    this.blockDepth--;
    if (!clauses.length) this.fail(pos, 'a switch needs at least one clause');
    return { kind: 'switch', pos, attributes, bodyAttributes, selector, clauses };
  }

  loopStatement(attributes) {
    const pos = this.expect('loop');
    const bodyAttributes = this.attributes();
    const open = this.expect('{');
    if (++this.blockDepth > MAX_BLOCK_DEPTH) this.fail(open, 'statement nesting exceeds the WGSL limit');
    const body = [];
    let continuing = null;
    while (this.kind !== '}') {
      if (this.kind === 'continuing') {
        continuing = this.continuing();
        break;
      }
      if (this.kind === 'end') this.unexpected("'}'");
      const statement = this.statement();
      if (statement) body.push(statement);
    }
    this.expect('}');
    this.blockDepth--;
    return { kind: 'loop', pos, attributes, bodyAttributes, body, continuing };
  }

  continuing() {
    const pos = this.expect('continuing');
    const attributes = this.attributes();
    this.expect('{');
    if (++this.blockDepth > MAX_BLOCK_DEPTH) this.fail(pos, 'statement nesting exceeds the WGSL limit');
    const body = [];
    let breakIf = null;
    while (this.kind !== '}') {
      if (this.kind === 'end') this.unexpected("'}'");
      if (this.kind === 'break' && this.kinds[this.at + 1] === 'if') {
        const breakPos = this.pos;
        this.at += 2;
        breakIf = { pos: breakPos, condition: this.expression() };
        this.expect(';');
        break;
      }
      const statement = this.statement();
      if (statement) body.push(statement);
    }
    this.expect('}');
    this.blockDepth--;
    return { pos, attributes, body, breakIf };
  }

  forStatement(attributes) {
    const pos = this.expect('for');
    this.expect('(');
    const initializer = this.kind === ';' ? null : this.simpleStatement();
    this.expect(';');
    const condition = this.kind === ';' ? null : this.expression();
    this.expect(';');
    let update = null;
    if (this.kind !== ')') {
      if (this.kind === 'var' || this.kind === 'let' || this.kind === 'const') this.unexpected('an assignment or a call');
      update = this.updatingStatement(this.kind, this.pos);
    }
    this.expect(')');
    return { kind: 'for', pos, attributes, initializer, condition, update, body: this.block(this.attributes()) };
  }
}

function parseWGSL(source) {
  return new Parser(source).module();
}

export { parseWGSL };
