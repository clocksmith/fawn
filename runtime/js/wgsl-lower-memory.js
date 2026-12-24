// Lowering turns a typed function into the form every generator prints: pure expressions, plus statements
// that hold all effects. This layer has temporaries and memory access.
//
// Expression: { kind, type, reads, ... }. `reads` is true when the value depends on memory that a later
//   statement could change, so it must be computed before that statement.
// Path: { root, steps, type }. `root` is a variable and every step is { kind: 'member' | 'index' |
//   'component', index, of }. Dynamic indices are already inside their bounds.
import { checkIndex } from './wgsl-fold.js';
import { BOOL, F16, U32, elementOf, vectorOf, withElement } from './wgsl-type-system.js';

const INLINE_LEAVES = 16; // Larger composites are copied from structured memory by a loop.
const UNIFORM_ROW = 16;
const WORD = 4, HALF = 2;
const VEC4U = vectorOf(U32, 4);

const isConst = node => node.kind === 'const';
const isStable = node => isConst(node) || node.kind === 'temp' || node.kind === 'input';

function constant(type, value) { return { kind: 'const', type, value, reads: false }; }
const u32 = value => constant(U32, value);
const anyReads = list => list.some(item => item.reads);

function binary(op, type, left, right) {
  return { kind: 'binary', op, type, left, right, reads: left.reads || right.reads };
}
function unary(op, value) { return { kind: 'unary', op, type: value.type, value, reads: value.reads }; }
function native(name, type, args) { return { kind: 'native', name, type, args, reads: anyReads(args) }; }
function construct(type, args) {
  if (args.every(isConst)) {
    const value = type.kind === 'vector' ? args.flatMap(arg => arg.value) : args.map(arg => arg.value);
    return constant(type, value);
  }
  return { kind: 'construct', type, args, reads: anyReads(args) };
}
function splat(type, value) {
  if (type.kind === 'scalar' || value.type === type) return value;
  if (isConst(value)) return constant(type, new Array(type.width).fill(value.value));
  return { kind: 'splat', type, value, reads: value.reads };
}
/** Member, element, column or component at a constant position. */
function extract(type, value, index) {
  if (isConst(value)) return constant(type, value.value[index]);
  return { kind: 'extract', type, value, index, reads: value.reads };
}
function raw(kind, type, value) {
  return value.type === type ? value : { kind, type, value, reads: value.reads };
}
/** A numeric scalar or vector as the unsigned integer of the same shape. */
function asUnsigned(value) {
  if (elementOf(value.type) === U32) return value;
  const type = withElement(value.type, U32);
  if (isConst(value))
    return constant(type, Array.isArray(value.value) ? value.value.map(x => x >>> 0) : value.value >>> 0);
  return raw('convert', type, value);
}

/** The type a path step leads to. */
function stepType(type, step) {
  if (step.kind === 'member') return type.members[step.index].type;
  return type.kind === 'matrix' ? type.column : type.element;
}
function leafCount(type, limit) {
  if (type.kind === 'array') return type.count > limit ? Infinity : type.count * leafCount(type.element, limit);
  if (type.kind === 'struct') return type.members.reduce((sum, member) => sum + leafCount(member.type, limit), 0);
  return type.kind === 'matrix' ? type.columns : 1;
}

const gaps = new WeakMap();
/** Whether a value of this type leaves bytes of its memory unused. A store must not change those bytes. */
function hasGaps(type) {
  if (type.kind === 'matrix') return type.stride !== type.column.size;
  if (type.kind !== 'struct' && type.kind !== 'array') return false;
  let known = gaps.get(type);
  if (known === undefined) {
    known =
      type.kind === 'array'
        ? type.stride !== type.element.size || hasGaps(type.element)
        : type.members.some(member => hasGaps(member.type)) ||
          type.members.reduce((sum, member) => sum + member.type.size, 0) !== type.size;
    gaps.set(type, known);
  }
  return known;
}

class MemoryLowering {
  constructor(program) {
    this.program = program;
    this.target = program.target;
    this.out = []; // Statement list being filled.
  }
  fail(pos, message) { this.program.fail(pos, message); }

  // === Temporaries ===
  /** Writes to variables are numbered. A loop whose counter is written once in each round is a counting loop. */
  emit(statement) {
    this.out.push(statement);
    switch (statement.kind) {
      case 'store': this.noteWrite(statement.path.root); return;
      case 'var': this.noteWrite(statement.variable); return;
      case 'call':
        for (const { kind, root } of statement.args) {
          if (kind !== 'reference') continue;
          this.noteWrite(root); // The function may write any number of times.
          this.noteWrite(root);
        }
        return;
      default:
    }
  }
  noteWrite(root) {
    root.earlierWrite = root.lastWrite;
    root.lastWrite = this.program.writes++;
  }
  temporary(type, name = 't') { return { kind: 'temp', type, id: this.program.nextId++, name, reads: false }; }
  /** Compute a value now and name it. */
  hoist(value, name) {
    if (isConst(value)) return value;
    const variable = this.temporary(value.type, name);
    this.emit({ kind: 'let', variable, value });
    return variable;
  }
  /** A value that can be repeated without computing it twice. */
  once(value) { return isStable(value) ? value : this.hoist(value); }
  /** A function-scope variable. `init` null means zero. */
  variable(type, init = null, name = 'v') {
    const root = { kind: 'local', id: this.program.nextId++, name, type, space: 'function' };
    this.emit({ kind: 'var', variable: root, init });
    return root;
  }
  /** Run `action` with a fresh statement list and return the list. */
  nested(action) {
    const saved = this.out;
    this.out = [];
    action();
    const list = this.out;
    this.out = saved;
    return list;
  }

  // Values computed before position `at`, but not yet used, move into temporaries at that position when
  // the statements after it could change what they read.
  spill(values, at) {
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (value.steps) values[i] = this.spillPath(value, at);
      else if (value.reads) values[i] = this.spillAt(value, at);
      else continue;
      at += this.spilled;
    }
  }
  spillAt(value, at) {
    const variable = this.temporary(value.type);
    this.out.splice(at, 0, { kind: 'let', variable, value });
    this.spilled = 1;
    return variable;
  }
  spillPath(path, at) {
    let count = 0;
    const steps = path.steps.map(step => {
      if (!step.index.reads) return step;
      return { ...step, index: this.spillAt(step.index, at + count++) };
    });
    this.spilled = count;
    return count ? { ...path, steps } : path;
  }

  // === Paths ===
  rootPath(root) { return { root, steps: [], type: root.type }; }
  member(path, index) { return this.step(path, { kind: 'member', index, of: path.type }); }
  step(path, step) { return { root: path.root, steps: [...path.steps, step], type: stepType(path.type, step) }; }
  /**
   * The element at `index`, kept inside the bounds. `pos` is given for an index that WGSL knows before the
   * shader runs, where a value outside the bounds is an error.
   */
  element(path, index, pos) {
    const { type } = path;
    const count = type.width ?? type.columns ?? type.count;
    const kind = type.kind === 'vector' ? 'component' : 'index';
    return this.step(path, { kind, index: this.bounded(index, count, () => this.arrayLength(path), pos), of: type });
  }
  bounded(index, count, length, pos) {
    if (isConst(index)) {
      const at = index.value >>> 0;
      if (pos !== undefined) checkIndex(index.value, count, message => this.fail(pos, message));
      if (count !== null) return u32(Math.min(at, count - 1));
      if (pos !== undefined && at === 0) return u32(0); // Every runtime-sized array has an element.
    }
    if (count === null && this.target.boundsBuffers) return asUnsigned(index);
    const last = count === null ? binary('-', U32, length(), u32(1)) : u32(count - 1);
    return native('min', U32, [asUnsigned(index), last]);
  }
  /** Elements of a runtime-sized array, which is a whole buffer or the last member of its structure. */
  arrayLength(path) {
    const { root, steps, type } = path;
    const [step] = steps;
    const offset = step ? step.of.members[step.index].offset : 0;
    return {
      kind: 'arrayLength',
      type: U32,
      root,
      member: step ? step.index : null,
      offset,
      stride: type.stride,
      reads: false,
    };
  }
  /** A path that can be used again later: its indices are computed now. */
  stablePath(path) {
    if (path.steps.every(step => typeof step.index === 'number' || isStable(step.index))) return path;
    const steps = path.steps.map(step =>
      typeof step.index === 'number' ? step : { ...step, index: this.once(step.index) }
    );
    return { ...path, steps };
  }

  // === Loads ===
  load(path) {
    const { root, type } = path;
    if (!root.layout || root.layout === 'direct') return { kind: 'load', type, path, reads: this.canChange(path) };
    if (type.kind === 'struct' || type.kind === 'array') return this.loadComposite(path);
    if (root.layout === 'explicit') return { kind: 'load', type, path, reads: this.canChange(path) };
    if (type.kind === 'matrix') {
      const stable = this.stablePath(path);
      return construct(type, Array.from({ length: type.columns }, (_, i) => this.load(this.element(stable, u32(i)))));
    }
    const offset = this.byteOffset(path);
    if (root.layout === 'words') return this.loadWords(root, offset, type);
    return { kind: 'loadBytes', type, root, offset, reads: this.canChange(path) };
  }
  /** Whether a later statement could change what `path` reads: the memory, or a variable in one of its indices. */
  canChange({ root, steps }) {
    const { space, access } = root;
    if (steps.some(({ index }) => index.reads)) return true;
    return (
      space !== 'uniform' &&
      space !== 'immediate' &&
      space !== 'constant' &&
      !(space === 'storage' && access === 'read')
    );
  }

  // Structures and arrays are read member by member where the memory type differs from the value type.
  loadComposite(path) {
    const { type } = path;
    const stable = this.stablePath(path);
    if (leafCount(type, INLINE_LEAVES) <= INLINE_LEAVES) {
      return construct(type, this.parts(stable).map(part => this.load(part)));
    }
    const copy = this.rootPath(this.variable(type));
    this.eachPart(stable, copy, (from, to) => this.store(to, this.load(from)));
    return this.hoist(this.load(copy));
  }
  parts(path) {
    const { type } = path;
    if (type.kind === 'struct') return type.members.map((_, i) => this.member(path, i));
    return Array.from({ length: type.columns ?? type.count }, (_, i) => this.element(path, u32(i)));
  }
  /** Visit matching parts of two paths of one composite type. Long arrays use a loop. */
  eachPart(a, b, action) {
    const { type } = a;
    if (type.kind !== 'array' || type.count <= INLINE_LEAVES) {
      const other = this.parts(b);
      this.parts(a).forEach((part, i) => action(part, other[i]));
      return;
    }
    this.countedLoop(u32(0), type.count, 1, index => {
      const at = part => this.step(part, { kind: 'index', index, of: type });
      action(at(a), at(b));
    });
  }
  /** for (i = start; i < count; i += by) body(i) */
  countedLoop(start, count, by, body) {
    const counter = this.rootPath(this.variable(U32, start, 'i'));
    const condition = binary('<', BOOL, this.load(counter), u32(count));
    this.emit({
      kind: 'loop', condition, breakIf: null, continues: false, isBounded: true,
      body: this.nested(() => body(this.hoist(this.load(counter)))),
      continuing: this.nested(() => this.store(counter, binary('+', U32, this.load(counter), u32(by)))),
    });
  }

  // === Memory addressed by bytes ===
  byteOffset(path) {
    let fixed = 0, dynamic = null;
    for (const { kind, index, of } of path.steps) {
      if (kind === 'member') { fixed += of.members[index].offset; continue; }
      const stride = kind === 'component' ? of.element.size : of.stride;
      if (isConst(index)) { fixed += index.value * stride; continue; }
      const scaled = binary('*', U32, index, u32(stride));
      dynamic = dynamic ? binary('+', U32, dynamic, scaled) : scaled;
    }
    if (!dynamic) return u32(fixed);
    return fixed ? binary('+', U32, dynamic, u32(fixed)) : dynamic;
  }
  divided(offset, by) {
    if (isConst(offset)) return u32(Math.floor(offset.value / by));
    return binary('>>', U32, offset, u32(Math.log2(by)));
  }
  masked(offset, mask) {
    return isConst(offset) ? u32(offset.value & mask) : binary('&', U32, offset, u32(mask));
  }

  /** Read a scalar or vector from uniform memory declared as an array of vec4<u32>. */
  loadWords(root, address, type) {
    const offset = this.once(address);
    const row = { kind: 'uniformRow', type: VEC4U, root, index: this.divided(offset, UNIFORM_ROW), reads: false };
    const element = elementOf(type);
    const width = type.width ?? 1;
    const words = Math.ceil(width * element.size / WORD);
    let bits;
    if (words === 4) bits = row;
    else if (words === 3)
      bits = { kind: 'swizzle', type: vectorOf(U32, 3), value: row, indices: [0, 1, 2], reads: false };
    else if (words === 2) bits = this.halfRow(row, offset);
    else bits = this.wordOf(row, this.divided(this.masked(offset, UNIFORM_ROW - 1), WORD));
    if (element !== F16) return raw('bitcast', type, bits);
    if (width === 1) {
      const shift = binary('*', U32, this.masked(offset, HALF), u32(8));
      const pair = raw(
        'bitcast',
        vectorOf(F16, 2),
        binary('>>', U32, bits, isConst(offset) ? u32((offset.value & HALF) * 8) : shift)
      );
      return extract(F16, pair, 0);
    }
    if (width === 3) {
      const four = raw('bitcast', vectorOf(F16, 4), bits);
      return { kind: 'swizzle', type, value: four, indices: [0, 1, 2], reads: false };
    }
    return raw('bitcast', type, bits);
  }
  wordOf(row, index) {
    if (isConst(index)) return extract(U32, row, index.value);
    return { kind: 'component', type: U32, value: row, index, reads: false };
  }
  halfRow(row, offset) {
    const type = vectorOf(U32, 2);
    const half = indices => ({ kind: 'swizzle', type, value: row, indices, reads: false });
    if (isConst(offset)) return half(offset.value & 8 ? [2, 3] : [0, 1]);
    const upper = binary('!=', BOOL, this.masked(offset, 8), u32(0));
    return native('select', type, [half([0, 1]), half([2, 3]), upper]);
  }

  // === Stores ===
  store(path, value) {
    const { root, type } = path;
    if (root.layout === 'bytes' || root.layout === 'explicit') {
      if (type.kind === 'struct' || type.kind === 'array') { this.storeComposite(path, value); return; }
      if (root.layout === 'bytes') { this.storeBytes(path, value); return; }
    } else if (root.space === 'storage' && this.target.writesPadding && hasGaps(type)) {
      this.storeComposite(path, value);
      return;
    }
    this.emit({ kind: 'store', path, value });
  }
  storeBytes(path, value) {
    if (path.type.kind === 'matrix') {
      const stable = this.stablePath(path), whole = this.once(value);
      for (let i = 0; i < path.type.columns; i++) {
        this.storeBytes(this.element(stable, u32(i)), extract(path.type.column, whole, i));
      }
      return;
    }
    this.emit({ kind: 'storeBytes', root: path.root, offset: this.byteOffset(path), value });
  }
  storeComposite(path, value) {
    const { type } = path;
    const stable = this.stablePath(path);
    if (type.kind === 'array' && type.count > INLINE_LEAVES) {
      const from = this.rootPath(
        isConst(value) ? this.program.constantRoot(type, value.value) : this.variable(type, value)
      );
      this.eachPart(from, stable, (source, target) => this.store(target, this.load(source)));
      return;
    }
    const whole = this.once(value);
    this.parts(stable).forEach((part, i) => this.store(part, extract(part.type, whole, i)));
  }
}

export {
  MemoryLowering, asUnsigned, binary, constant, construct, extract, isConst, native, raw, splat, u32,
  unary,
};
