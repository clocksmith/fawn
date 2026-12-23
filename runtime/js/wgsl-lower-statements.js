// Lowering of statements and functions. Statement lists are flat: names are unique, so blocks need no scope.
//
// let{variable,value} var{variable,init} store{path,value} storeBytes{root,offset,value} call{target,args,result}
// atomic{op,path,args,result} textureStore{texture,args} barrier{memory} if{condition,yes,no}
// switch{selector,clauses} loop{condition,body,continuing,breakIf,continues} break continue return{value}
// output{index,value} kill
import { visitFunction } from './wgsl-walk.js';
import { ExpressionLowering } from './wgsl-lower-expressions.js';
import { constant, construct, extract, isConst, u32, unary } from './wgsl-lower-memory.js';
import { RUNTIME } from './wgsl-fold.js';
import { mustEnd } from './wgsl-loop-bounds.js';
import { BOOL } from './wgsl-type-system.js';

// Memory that other invocations or the API can see. A helper invocation must not change it.
const SHARED = new Set(['storage', 'handle']);

/** Values of array or matrix type that are indexed dynamically and so have to live in memory. */
function dynamicallyIndexed(declaration) {
  const found = new Set();
  visitFunction(declaration, node => {
    if (
      node.kind !== 'index' ||
      node.stage !== RUNTIME ||
      node.index.stage !== RUNTIME ||
      node.base.type.kind === 'reference'
    )
      return;
    if (node.base.type.kind === 'vector') return;
    let base = node.base;
    while (base.kind === 'member' || base.kind === 'index') base = base.base;
    if (base.kind === 'value') found.add(base.variable);
  });
  return found;
}

class FunctionLowering extends ExpressionLowering {
  constructor(program, declaration) {
    super(program);
    this.declaration = declaration;
    this.inMemory = dynamicallyIndexed(declaration);
    this.loops = [];
  }

  /** Bind a let or parameter to its value, in a variable when it is indexed dynamically. */
  bind(variable, value) {
    this.values.set(variable, this.inMemory.has(variable) && !isConst(value) ?
      this.rootPath(this.variable(value.type, value, variable.name)) : value);
  }

  // === Effects ===
  /** Emit a write, which a discarded fragment must skip, and return its result. */
  effect(statement, space) {
    const { result } = statement;
    if (!this.program.discarded || !SHARED.has(space)) { this.emit(statement); return result; }
    const kept = result && this.rootPath(this.variable(result.type));
    this.whileRunning(() => {
      this.emit(statement);
      if (kept) super.store(kept, result);
    });
    return kept && this.hoist(this.load(kept));
  }
  whileRunning(action) {
    const condition = unary('!', this.load(this.rootPath(this.program.discarded)));
    this.emit({ kind: 'if', condition, yes: this.nested(action), no: [] });
  }
  store(path, value) {
    if (!this.program.discarded || path.root.space !== 'storage' || this.guarded) { super.store(path, value); return; }
    const stable = this.stablePath(path), whole = this.once(value);
    this.guarded = true;
    this.whileRunning(() => super.store(stable, whole));
    this.guarded = false;
  }

  // === Statements ===
  block(node) { for (const item of node.body) this.statement(item); }

  statement(node) {
    switch (node.kind) {
      case 'block': this.block(node); return;
      case 'var': {
        const init = node.init && this.expression(node.init);
        this.values.set(node.variable, this.rootPath(this.variable(node.variable.type, init, node.variable.name)));
        return;
      }
      case 'let': this.letStatement(node); return;
      case 'assign': this.assign(node); return;
      case 'compound': this.compound(node); return;
      case 'phony': this.argument(node.value); return;
      case 'call': this.expressionStatement(node.call); return;
      case 'if': this.ifStatement(node); return;
      case 'switch': this.switchStatement(node); return;
      case 'loop': this.loop(node); return;
      case 'for': this.forLoop(node); return;
      case 'return': this.returnStatement(node); return;
      case 'discard': this.discard(); return;
      case 'continue': this.loops[this.loops.length - 1].continues = true; // Falls through.
      default: this.emit({ kind: node.kind }); // break, continue
    }
  }
  expressionStatement(call) {
    if (call.kind === 'const') return;
    if (call.kind === 'call') this.call(call); else this.expression(call);
  }

  letStatement({ variable, value }) {
    if (variable.type.kind === 'pointer') this.values.set(variable, this.stablePath(this.pointer(value)));
    else if (this.inMemory.has(variable)) this.bind(variable, this.expression(value));
    else this.bind(variable, this.hoist(this.expression(value), variable.name));
  }

  assign({ target, value: node }) {
    const swizzle = target.kind === 'swizzle';
    let path = this.path(swizzle ? target.base : target);
    const at = this.out.length;
    const value = this.expression(node);
    if (this.out.length > at) path = this.spillPath(path, at);
    if (swizzle) this.storeComponents(path, target.indices, value);
    else this.store(path, value);
  }
  storeComponents(path, indices, value) {
    const stable = this.stablePath(path), whole = this.once(value);
    indices.forEach((index, i) => this.store(this.element(stable, u32(index)), extract(whole.type.element, whole, i)));
  }
  // The old value is the first operand, so it is read before the right side runs. It is used exactly once.
  compound({ target, operation }) {
    const swizzle = target.kind === 'swizzle';
    const path = this.stablePath(this.path(swizzle ? target.base : target));
    const outer = this.current;
    const old = this.load(path);
    this.current = swizzle ? this.swizzle(operation.type, old, target.indices) : old;
    const value = this.expression(operation);
    this.current = outer;
    if (swizzle) this.storeComponents(path, target.indices, value);
    else this.store(path, value);
  }

  // === Control flow ===
  // An else-if chain can be long, so it is walked with a loop.
  ifStatement(node) {
    const saved = this.out;
    for (let at = node; at; at = at.no) {
      if (at.kind !== 'if') { this.statement(at); break; }
      const condition = this.expression(at.condition);
      if (isConst(condition)) {
        if (!condition.value) continue;
        this.block(at.yes);
        break;
      }
      const item = { kind: 'if', condition, yes: this.nested(() => this.block(at.yes)), no: [] };
      this.emit(item);
      this.out = item.no;
    }
    this.out = saved;
  }
  switchStatement({ selector, clauses }) {
    const value = this.expression(selector);
    this.emit({ kind: 'switch', selector: value, clauses: clauses.map(({ values, isDefault, body }) =>
      ({ values, isDefault, body: this.nested(() => this.block(body)) })) });
  }
  /** `continues` says whether the body holds a `continue` for this loop. */
  newLoop() {
    const item = { kind: 'loop', condition: null, breakIf: null, continues: false, isBounded: false };
    this.loops.push(item);
    return item;
  }
  loop({ body, continuing, breakIf }) {
    const { nextId, writes } = this.program;
    const item = this.newLoop();
    item.body = this.nested(() => this.block(body));
    this.loops.pop();
    item.continuing = this.nested(() => {
      if (continuing) this.block(continuing);
      if (breakIf) item.breakIf = this.expression(breakIf);
    });
    item.isBounded = !this.target.countsRounds || mustEnd(item, { nextId, writes });
    this.emit(item);
  }
  forLoop({ init, condition, update, body }) {
    if (init) this.statement(init);
    const { nextId, writes } = this.program;
    const item = this.newLoop();
    item.body = this.nested(() => {
      if (condition) {
        const value = this.expression(condition);
        // A condition with effects runs at the top of the body instead.
        if (this.out.length) this.emit({ kind: 'if', condition: unary('!', value), yes: [{ kind: 'break' }], no: [] });
        else if (!isConst(value) || !value.value) item.condition = value;
      }
      this.block(body);
    });
    this.loops.pop();
    item.continuing = this.nested(() => { if (update) this.statement(update); });
    item.isBounded = !this.target.countsRounds || mustEnd(item, { nextId, writes });
    this.emit(item);
  }

  discard() {
    const { discarded } = this.program;
    if (discarded) this.store(this.rootPath(discarded), constant(BOOL, true));
    else this.emit({ kind: 'discard' });
  }
  returnStatement({ value }) {
    this.emit({ kind: 'return', value: value && this.expression(value) });
  }
}

/** The entry point: inputs come from the stage interface and results go back to it. */
class EntryLowering extends FunctionLowering {
  entry() {
    const { declaration, program } = this;
    program.clearWorkgroupMemory(this);
    declaration.params.forEach((param, index) => {
      const items = program.inputs.filter(item => item.param === index);
      const values = items.map(item => program.inputValue(this, item));
      const value = param.type.kind === 'struct' ? construct(param.type, values) : values[0];
      this.bind(param, isConst(value) ? value : this.hoist(value, param.name));
    });
    this.block(declaration.body);
    if (!declaration.result) this.finish();
    return this.out;
  }
  returnStatement({ value: node }) {
    if (node) {
      const { type } = node;
      const value = this.once(this.expression(node));
      this.program.outputs.forEach((item, index) => {
        const part = type.kind === 'struct' ? extract(item.type, value, item.member) : value;
        this.emit({ kind: 'output', index, value: part });
      });
    }
    this.finish();
  }
  finish() {
    const { discarded } = this.program;
    if (discarded) {
      this.emit({ kind: 'if', condition: this.load(this.rootPath(discarded)), yes: [{ kind: 'kill' }], no: [] });
    }
    this.emit({ kind: 'return', value: null });
  }
}

export { EntryLowering, FunctionLowering };
