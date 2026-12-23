// The grammar of attributes, variables, statements and blocks.
import { TEMPLATE_END, TEMPLATE_START } from './wgsl-lex.js';
import { ExpressionParser } from './wgsl-syntax-expressions.js';

const MAX_BLOCK_DEPTH = 127; // WGSL limit for nested brace-enclosed statements.
const MAX_ELSE_IF = 4096;
const COMPOUND = new Set(['+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);
const NO_ATTRIBUTES = Object.freeze([]);
// Number of arguments: [minimum, maximum]. A missing entry is an unknown attribute.
const ATTRIBUTE_ARGUMENTS = Object.freeze({
  align: [1, 1], binding: [1, 1], blend_src: [1, 1], builtin: [1, 1], const: [0, 0], diagnostic: [2, 2],
  group: [1, 1], id: [1, 1], interpolate: [1, 2], invariant: [0, 0], location: [1, 1], must_use: [0, 0],
  size: [1, 1], subgroup_size: [1, 1], workgroup_size: [1, 3], vertex: [0, 0], fragment: [0, 0], compute: [0, 0],
});
const NAME_ARGUMENTS = new Set(['builtin', 'interpolate']);

class StatementParser extends ExpressionParser {
  // === Attributes and declarations that modules and functions share ===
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

  assertion(attributes) {
    const pos = this.expect('const_assert');
    if (attributes.length) this.fail(attributes[0].pos, 'const_assert takes no attributes');
    return { kind: 'const_assert', pos, condition: this.expression() };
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
      if (this.kind === 'var' || this.kind === 'let' || this.kind === 'const')
        this.unexpected('an assignment or a call');
      update = this.updatingStatement(this.kind, this.pos);
    }
    this.expect(')');
    return { kind: 'for', pos, attributes, initializer, condition, update, body: this.block(this.attributes()) };
  }
}

export { StatementParser };
