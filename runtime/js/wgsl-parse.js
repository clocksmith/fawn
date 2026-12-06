// WGSL syntax admitted by the independent compiler. Nodes retain source offsets.
import { vectorType, vectorTypes } from './wgsl-types.js';

const reserved = new Set(
  `
alias break case const const_assert continue continuing default diagnostic discard else enable false fn
for if let loop override requires return struct switch true var while NULL Self abstract active alignas
alignof as asm asm_fragment async attribute auto await become cast catch class co_await co_return co_yield
coherent column_major common compile compile_fragment concept const_cast consteval constexpr constinit
crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern
external fallthrough filter final finally friend from fxgroup get goto groupshared highp impl implements
import inline instanceof interface layout lowp macro macro_rules match mediump meta mod module move mut
mutable namespace new nil noexcept noinline nointerpolation non_coherent noncoherent noperspective null
nullptr of operator package packoffset partition pass patch pixelfragment precise precision premerge priv
protected pub public readonly ref regardless register reinterpret_cast require resource restrict self set
shared sizeof smooth snorm static static_assert static_cast std subroutine super target template this
thread_local throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use
using varying virtual volatile wgsl where with writeonly yield
`
    .trim()
    .split(/\s+/),
);

export class WGSLError extends Error {
  constructor(source, offset, message, code = 'DOE_JS_WGSL_UNSUPPORTED') {
    const lines = source.slice(0, offset).split(/\r\n|\n|\r/);
    const column = lines.at(-1).length + 1;
    super(`WGSL ${lines.length}:${column}: ${message}`);
    this.name = 'WGSLError';
    this.code = code;
    this.offset = offset;
    this.line = lines.length;
    this.column = column;
  }
}

const typeNames = new Set(['array', 'bool', 'f32', 'i32', 'u32', 'vec2', 'vec3', 'vec4', ...vectorTypes.keys()]);
const identifier = /^[_\p{XID_Start}][_\p{XID_Continue}]*$/u;
const tokenPattern =
  /(?:[0-9]+\.[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?f?|[0-9]+[eE][+-]?[0-9]+f?|0x[0-9a-fA-F]+[iu]?|[0-9]+[iuf]?|[_\p{XID_Start}][_\p{XID_Continue}]*|->|--|\+\+|>=|<=|==|!=|&&|\|\||[{}()\[\]@;:,.&|^~<>!=+*/%-]/uy;

function lex(source) {
  const tokens = [];
  for (let i = 0; i < source.length; ) {
    if (/[ \t\r\n]/.test(source[i])) {
      i++;
      continue;
    }
    if (source.startsWith('//', i)) {
      i += 2;
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i++;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const start = i;
      let depth = 1;
      i += 2;
      while (i < source.length && depth) {
        if (source.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (source.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
      if (depth)
        throw new WGSLError(source, start, 'unterminated block comment', 'DOE_JS_WGSL_INVALID');
      continue;
    }
    tokenPattern.lastIndex = i;
    const match = tokenPattern.exec(source);
    if (!match) throw new WGSLError(source, i, 'unsupported token');
    tokens.push({ text: match[0], pos: i });
    if (tokens.length > 16000) throw new WGSLError(source, i, 'module exceeds token limit');
    i = tokenPattern.lastIndex;
  }
  tokens.push({ text: '<end>', pos: source.length });
  return tokens;
}

const precedence = new Map([
  ['&', 1],
  ['|', 1],
  ['^', 1],
  ['||', 1],
  ['&&', 2],
  ['==', 3],
  ['!=', 3],
  ['<', 4],
  ['<=', 4],
  ['>', 4],
  ['>=', 4],
  ['+', 5],
  ['-', 5],
  ['*', 6],
  ['/', 6],
  ['%', 6],
]);

export function parseWGSL(source) {
  if (typeof source !== 'string') throw new TypeError('WGSL source must be a string');
  if (source.length > 256 * 1024) throw new WGSLError(source, 0, 'module exceeds source limit');
  const tokens = lex(source);
  let at = 0;
  const token = () => tokens[at];
  const fail = (message, pos = token().pos) => {
    throw new WGSLError(source, pos, message);
  };
  const take = (text) => {
    if (token().text !== text) return false;
    at++;
    return true;
  };
  const need = (text) => {
    if (!take(text)) fail(`expected '${text}', found '${token().text}'`);
  };
  function name() {
    const t = token();
    if (
      !identifier.test(t.text) ||
      reserved.has(t.text) ||
      t.text === '_' ||
      t.text.startsWith('__')
    )
      fail(`invalid or reserved name '${t.text}'`);
    at++;
    return t.text;
  }
  function declarationName() {
    const { pos } = token();
    const id = name();
    if (typeNames.has(id)) fail(`shadowing the predeclared type '${id}' is unsupported`, pos);
    return id;
  }
  function number() {
    const t = token();
    if (!/^(0|[1-9][0-9]*)[ui]?$/.test(t.text)) fail('expected a nonnegative integer literal');
    at++;
    const value = Number(t.text.replace(/[ui]$/, ''));
    if (!Number.isSafeInteger(value) || value > 0xffffffff) fail('integer is too large', t.pos);
    if (t.text.endsWith('i') && value > 0x7fffffff) fail('integer outside i32 range', t.pos);
    return value;
  }
  function attributes() {
    const result = new Map();
    while (take('@')) {
      const key = name();
      if (result.has(key)) fail(`duplicate @${key}`);
      const args = [];
      if (['compute', 'vertex', 'fragment'].includes(key)) {
        /* no arguments */
      } else if (['group', 'binding', 'workgroup_size', 'builtin', 'location', 'id'].includes(key)) {
        need('(');
        do {
          args.push(key === 'builtin' ? name() : key === 'workgroup_size' ? expression() : number());
        } while (take(',') && token().text !== ')');
        need(')');
      } else fail(`unsupported attribute @${key}`);
      result.set(key, args);
    }
    return result;
  }
  function parameterizedVector(spelling) {
    if (!/^vec[234]$/.test(spelling) || !take('<')) return spelling;
    const element = name();
    if (!['u32', 'i32', 'f32', 'bool'].includes(element)) fail('unsupported vector element type');
    need('>');
    return vectorType(Number(spelling[3]), element);
  }
  function interfaceAttribute() {
    const pos = token().pos;
    const attrs = attributes();
    const builtin = attrs.get('builtin');
    const location = attrs.get('location');
    if (attrs.size !== 1 || (builtin ?? location)?.length !== 1)
      fail('expected one @location or @builtin', pos);
    return builtin ? { builtin: builtin[0], pos } : { location: location[0], pos };
  }
  function arrayType(pos, depth = 0) {
    need('<');
    const element = type(true, depth + 1);
    need(',');
    const count = expression(0, 1, true);
    need('>');
    return { kind: 'array-type', element, count, pos };
  }
  function type(allowStructure = false, depth = 0) {
    if (depth > 48) fail('type nesting limit exceeded');
    const pos = token().pos;
    if (allowStructure && take('array')) return arrayType(pos, depth);
    if (allowStructure && take('ptr')) {
      need('<');
      const space = name();
      need(',');
      const pointee = type(true, depth + 1);
      const access = take(',') ? name() : 'read_write';
      need('>');
      if (!['workgroup', 'private'].includes(space) || access !== 'read_write')
        fail('unsupported pointer address space or access mode', pos);
      return { kind: 'pointer-type', space, pointee, pos };
    }
    const spelling = parameterizedVector(name());
    if (!allowStructure && !['u32', 'i32', 'f32', 'bool'].includes(spelling) && !vectorTypes.has(spelling))
      fail(`unsupported type '${spelling}'`);
    return spelling;
  }
  function compatibleChild(operator, child) {
    if (child.kind !== 'binary' || child.grouped) return true;
    if (['&', '|', '^'].includes(operator) || ['&', '|', '^'].includes(child.op))
      return operator === child.op;
    const outer = precedence.get(operator);
    const inner = precedence.get(child.op);
    if (outer <= 2 && inner <= 2) return operator === child.op;
    return !(outer >= 3 && outer <= 4 && inner >= 3 && inner <= 4);
  }

  function expression(depth = 0, minimum = 1, template = false) {
    if (depth > 64) fail('expression nesting limit exceeded');
    const { pos, text } = token();
    let node;
    if (take('(')) {
      node = expression(depth + 1);
      node.grouped = true;
      need(')');
    } else if (take('!') || take('-') || take('~') || take('&') || take('*')) {
      node = { kind: 'unary', op: text, value: expression(depth + 1, 7, template), pos };
    } else if (take('true') || take('false') || /^[0-9.]/.test(text)) {
      if (/^[0-9.]/.test(text)) at++;
      node = { kind: 'literal', text, pos };
    } else {
      const spelling = parameterizedVector(name());
      const array = spelling === 'array' ? arrayType(pos) : null;
      if (take('(')) {
        const args = [];
        if (token().text !== ')') {
          do {
            args.push(expression(depth + 1));
          } while (take(',') && token().text !== ')');
        }
        need(')');
        node = array ? { kind: 'array', array, args, pos } : { kind: 'call', name: spelling, args, pos };
      } else if (array) fail('expected array constructor arguments', pos);
      else node = { kind: 'ref', name: spelling, pos };
    }
    while (true) {
      if (take('.')) node = { kind: 'field', base: node, member: name(), pos };
      else if (take('[')) {
        const index = expression(depth + 1);
        need(']');
        node = { kind: 'index', base: node, index, pos };
      } else break;
    }
    while ((!template || token().text !== '>') && (precedence.get(token().text) ?? 0) >= minimum) {
      const op = token().text;
      at++;
      const right = expression(depth + 1, precedence.get(op) + 1, template);
      if (!compatibleChild(op, node) || !compatibleChild(op, right)) {
        fail('these WGSL operators require explicit parentheses', pos);
      }
      node = { kind: 'binary', op, left: node, right, pos };
    }
    return node;
  }
  function block(depth) {
    if (depth > 48) fail('block nesting limit exceeded');
    need('{');
    const statements = [];
    while (!take('}')) {
      const { pos, text } = token();
      if (take('const_assert')) {
        statements.push({ kind: 'const-assert', value: expression(), pos });
        need(';');
      } else if (take('const') || take('let') || take('var')) {
        const id = declarationName();
        const annotation = take(':') ? type(true) : null;
        const value = take('=') ? expression() : null;
        if (!value && (text !== 'var' || !annotation))
          fail('initializer or typed variable required');
        need(';');
        statements.push({
          kind: 'local',
          name: id,
          mutable: text === 'var', constant: text === 'const',
          annotation,
          value,
          pos,
        });
      } else if (take('if')) {
        const condition = expression();
        const yes = block(depth + 1);
        const no = take('else') ? block(depth + 1) : null;
        statements.push({ kind: 'if', condition, yes, no, pos });
      } else if (take('while')) {
        const condition = expression();
        statements.push({ kind: 'while', condition, body: block(depth + 1), pos });
      } else if (take('return') || take('break') || take('continue')) {
        const value = text === 'return' && token().text !== ';' ? expression() : null;
        need(';');
        statements.push({ kind: text, value, pos });
      } else if (take('_')) {
        need('=');
        statements.push({ kind: 'phony', value: expression(), pos });
        need(';');
      } else if (take(';')) {
        continue;
      } else {
        const target = expression();
        if (target.kind === 'call' && take(';')) {
          statements.push({ kind: 'call-statement', value: target, pos });
          continue;
        }
        need('=');
        const value = expression();
        need(';');
        statements.push({ kind: 'assign', target, value, pos });
      }
    }
    return statements;
  }

  function storageArray() {
    need('array');
    need('<');
    const scalar = type();
    if (!['u32', 'i32', 'f32'].includes(scalar)) fail('storage array requires a numeric scalar');
    const countExpression = take(',') ? expression(0, 1, true) : undefined;
    need('>');
    return { type: scalar, countExpression };
  }

  const declarations = [];
  const assertions = [];
  const structures = [];
  const bindings = [];
  const variables = [];
  const entries = [];
  const functions = [];
  while (token().text !== '<end>') {
    if (take(';')) continue;
    const pos = token().pos;
    const attrs = attributes();
    if (take('const_assert')) {
      if (attrs.size) fail('unexpected const_assert attribute', pos);
      assertions.push({ value: expression(), pos });
      need(';');
    } else if (take('const') || take('override')) {
      const overridable = tokens[at - 1].text === 'override';
      const id = attrs.get('id');
      if (attrs.size && (!overridable || attrs.size !== 1 || id?.length !== 1 || id[0] > 65535))
        fail('expected a unique 16-bit @id on an override', pos);
      const identifier = declarationName();
      const annotation = take(':') ? type(true) : null;
      const value = take('=') ? expression() : null;
      if (!value && (!overridable || !annotation)) fail('declaration requires an initializer or typed override', pos);
      need(';');
      declarations.push({ name: identifier, overridable, annotation, value, id: id?.[0], pos });
    } else if (take('struct')) {
      if (attrs.size) fail('unexpected structure attribute', pos);
      const id = declarationName();
      need('{');
      const fields = [];
      do {
        const info = token().text === '@' ? interfaceAttribute() : { pos: token().pos };
        const member = declarationName();
        if (fields.some(field => field.name === member)) fail('duplicate structure member');
        need(':');
        const array = token().text === 'array';
        fields.push({ ...info, name: member, ...(array ? storageArray() : { type: type() }), array });
      } while (take(',') && token().text !== '}');
      need('}');
      if (fields.some(field => field.array)) {
        const [field] = fields;
        if (fields.length !== 1 || field.location !== undefined || field.builtin)
          fail('storage structures currently require one unadorned scalar array', pos);
        structures.push({ name: id, member: field.name, type: field.type, countExpression: field.countExpression, pos });
      } else structures.push({ name: id, fields, pos });
    } else if (take('var')) {
      need('<');
      const space = name();
      if (space === 'workgroup' || space === 'private') {
        need('>');
        if (attrs.size) fail('unexpected attribute on a private or workgroup variable', pos);
        const identifier = declarationName();
        const annotation = take(':') ? type(true) : null;
        const value = take('=') ? expression() : null;
        if (space === 'workgroup' && value) fail('workgroup variables cannot have an initializer', pos);
        if (!value && !annotation) fail('variable requires a type or initializer', pos);
        need(';');
        variables.push({ space, name: identifier, annotation, value, pos });
        continue;
      }
      if (space === 'uniform') {
        need('>');
        if (attrs.size !== 2 || attrs.get('group')?.length !== 1 || attrs.get('binding')?.length !== 1)
          fail('uniform declarations require one @group and @binding', pos);
        const identifier = declarationName();
        need(':');
        const annotation = type(true);
        if (annotation.kind !== 'array-type' || !['vec3u', 'vec4u', 'vec3i', 'vec4i', 'vec3f', 'vec4f'].includes(annotation.element))
          fail('uniform bindings currently support fixed arrays of three- or four-component numeric vectors', pos);
        need(';');
        bindings.push({ name: identifier, group: attrs.get('group')[0], binding: attrs.get('binding')[0],
          type: annotation.element, countExpression: annotation.count, structure: null, access: 'read', bufferType: 'uniform', pos });
        continue;
      }
      if (space !== 'storage') fail('unsupported resource address space', pos);
      if (
        attrs.size !== 2 ||
        attrs.get('group')?.length !== 1 ||
        attrs.get('binding')?.length !== 1
      )
        fail('storage declarations require one @group and @binding', pos);
      const access = take(',') ? name() : 'read';
      if (access !== 'read' && access !== 'read_write') fail('unsupported storage access');
      need('>');
      const id = declarationName();
      need(':');
      const array = token().text === 'array' ? storageArray() : null;
      const spelling = array ? null : type(true);
      const valueType = typeNames.has(spelling) ? spelling : null;
      const structure = valueType ? null : spelling;
      need(';');
      bindings.push({
        name: id,
        group: attrs.get('group')[0],
        binding: attrs.get('binding')[0],
        ...array,
        valueType,
        structure,
        access,
        pos,
      });
    } else if (take('fn')) {
      const stages = ['compute', 'vertex', 'fragment'].filter(stage => attrs.has(stage));
      if (stages.length > 1) fail('expected at most one shader stage', pos);
      const stage = stages[0];
      const size = attrs.get('workgroup_size');
      if (stage === 'compute') {
        if (attrs.size !== 2 || !size || size.length > 3)
          fail('compute requires a workgroup size of up to three integers', pos);
      } else if (attrs.size !== Number(Boolean(stage))) fail('unexpected function attribute', pos);
      const id = declarationName();
      need('(');
      const inputs = [];
      if (token().text !== ')') {
        do {
          const pos = token().pos;
          const io = token().text === '@' ? interfaceAttribute() : { pos };
          const parameter = declarationName();
          need(':');
          const inputType = type(true);
          if (inputs.some(input => input.name === parameter)) fail('duplicate entry point parameter', pos);
          inputs.push({ name: parameter, ...io, type: inputType });
        } while (take(',') && token().text !== ')');
      }
      need(')');
      let output;
      if (take('->')) {
        if (stage === 'compute') fail('compute entries cannot return a value');
        const io = token().text === '@' ? interfaceAttribute() : { pos: token().pos };
        output = { ...io, type: type(true) };
      }
      (stage ? entries : functions).push({ name: id, stage, inputs, output, size, body: block(0), pos });
    } else fail('expected a storage array, structure or shader entry point', pos);
  }
  return { bindings, entries, functions, structures, declarations, variables, assertions };
}
