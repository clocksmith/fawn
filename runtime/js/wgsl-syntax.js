// WGSL grammar. Produces a syntax tree of plain objects; every node keeps its source offset.
import { StatementParser } from './wgsl-syntax-statements.js';

class Parser extends StatementParser {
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

}

function parseWGSL(source) {
  return new Parser(source).module();
}

export { parseWGSL };
