// Statement checking. Produces typed statements { kind, pos, behavior, ... }. `behavior` is the WGSL
// behavior set: how control can leave the statement.
import { CallChecker } from './wgsl-check-calls.js';
import { CONST, RUNTIME } from './wgsl-fold.js';
import { DIAGNOSTIC_RULES, SEVERITIES } from './wgsl-names.js';
import { BOOL, I32, U32, concretize } from './wgsl-type-system.js';

const NEXT = 1, BREAK = 2, CONTINUE = 4, RETURN = 8;
const MAX_CASE_SELECTORS = 1023;
const FUNCTION_SPACE = 'function';

class StatementChecker extends CallChecker {
  // === Diagnostic filters ===
  checkControl({ severity, severityPos, rule, rulePos }) {
    if (!SEVERITIES.has(severity)) this.fail(severityPos, `unknown severity '${severity}'`);
    // Unknown rules are allowed; a plain name is probably a mistake, so say so.
    if (!DIAGNOSTIC_RULES.has(rule) && !rule.includes('.')) this.warn(rulePos, `unknown diagnostic rule '${rule}'`);
  }
  warn(pos, message, severity = 'warning') { this.messages.push({ type: severity, pos, message }); }

  /** Run `action` with the @diagnostic attributes of a statement, block or function applied. */
  filtered(attributes, action) {
    if (!attributes?.length) return action();
    const outer = this.filters;
    const seen = new Set();
    for (const attribute of attributes) {
      if (attribute.name !== 'diagnostic') this.fail(attribute.pos, `@${attribute.name} cannot be used here`);
      this.checkControl(attribute);
      if (seen.has(attribute.rule)) this.fail(attribute.pos, `diagnostic rule '${attribute.rule}' is filtered twice`);
      seen.add(attribute.rule);
      this.filters = { rule: attribute.rule, severity: attribute.severity, parent: this.filters };
    }
    const result = action();
    this.filters = outer;
    return result;
  }
  severity(rule) {
    for (let filter = this.filters; filter; filter = filter.parent) if (filter.rule === rule) return filter.severity;
    return this.globalFilters.get(rule) ?? 'error';
  }

  // === Function bodies ===
  functionBody(declaration) {
    const { syntax } = declaration;
    this.owner = declaration;
    this.flow = null; // Innermost { kind: loop | switch | continuing, parent }.
    this.nextOrder = 0;
    this.enterScope();
    for (const param of declaration.params) this.declare(param, param.pos);
    const diagnostics = syntax.attributes.filter(attribute => attribute.name === 'diagnostic');
    declaration.body = this.filtered(diagnostics, () =>
      this.filtered(syntax.body.attributes, () => this.sequence(syntax.body.body, syntax.body.pos)));
    this.leaveScope();
    this.owner = null;
    const { behavior } = declaration.body;
    if (behavior & (BREAK | CONTINUE)) this.fail(syntax.body.pos, 'control leaves the function body');
    if (declaration.result && behavior !== RETURN) {
      this.fail(syntax.body.end, `'${declaration.name}' must return a value on every path`);
    }
  }

  // Statements after one that never completes do not run, but static rules still apply to them.
  sequence(list, pos) {
    const body = [], unreachable = [];
    let behavior = NEXT;
    for (const syntax of list) {
      const statement = this.statement(syntax);
      if (!statement) continue;
      if (!(behavior & NEXT)) { unreachable.push(statement); continue; }
      behavior = (behavior & ~NEXT) | statement.behavior;
      body.push(statement);
    }
    return { kind: 'block', pos, body, unreachable, behavior };
  }
  block(syntax) {
    return this.filtered(syntax.attributes, () => {
      this.enterScope();
      const result = this.sequence(syntax.body, syntax.pos);
      this.leaveScope();
      return result;
    });
  }

  statement(syntax) {
    const { attributes } = syntax;
    // A block applies its own attributes.
    if (!attributes?.length || syntax.kind === 'block') return this.statementBody(syntax);
    return this.filtered(attributes, () => this.statementBody(syntax));
  }

  /** The typed statement, or null for one that leaves nothing to execute. */
  statementBody(syntax) {
    const { kind, pos } = syntax;
    switch (kind) {
      case 'block': return this.block(syntax);
      case 'var': return this.localVariable(syntax);
      case 'let': return this.localLet(syntax);
      case 'const': return this.localConst(syntax);
      case 'const_assert': return this.constAssert(syntax);
      case 'assign': return this.assignment(syntax);
      case 'compound': return this.compound(syntax, syntax.op, this.value(syntax.value), syntax.target);
      case 'step': return this.step(syntax);
      case 'phony': return this.phony(syntax);
      case 'call': return this.callStatement(syntax);
      case 'if': return this.ifStatement(syntax);
      case 'switch': return this.switchStatement(syntax);
      case 'loop': return this.loopStatement(syntax);
      case 'for': return this.forStatement(syntax);
      case 'while': return this.whileStatement(syntax);
      case 'break': return this.breakStatement(pos);
      case 'continue': return this.continueStatement(pos);
      case 'return': return this.returnStatement(syntax);
      case 'discard':
        this.owner.requirements.push({ stages: ['fragment'], what: "'discard'", pos });
        this.owner.discards = true;
        return { kind, pos, behavior: NEXT };
      default: return this.fail(pos, 'unexpected statement');
    }
  }

  // === Declarations ===
  local(kind, syntax, type) {
    return { kind, name: syntax.name, pos: syntax.namePos, type, order: this.nextOrder++ };
  }

  localVariable(syntax) {
    const { template, pos } = syntax;
    if (syntax.attributes.length) this.fail(syntax.attributes[0].pos, 'function-scope variables take no attributes');
    if (template) {
      const space = this.enumerant(template[0], new Set([FUNCTION_SPACE]), "address space 'function'");
      if (template.length > 1) this.fail(template[1].pos, `address space '${space}' takes no access mode`);
    }
    let init = syntax.value && this.value(syntax.value);
    const type = this.declaredType(syntax, init);
    this.checkStore(FUNCTION_SPACE, type, 'read_write', syntax.type?.pos ?? pos);
    if (init) init = this.convert(init, type, 'store');
    const variable = Object.assign(this.local('var', syntax, type), { space: FUNCTION_SPACE, access: 'read_write' });
    this.declare(variable, syntax.namePos);
    return { kind: 'var', pos, behavior: NEXT, variable, init };
  }

  /** The declared type, or the concrete type of the initializer. */
  declaredType(syntax, init) {
    if (syntax.type) return this.type(syntax.type);
    if (!init) this.fail(syntax.namePos, `'${syntax.name}' needs a type or an initializer`);
    return concretize(init.type);
  }

  localLet(syntax) {
    let value = this.value(syntax.value);
    const type = this.declaredType(syntax, value);
    value = this.convert(value, type, 'use');
    const handle =
      value.kind === 'handle' ||
      (value.kind === 'value' && (type.kind === 'texture' || type.kind === 'sampler'));
    if (!type.constructible && type.kind !== 'pointer' && !handle) {
      this.fail(syntax.namePos, `'let' cannot hold a value of type ${type.name}`);
    }
    const variable = this.local('let', syntax, type);
    if (handle) variable.alias = value;
    this.declare(variable, syntax.namePos);
    return handle ? null : { kind: 'let', pos: syntax.pos, behavior: NEXT, variable, value };
  }

  localConst(syntax) {
    const { type, value } = this.constInitializer(syntax);
    this.declare(Object.assign(this.local('const', syntax, type), { value }), syntax.namePos);
    return null;
  }
  constInitializer(syntax) {
    let value = this.value(syntax.value);
    if (value.stage !== CONST)
      this.fail(syntax.value.pos, `the initializer of '${syntax.name}' must be a const-expression`);
    if (syntax.type) value = this.convert(value, this.type(syntax.type), 'use');
    if (!value.type.constructible) this.fail(syntax.namePos, `'const' cannot hold a value of type ${value.type.name}`);
    return value;
  }

  constAssert({ condition, pos }) {
    const value = this.valueOf(condition, BOOL, 'use');
    if (value.stage !== CONST) this.fail(condition.pos, 'const_assert needs a const-expression');
    if (!value.value) this.fail(pos, 'const_assert failed');
    return null;
  }

  // === Assignments ===
  target(syntax, access) {
    const target = this.expression(syntax);
    const { type } = target;
    if (type.kind === 'swizzle') {
      if (new Set(target.indices).size !== target.indices.length) {
        this.fail(target.pos, 'an assigned swizzle must not repeat a component');
      }
      return { target, store: type.value };
    }
    if (type.kind !== 'reference') this.fail(syntax.pos, 'the left side of an assignment must refer to memory');
    if (type.access === 'read' || (access === 'read_write' && type.access !== access)) {
      this.fail(syntax.pos, `memory in address space '${type.space}' with access '${type.access}' cannot be assigned`);
    }
    if (!type.store.constructible) this.fail(syntax.pos, `a value of type ${type.store.name} cannot be assigned`);
    return { target, store: type.store };
  }

  assignment(syntax) {
    const { target, store } = this.target(syntax.target, 'write');
    const value = this.valueOf(syntax.value, store, 'store');
    return { kind: 'assign', pos: syntax.pos, behavior: NEXT, target, value };
  }

  // The operation reads the old value through a `current` node, so the target is evaluated once.
  compound({ pos }, op, value, targetSyntax) {
    const { target, store } = this.target(targetSyntax, 'read_write');
    const current = { kind: 'current', type: store, stage: RUNTIME, pos };
    const operation = this.operation(op, current, value, pos);
    if (operation.type !== store) this.fail(pos, `the result of '${op}=' is ${operation.type.name}, not ${store.name}`);
    return { kind: 'compound', pos, behavior: NEXT, target, operation };
  }
  step(syntax) {
    const { store } = this.target(syntax.target, 'read_write');
    if (store !== I32 && store !== U32)
      this.fail(syntax.pos, `'${syntax.op}${syntax.op}' needs i32 or u32, not ${store.name}`);
    return this.compound(syntax, syntax.op, this.constant(store, 1, syntax.pos), syntax.target);
  }

  phony({ value: syntax, pos }) {
    const value = this.value(syntax);
    const { type } = value;
    if (!type.constructible && type.kind !== 'pointer' && type.kind !== 'texture' && type.kind !== 'sampler') {
      this.fail(pos, `a value of type ${type.name} cannot be assigned to '_'`);
    }
    return { kind: 'phony', pos, behavior: NEXT, value };
  }

  callStatement({ call: syntax, pos }) {
    const { callee } = syntax;
    const call = this.call(syntax);
    const mustUse = call.kind === 'call' ? call.target.mustUse : call.kind === 'builtin' ? call.builtin.mustUse : true;
    if (mustUse) this.fail(pos, `the result of '${callee.name}' must be used`);
    return { kind: 'call', pos, behavior: NEXT, call };
  }

  // === Control flow ===
  condition(syntax) {
    const value = this.value(syntax);
    if (value.type !== BOOL) this.fail(syntax.pos, `a condition must be bool, not ${value.type.name}`);
    return value;
  }

  // An else-if chain can be long, so it is walked with a loop.
  ifStatement(syntax) {
    const chain = [];
    let last = null;
    for (let at = syntax; at; at = at.no) {
      if (at.kind !== 'if') {
        last = this.block(at);
        break;
      }
      chain.push({ kind: 'if', pos: at.pos, condition: this.condition(at.condition), yes: this.block(at.yes) });
    }
    while (chain.length) {
      const item = chain.pop();
      item.no = last;
      item.behavior = item.yes.behavior | (last ? last.behavior : NEXT);
      last = item;
    }
    return last;
  }

  switchStatement(syntax) {
    const { pos, clauses } = syntax;
    let selector = this.value(syntax.selector);
    return this.filtered(syntax.bodyAttributes, () => {
      const lists = clauses.map(clause =>
        clause.selectors.map(item => (item.kind === 'default' ? null : this.value(item)))
      );
      const values = lists.flat().filter(Boolean);
      const isDefault = lists.flat().filter(item => !item).length;
      if (isDefault !== 1) this.fail(pos, `a switch needs exactly one default clause, not ${isDefault}`);
      if (values.length + 1 > MAX_CASE_SELECTORS) this.fail(pos, 'the switch has too many case selectors');
      for (const value of values)
        if (value.stage !== CONST) this.fail(value.pos, 'a case selector must be a const-expression');
      const concreteType = [selector, ...values].find(value => !value.type.abstract)?.type ?? I32;
      if (concreteType !== I32 && concreteType !== U32)
        this.fail(pos, `a switch needs i32 or u32, not ${concreteType.name}`);
      selector = this.convert(selector, concreteType, 'select on');
      const seen = new Set();
      this.flow = { kind: 'switch', parent: this.flow };
      const typed = lists.map((list, i) => {
        const chosen = [];
        for (const item of list) {
          if (!item) continue;
          const { value } = this.convert(item, concreteType, 'select on');
          if (seen.has(value)) this.fail(item.pos, `case ${value} appears twice`);
          seen.add(value);
          chosen.push(value);
        }
        return { values: chosen, isDefault: list.includes(null), body: this.block(clauses[i].body) };
      });
      this.flow = this.flow.parent;
      const union = typed.reduce((set, clause) => set | clause.body.behavior, 0);
      const behavior = union & BREAK ? (union | NEXT) & ~BREAK : union;
      return { kind: 'switch', pos, behavior, selector, clauses: typed };
    });
  }

  /** Behavior of a loop from its body and continuing parts; an endless loop with no exit is an error. */
  loopBehavior(body, continuing, pos) {
    const union = body | continuing;
    const behavior = union & BREAK ? (union | NEXT) & ~(BREAK | CONTINUE) : union & ~(CONTINUE | NEXT);
    if (!behavior) this.fail(pos, 'this loop never ends');
    return behavior;
  }

  loopStatement(syntax) {
    const { pos } = syntax;
    return this.filtered(syntax.bodyAttributes, () => {
      this.enterScope();
      const flow = this.flow = { kind: 'loop', parent: this.flow, scope: this.scope, firstContinue: Infinity };
      const body = this.sequence(syntax.body, pos);
      let continuing = null, breakIf = null;
      if (syntax.continuing) {
        ({ continuing, breakIf } = this.filtered(syntax.continuing.attributes, () =>
          this.continuingBlock(syntax.continuing, flow)
        ));
      }
      this.flow = flow.parent;
      this.leaveScope();
      const behavior = this.loopBehavior(body.behavior, (continuing?.behavior ?? NEXT) | (breakIf ? BREAK : 0), pos);
      return { kind: 'loop', pos, behavior, body, continuing, breakIf };
    });
  }

  continuingBlock(syntax, loop) {
    this.flow = { kind: 'continuing', parent: this.flow, loop, outer: this.guard };
    this.guard = this.flow;
    this.enterScope();
    const continuing = this.sequence(syntax.body, syntax.pos);
    const breakIf = syntax.breakIf && this.condition(syntax.breakIf.condition);
    this.leaveScope();
    this.guard = this.flow.outer;
    this.flow = this.flow.parent;
    return { continuing, breakIf };
  }

  // A `continue` must not jump over a declaration that the continuing block uses.
  resolve(name, pos) {
    const declaration = super.resolve(name, pos);
    if (declaration && this.scope) {
      for (let guard = this.guard; guard; guard = guard.outer) {
        if (declaration.order >= guard.loop.firstContinue && guard.loop.scope.names?.get(name) === declaration) {
          this.fail(pos, `'continue' skips the declaration of '${name}', which this continuing block uses`);
        }
      }
    }
    return declaration;
  }

  forStatement(syntax) {
    const { pos } = syntax;
    this.enterScope();
    const init = syntax.initializer && this.statement(syntax.initializer);
    const condition = syntax.condition && this.condition(syntax.condition);
    const update = syntax.update && this.statement(syntax.update);
    const body = this.loopBody(syntax.body);
    this.leaveScope();
    const behavior = this.loopBehavior(body.behavior | (condition ? BREAK : 0), NEXT, pos);
    return { kind: 'for', pos, behavior, init, condition, update, body };
  }
  whileStatement(syntax) {
    const condition = this.condition(syntax.condition);
    const body = this.loopBody(syntax.body);
    const behavior = this.loopBehavior(body.behavior | BREAK, NEXT, syntax.pos);
    return { kind: 'for', pos: syntax.pos, behavior, init: null, condition, update: null, body };
  }
  loopBody(syntax) {
    this.flow = { kind: 'loop', parent: this.flow, scope: null, firstContinue: Infinity };
    const body = this.block(syntax);
    this.flow = this.flow.parent;
    return body;
  }

  breakStatement(pos) {
    if (!this.flow) this.fail(pos, "'break' must be inside a loop or switch");
    if (this.flow.kind === 'continuing') this.fail(pos, "'break' cannot leave a continuing block; use 'break if'");
    return { kind: 'break', pos, behavior: BREAK };
  }
  continueStatement(pos) {
    let flow = this.flow;
    while (flow && flow.kind === 'switch') flow = flow.parent;
    if (!flow) this.fail(pos, "'continue' must be inside a loop");
    if (flow.kind === 'continuing') this.fail(pos, "'continue' cannot be used in a continuing block");
    flow.firstContinue = Math.min(flow.firstContinue, this.nextOrder);
    return { kind: 'continue', pos, behavior: CONTINUE };
  }
  returnStatement({ value: syntax, pos }) {
    for (let flow = this.flow; flow; flow = flow.parent) {
      if (flow.kind === 'continuing') this.fail(pos, "'return' cannot be used in a continuing block");
    }
    const { result } = this.owner;
    if (!syntax) {
      if (result) this.fail(pos, `'${this.owner.name}' must return a value`);
      return { kind: 'return', pos, behavior: RETURN, value: null };
    }
    if (!result) this.fail(pos, `'${this.owner.name}' does not return a value`);
    return { kind: 'return', pos, behavior: RETURN, value: this.valueOf(syntax, result, 'return') };
  }
}

export { BREAK, CONTINUE, NEXT, RETURN, StatementChecker };
