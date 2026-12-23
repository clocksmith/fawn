// Uniformity analysis: derivatives, barriers and subgroup operations need every invocation to reach them together.
//
// The analysis of a function builds a graph. A node stands for "control flow here is uniform" or "this value is
// uniform", and an edge a -> b means that a needs b. A requirement fails when its node reaches NON_UNIFORM.
//
// Subgroup operations only need the invocations of one subgroup to agree. The others need the whole workgroup or
// draw. Each of these two scopes has an analysis of its own, and only runs when a call depends on it. Callees come
// first, so a call only needs the summary that finish() leaves in `declaration.uniformity`:
//   { site, returned, params: [{ value, contents, output }] }
//   site, value, contents   { severity, cause } when the call site, an argument or its memory must be uniform, or null
//   returned, output        what the result, or the memory behind a pointer, depends on; see dependencies()
import { BREAK, CONTINUE, NEXT, RETURN } from './wgsl-check-statements.js';
import { UNIFORMITY_SCOPE } from './wgsl-names.js';

const NON_UNIFORM = 0, START = 1; // START is the control flow at the start of the function.
const FIRST_PARAM = 2;
const LOCAL = 'function';
const SEVERITIES = ['error', 'warning', 'info'];
const UNIFORM_INPUTS = new Set(['workgroup_id', 'num_workgroups', 'num_subgroups']);
// Every invocation of a subgroup gets the same result from these.
const SUBGROUP_RESULTS = new Set(
  ['Add', 'All', 'And', 'Any', 'Ballot', 'Broadcast', 'BroadcastFirst', 'Max', 'Min', 'Mul', 'Or', 'Xor'].map(
    name => `subgroup${name}`
  )
);
// The argument that every invocation must agree on.
const UNIFORM_ARGUMENT = Object.freeze({
  workgroupUniformLoad: 0,
  subgroupShuffleUp: 1,
  subgroupShuffleDown: 1,
  subgroupShuffleXor: 1,
});

const isPointer = type => type.kind === 'pointer';
const isLocal = root => (root.kind === 'param' ? root.type.space : root.space) === LOCAL;
const accessOf = root => (root.kind === 'param' ? root.type.access : root.access);

/** Edges as two lists, turned into rows of neighbors once the graph is complete. */
class Graph {
  constructor() {
    this.size = 0;
    this.from = [];
    this.to = [];
  }
  edge(from, to) {
    this.from.push(from);
    this.to.push(to);
  }
  rows(from, to) {
    const first = new Int32Array(this.size + 1), neighbors = new Int32Array(from.length);
    for (const node of from) first[node + 1]++;
    for (let i = 0; i < this.size; i++) first[i + 1] += first[i];
    const next = first.slice();
    for (let i = 0; i < from.length; i++) neighbors[next[from[i]]++] = to[i];
    return { first, neighbors };
  }
  /** Mark everything that `start` leads to in `seen`. */
  static reach({ first, neighbors }, start, seen) {
    if (seen[start]) return;
    seen[start] = 1;
    const waiting = [start];
    while (waiting.length) {
      const node = waiting.pop();
      for (let i = first[node]; i < first[node + 1]; i++) {
        if (seen[neighbors[i]]) continue;
        seen[neighbors[i]] = 1;
        waiting.push(neighbors[i]);
      }
    }
  }
}

class FunctionUniformity {
  constructor(checker, declaration, scopeKind) {
    this.checker = checker;
    this.declaration = declaration;
    this.isSubgroup = scopeKind === UNIFORMITY_SCOPE.SUBGROUP;
    this.graph = new Graph();
    this.requirements = [];
    this.lets = new Map(); // `let` -> { node, control }, or the view that a pointer stands for.
    this.levels = new Map(); // Local variable -> level of the scope that declares it.
    this.scope = null; // Innermost { values, headers, level, parent }: what each variable holds here.
    this.flow = null; // Innermost loop or switch: { isLoop, breaks, continues, outer, level, parent }.
    this.current = NON_UNIFORM; // Old value of a compound assignment.
  }

  // === Nodes ===
  node(...targets) {
    const node = this.graph.size++;
    for (const target of targets) this.graph.edge(node, target);
    return node;
  }
  /** A node that needs all of `nodes`. */
  all(nodes) {
    const list = [...new Set(nodes)];
    if (list.includes(NON_UNIFORM)) return NON_UNIFORM;
    return list.length === 1 ? list[0] : this.node(...list);
  }
  require(severity, node, pos, cause, isControl) {
    this.requirements.push({ severity, node, pos, cause, isControl });
  }

  // === What local variables hold ===
  enter(headers = null) {
    this.scope = { values: new Map(), headers, level: (this.scope?.level ?? -1) + 1, parent: this.scope };
    return this.scope;
  }
  leave() { this.scope = this.scope.parent; }
  assign(variable, node) { this.scope.values.set(variable, node); }
  /** The value of a variable, or null before its declaration. A loop gets a header node for each value from outside. */
  read(variable) {
    const loops = [];
    let found = null;
    for (let { scope } = this; scope && found === null; scope = scope.parent) {
      found = scope.values.get(variable) ?? scope.headers?.get(variable) ?? null;
      if (found === null && scope.headers) loops.push(scope);
    }
    if (found === null || found === NON_UNIFORM) return found;
    while (loops.length) {
      const header = this.node(found);
      loops.pop().headers.set(variable, header);
      found = header;
    }
    return found;
  }
  /** Values that changed since `outer` was the current scope, of variables declared at `level` or outside it. */
  changes(outer, level = outer.level) {
    const found = new Map();
    for (let { scope } = this; scope !== outer; scope = scope.parent) {
      for (const [variable, node] of scope.values) {
        if (!found.has(variable) && this.levels.get(variable) <= level) found.set(variable, node);
      }
    }
    return found;
  }
  /** Assign what variables hold where several paths meet. A path is the result of changes(). */
  join(paths) {
    const values = new Map();
    for (const path of paths) {
      for (const [variable, node] of path) {
        const list = values.get(variable);
        if (list) list.push(node); else values.set(variable, [node]);
      }
    }
    for (const [variable, list] of values) {
      const before = list.length < paths.length ? this.read(variable) : null;
      this.assign(variable, this.all(before === null ? list : [...list, before]));
    }
  }

  // === Statements: each returns the control flow after it ===
  statement(node, control) {
    switch (node.kind) {
      case 'block': return this.block(node, control);
      case 'var':
        this.levels.set(node.variable, this.scope.level);
        this.assign(node.variable, node.init ? this.value(node.init, control) : control);
        return control;
      case 'let':
        this.lets.set(node.variable, isPointer(node.value.type) ? this.view(node.value, control) :
          { node: this.value(node.value, control), control });
        return control;
      case 'phony': this.value(node.value, control); return control;
      case 'call': this.value(node.call, control); return control;
      case 'assign': {
        const view = this.view(node.target, control);
        this.store(view, this.value(node.value, control));
        return control;
      }
      case 'compound': {
        const view = this.view(node.target, control);
        this.current = this.contents(view, control);
        this.store(view, this.value(node.operation, control));
        return control;
      }
      case 'if': return this.branches(node, control);
      case 'switch': return this.choose(node, control);
      case 'loop': return this.loop(node, node.body.behavior, control);
      case 'for':
        if (node.init) control = this.statement(node.init, control);
        return this.loop(node, node.body.behavior | (node.condition ? BREAK : 0), control);
      case 'break': this.flow.breaks.push(this.changes(this.flow.outer)); return control;
      case 'continue': {
        let { flow } = this;
        while (!flow.isLoop) flow = flow.parent;
        flow.continues.push(this.changes(flow.outer, flow.level));
        return control;
      }
      case 'return':
        if (node.value) this.graph.edge(this.result, this.value(node.value, control));
        this.leaveFunction();
        return control;
      default: return control; // discard
    }
  }
  block({ body }, control) {
    for (const item of body) control = this.statement(item, control);
    return control;
  }
  leaveFunction() {
    for (const [param, node] of this.outputs) this.graph.edge(node, this.read(param));
  }

  // An else-if chain can be long, so it is walked with a loop. Later conditions see what earlier ones changed.
  branches(node, control) {
    const outer = this.scope, paths = [], arms = [];
    this.enter();
    let last = node, inside = control;
    for (; last?.kind === 'if'; last = last.no) {
      const before = inside;
      inside = this.value(last.condition, inside);
      this.enter();
      arms.push({ before, after: this.block(last.yes, inside), behavior: last.behavior });
      if (last.yes.behavior & NEXT) paths.push(this.changes(outer));
      this.leave();
    }
    let after = last ? this.block(last, inside) : inside;
    if (!last || last.behavior & NEXT) paths.push(this.changes(outer));
    this.leave();
    this.join(paths);
    while (arms.length) {
      const arm = arms.pop();
      // Invocations meet again after a statement that always goes on to the next one.
      after = arm.behavior === NEXT ? arm.before : this.all([arm.after, after]);
    }
    return after;
  }

  choose({ selector, clauses, behavior }, control) {
    const inside = this.value(selector, control);
    const outer = this.scope;
    const flow = (this.flow = {
      isLoop: false,
      breaks: [],
      continues: null,
      outer,
      level: outer.level,
      parent: this.flow,
    });
    const ends = clauses.map(({ body }) => {
      this.enter();
      const end = this.block(body, inside);
      if (body.behavior & NEXT) flow.breaks.push(this.changes(outer));
      this.leave();
      return end;
    });
    this.flow = flow.parent;
    this.join(flow.breaks);
    return behavior === NEXT ? control : this.all(ends);
  }

  /** `inBody` is the behavior of the body, which holds the condition of a `for` too. */
  loop({ condition, body, continuing, update, breakIf }, inBody, control) {
    const isRepeated = Boolean(inBody & (NEXT | CONTINUE));
    const outer = this.scope;
    const scope = this.enter(isRepeated ? new Map() : null);
    const flow = this.flow = { isLoop: true, breaks: [], continues: [], outer, level: scope.level, parent: this.flow };
    const top = isRepeated ? this.node(control) : control; // The start of each round.
    let after = top;
    if (condition) {
      after = this.value(condition, after);
      flow.breaks.push(this.changes(outer));
    }
    after = this.block(body, after);
    if (isRepeated) {
      if (body.behavior & NEXT) flow.continues.push(this.changes(outer, scope.level));
      scope.values = new Map();
      this.join(flow.continues);
      if (continuing ?? update) after = this.statement(continuing ?? update, after);
      if (breakIf) {
        after = this.value(breakIf, after);
        flow.breaks.push(this.changes(outer));
      }
      this.graph.edge(top, after);
    }
    const left = this.closeLoop(scope, flow);
    this.flow = flow.parent;
    this.leave();
    for (const [variable, node] of left) if (this.levels.get(variable) <= outer.level) this.assign(variable, node);
    // Invocations meet again after a loop, unless some of them can leave the function in it.
    return inBody & RETURN ? after === control || !isRepeated ? after : top : control;
  }
  /** Connect the end of a round to the start of the next. Returns what variables hold after the loop. */
  closeLoop(scope, { breaks }) {
    const end = scope.values;
    scope.values = new Map();
    this.join(breaks);
    // A variable that only changes after the last `break` leaves the loop with the value from the top of a round.
    if (scope.headers && breaks.length) {
      for (const variable of end.keys()) if (!scope.values.has(variable)) this.keep(variable);
    }
    const left = scope.values;
    scope.values = end;
    for (const [variable, header] of scope.headers ?? []) {
      const value = this.read(variable);
      if (value !== header) this.graph.edge(header, value);
    }
    return left;
  }
  keep(variable) {
    const value = this.read(variable);
    if (value !== null) this.assign(variable, value);
  }

  // === Memory ===
  /** What a reference or pointer stands for: its variable, whether it covers all of it, and its indices. */
  view(node, control) {
    switch (node.kind) {
      case 'var':
        return { root: node.variable, isWhole: true, index: null };
      case 'value':
        return node.variable.kind === 'param'
          ? { root: node.variable, isWhole: true, index: null }
          : this.lets.get(node.variable);
      case 'address':
        return this.view(node.reference, control);
      case 'deref':
        return this.view(node.pointer, control);
      case 'swizzle': {
        const { root, isWhole, index } = this.view(node.base, control);
        return {
          root,
          isWhole: isWhole && node.indices.length === (node.base.type.store ?? node.base.type.value).width,
          index,
        };
      }
      default: {
        // member or index
        const { root, index } = this.view(node.base, control);
        if (node.kind === 'member') return { root, isWhole: false, index };
        const own = this.value(node.index, control);
        return {
          root,
          isWhole: false,
          index: own === control ? index : index === null ? own : this.all([index, own]),
        };
      }
    }
  }
  /** The value in memory. */
  contents({ root, index }, control) {
    const nodes = index === null ? [control] : [control, index];
    if (isLocal(root)) nodes.push(this.read(root));
    else if (accessOf(root) !== 'read') return NON_UNIFORM;
    return this.all(nodes);
  }
  /** The pointer itself. */
  address({ root, index }, control) {
    const nodes = index === null ? [control] : [control, index];
    if (root.kind === 'param') nodes.push(this.params[root.index].value);
    return this.all(nodes);
  }
  store({ root, isWhole, index }, node) {
    if (!isLocal(root)) return; // Other memory that can be written is never uniform.
    const nodes = index === null ? [node] : [node, index];
    if (!isWhole) nodes.push(this.read(root));
    this.assign(root, this.all(nodes));
  }

  // === Expressions: each returns the node of its value ===
  value(node, control) {
    switch (node.kind) {
      case 'const': case 'override': case 'handle': return control;
      case 'current': return this.current;
      case 'load': return this.contents(this.view(node.value, control), control);
      case 'value': return this.named(node, control);
      case 'address': return this.address(this.view(node, control), control);
      case 'unary': case 'convert': case 'splat': case 'bitcast': return this.value(node.value, control);
      case 'member': case 'swizzle': return this.value(node.base, control);
      case 'index': return this.all([this.value(node.base, control), this.value(node.index, control)]);
      case 'construct': return this.all([control, ...node.args.map(arg => this.value(arg, control))]);
      case 'binary': return this.binary(node, control);
      case 'builtin': return this.builtin(node, control);
      case 'call': return this.call(node, control);
      default: throw new Error(`no uniformity rule for ${node.kind}`);
    }
  }
  // Operator chains lean left; walk that side with a loop.
  binary(node, control) {
    const chain = [];
    for (; node.kind === 'binary'; node = node.left) chain.push(node);
    let value = this.value(node, control);
    while (chain.length) {
      const { op, right } = chain.pop();
      // The right side of a logical operator only runs for some values of the left side.
      value = op === '&&' || op === '||' ? this.value(right, value) : this.all([value, this.value(right, control)]);
    }
    return value;
  }
  named({ variable, type }, control) {
    if (type.kind === 'texture' || type.kind === 'sampler') return control;
    if (isPointer(type)) return this.address(this.view({ kind: 'value', variable }, control), control);
    if (variable.kind === 'param') return this.all([control, this.params[variable.index].value]);
    const known = this.lets.get(variable);
    return known.control === control ? known.node : this.all([control, known.node]);
  }

  builtin({ name, builtin, args, pos, severity }, control) {
    const values = args.map(arg => this.value(arg, control));
    const isSubgroupCall = Boolean(builtin.subgroup);
    if (severity && severity !== 'off' && isSubgroupCall === this.isSubgroup) {
      this.require(severity, control, pos, `'${name}'`, true);
      const argument = values[UNIFORM_ARGUMENT[name]];
      if (argument !== undefined)
        this.require(severity, argument, args[UNIFORM_ARGUMENT[name]].pos ?? pos, `'${name}'`, false);
    }
    const varies =
      builtin.derivative ||
      builtin.atomic ||
      (isSubgroupCall && !(this.isSubgroup && SUBGROUP_RESULTS.has(name))) ||
      (name === 'textureLoad' && args[0].type.access === 'read_write');
    return varies ? NON_UNIFORM : this.all([control, ...values]);
  }

  call({ target, args, pos }, control) {
    const { site, returned, params } = target.uniformity;
    const views = args.map(arg => (isPointer(arg.type) ? this.view(arg, control) : null));
    const values = args.map((arg, i) => (views[i] ? this.address(views[i], control) : this.value(arg, control)));
    const contents = views.map(view => (view && isLocal(view.root) ? this.read(view.root) : NON_UNIFORM));
    if (site) this.require(site.severity, control, pos, site.cause, true);
    params.forEach((param, i) => {
      const at = args[i].pos ?? pos;
      if (param.value) this.require(param.value.severity, values[i], at, param.value.cause, false);
      if (param.contents) this.require(param.contents.severity, contents[i], at, param.contents.cause, false);
    });
    const resolve = ({ isNonUniform, needsStart, values: byValue, contents: byContents }) =>
      isNonUniform
        ? NON_UNIFORM
        : this.all([
            ...(needsStart ? [control] : []),
            ...byValue.map(i => values[i]),
            ...byContents.map(i => contents[i]),
          ]);
    params.forEach(({ output }, i) => {
      if (output && !output.isUnchanged) this.store(views[i], resolve(output));
    });
    return returned ? this.all([control, resolve({ ...returned, needsStart: true })]) : control;
  }

  // === The whole function ===
  run() {
    const { declaration } = this;
    const { params, body, stage } = declaration;
    this.graph.size = FIRST_PARAM;
    this.enter();
    this.params = params.map(param => ({ value: stage ? this.input(param) : this.node(), contents: null }));
    this.outputs = new Map(); // Pointer parameter -> node for its memory when the function returns.
    this.result = this.node();
    for (const param of params) {
      if (!isPointer(param.type) || param.type.space !== LOCAL) continue;
      const contents = this.params[param.index].contents = this.node();
      this.levels.set(param, this.scope.level);
      this.assign(param, contents);
      this.outputs.set(param, this.node());
    }
    this.block(body, START);
    if (body.behavior & NEXT) this.leaveFunction();
    this.finish();
  }
  input({ type, io }) {
    const isUniform = ({ builtin }) => UNIFORM_INPUTS.has(builtin) || (builtin === 'subgroup_id' && this.isSubgroup) ||
      (builtin === 'subgroup_size' && this.declaration.stage === 'compute');
    const items = type.kind === 'struct' ? type.members.map(member => member.io) : [io];
    return items.every(isUniform) ? START : NON_UNIFORM;
  }

  finish() {
    const { graph, declaration, requirements } = this;
    const { from, to } = graph;
    const fails = new Uint8Array(graph.size);
    Graph.reach(graph.rows(to, from), NON_UNIFORM, fails);
    for (const severity of SEVERITIES) {
      for (const item of requirements) if (item.severity === severity && fails[item.node]) this.report(item);
    }
    if (declaration.stage) return;
    const needs = graph.rows(from, to);
    let site = null;
    const params = this.params.map(() => ({ value: null, contents: null, output: null }));
    const seen = new Uint8Array(graph.size);
    for (const severity of SEVERITIES) {
      for (const item of requirements) {
        if (item.severity !== severity || seen[item.node]) continue;
        Graph.reach(needs, item.node, seen);
        const tag = { severity, cause: item.cause };
        if (seen[START]) site ??= tag;
        this.params.forEach(({ value, contents }, i) => {
          if (seen[value]) params[i].value ??= tag;
          if (contents !== null && seen[contents]) params[i].contents ??= tag;
        });
      }
    }
    const dependencies = node => this.dependencies(needs, node, fails);
    for (const [param, node] of this.outputs) {
      const output = params[param.index].output = dependencies(node);
      const { isNonUniform, needsStart, values, contents } = output;
      output.isUnchanged =
        !isNonUniform &&
        !needsStart &&
        !values.length &&
        contents.length === 1 &&
        contents[0] === param.index;
    }
    declaration.uniformity = { site, returned: declaration.result ? dependencies(this.result) : null, params };
  }
  /** What a node needs from the caller: uniform control flow, and the values and contents of these parameters. */
  dependencies(needs, node, fails) {
    if (fails[node]) return { isNonUniform: true, needsStart: true, values: [], contents: [] };
    const seen = new Uint8Array(this.graph.size);
    Graph.reach(needs, node, seen);
    const values = [], contents = [];
    this.params.forEach((param, i) => {
      if (seen[param.value]) values.push(i);
      if (param.contents !== null && seen[param.contents]) contents.push(i);
    });
    return { isNonUniform: false, needsStart: Boolean(seen[START]), values, contents };
  }

  report({ severity, pos, cause, isControl }) {
    const message = isControl
      ? `${cause} needs uniform control flow, and invocations may not reach this call together`
      : `${cause} needs the same value here in every invocation`;
    if (severity === 'error') this.checker.fail(pos, message);
    this.checker.warn(pos, message, severity);
  }
}

/** Check functions, callees first, for each scope in `scopes`. */
function checkUniformity(checker, functions, scopes) {
  for (const scope of scopes)
    for (const declaration of functions) new FunctionUniformity(checker, declaration, scope).run();
}

export { checkUniformity };
