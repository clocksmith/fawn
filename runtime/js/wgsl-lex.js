// WGSL tokens. Template lists are discovered while scanning, so the parser never has to
// guess whether '<' opens a template list or compares two values.
import { WGSLError } from './wgsl-error.js';

const KEYWORDS = new Set(('alias break case const const_assert continue continuing default diagnostic discard ' +
  'else enable false fn for if let loop override requires return struct switch true var while').split(' '));

const RESERVED = new Set(`
NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become cast catch
class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast
consteval constexpr constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum
explicit export extends extern external fallthrough filter final finally friend from fxgroup get goto
groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match
mediump meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent
noncoherent noperspective null nullptr of operator package packoffset partition pass patch pixelfragment
precise precision premerge priv protected pub public readonly ref regardless register reinterpret_cast
require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std
subroutine super target template this thread_local throw trait try type typedef typeid typename typeof
union unless unorm unsafe unsized use using varying virtual volatile wgsl where with writeonly yield
`.trim().split(/\s+/));

const HEX_FLOAT = new RegExp('0[xX](?:[0-9a-fA-F]*\\.[0-9a-fA-F]+(?:[pP][+-]?[0-9]+[fh]?)?' +
  '|[0-9a-fA-F]+\\.[0-9a-fA-F]*(?:[pP][+-]?[0-9]+[fh]?)?|[0-9a-fA-F]+[pP][+-]?[0-9]+[fh]?)', 'y');
const HEX_INT = /0[xX][0-9a-fA-F]+[iu]?/y;
const DEC_FLOAT = new RegExp('(?:[0-9]*\\.[0-9]+(?:[eE][+-]?[0-9]+)?[fh]?|[0-9]+\\.[0-9]*(?:[eE][+-]?[0-9]+)?[fh]?' +
  '|[0-9]+[eE][+-]?[0-9]+[fh]?|(?:0|[1-9][0-9]*)[fh])', 'y');
const DEC_INT = /(?:0|[1-9][0-9]*)[iu]?/y;
const UNICODE_NAME = /[_\p{XID_Start}][\p{XID_Continue}]*/uy;

const NAME_START = 1, NAME_PART = 2, DIGIT = 4, BLANK = 8, BREAK = 16;
const CLASS = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
  const char = String.fromCharCode(c);
  if (/[a-zA-Z_]/.test(char)) CLASS[c] = NAME_START | NAME_PART;
  else if (/[0-9]/.test(char)) CLASS[c] = NAME_PART | DIGIT;
  else if (char === ' ' || char === '\t') CLASS[c] = BLANK;
  else if (/[\n\v\f\r]/.test(char)) CLASS[c] = BLANK | BREAK;
}
const NEXT_LINE = 0x85, LEFT_MARK = 0x200e, RIGHT_MARK = 0x200f, LINE_SEPARATOR = 0x2028, PARAGRAPH_SEPARATOR = 0x2029;
function charClass(c) {
  if (c < 128) return CLASS[c];
  if (c === NEXT_LINE || c === LINE_SEPARATOR || c === PARAGRAPH_SEPARATOR) return BLANK | BREAK;
  return c === LEFT_MARK || c === RIGHT_MARK ? BLANK : 0;
}

const SYMBOLS = ['<<=', '>>=', '&&', '||', '->', '==', '!=', '>=', '<=', '<<', '>>', '++', '--', '+=', '-=', '*=',
  '/=', '%=', '&=', '|=', '^=', '@', '/', '!', '[', ']', '{', '}', ':', ',', '=', '>', '<', '%', '-', '.', '+',
  '|', '(', ')', ';', '*', '~', '^', '&'];
const SYMBOLS_BY_START = new Map();
for (const symbol of SYMBOLS) {
  const list = SYMBOLS_BY_START.get(symbol.charCodeAt(0));
  if (list) list.push(symbol);
  else SYMBOLS_BY_START.set(symbol.charCodeAt(0), [symbol]);
}

// The longest symbol comes first in each list.
function symbolAt(source, at, first) {
  const candidates = SYMBOLS_BY_START.get(first);
  if (!candidates) return undefined;
  for (let i = 0; i < candidates.length; i++) {
    if (candidates[i].length === 1 || source.startsWith(candidates[i], at)) return candidates[i];
  }
  return undefined;
}

const TEMPLATE_START = '<t', TEMPLATE_END = 't>';

// Token kinds are the symbol or keyword itself, or 'name', 'int', 'float', '_', '<t', 't>' and 'end'.
function tokenize(source) {
  const kinds = [], positions = [], texts = [];
  const pending = [];
  const length = source.length;
  let depth = 0;
  let at = 0;
  const fail = (offset, message) => { throw new WGSLError(source, offset, message); };
  function push(kind, position, text) {
    kinds.push(kind);
    positions.push(position);
    texts.push(text);
  }
  function match(pattern) {
    pattern.lastIndex = at;
    return pattern.test(source) ? pattern.lastIndex - at : 0;
  }
  function blockComment() {
    const start = at;
    let level = 1;
    at += 2;
    while (level) {
      const c = source.charCodeAt(at);
      if (at >= length) fail(start, 'unterminated block comment');
      if (c === 0) fail(at, 'a null code point is not valid WGSL text');
      if (c === 0x2a && source.charCodeAt(at + 1) === 0x2f) { level--; at += 2; }
      else if (c === 0x2f && source.charCodeAt(at + 1) === 0x2a) { level++; at += 2; }
      else at++;
    }
  }
  function skipBlank() {
    while (at < length) {
      const c = source.charCodeAt(at);
      if (charClass(c) & BLANK) at++;
      else if (c === 0x2f && source.charCodeAt(at + 1) === 0x2f) {
        while (at < length && !(charClass(source.charCodeAt(at)) & BREAK)) {
          if (source.charCodeAt(at) === 0) fail(at, 'a null code point is not valid WGSL text');
          at++;
        }
      } else if (c === 0x2f && source.charCodeAt(at + 1) === 0x2a) blockComment();
      else break;
    }
  }
  function name() {
    const start = at;
    let c = source.charCodeAt(at);
    while (c < 128 && CLASS[c] & NAME_PART) c = source.charCodeAt(++at);
    if (c >= 128 && !(charClass(c) & BLANK)) {
      at = start;
      const size = match(UNICODE_NAME);
      if (!size) fail(start, 'invalid character');
      at += size;
    }
    const text = source.slice(start, at);
    if (text === '_' || KEYWORDS.has(text)) push(text, start, text);
    else {
      if (RESERVED.has(text)) fail(start, `'${text}' is a reserved word`);
      if (text.startsWith('__')) fail(start, 'identifiers must not start with two underscores');
      push('name', start, text);
    }
    skipBlank();
    if (source.charCodeAt(at) === 0x3c) {
      const next = source.charCodeAt(at + 1);
      if (next === 0x3c || next === 0x3d) return;
      pending.push(kinds.length, depth);
      push('<', at++, '<');
    }
  }
  function number() {
    let kind = 'float';
    const hex = source.charCodeAt(at) === 0x30 && (source.charCodeAt(at + 1) | 0x20) === 0x78;
    let size = match(hex ? HEX_FLOAT : DEC_FLOAT);
    if (!size) {
      kind = 'int';
      size = match(hex ? HEX_INT : DEC_INT);
    }
    if (!size) fail(at, 'malformed numeric literal');
    push(kind, at, source.slice(at, at + size));
    at += size;
    if (at < length && charClass(source.charCodeAt(at)) & NAME_PART) fail(at, 'malformed numeric literal');
  }
  function closeNesting() {
    while (pending.length && pending[pending.length - 1] >= depth) pending.length -= 2;
  }
  function symbol(c) {
    if (c === 0x3e && pending.length && pending[pending.length - 1] === depth) {
      kinds[pending[pending.length - 2]] = TEMPLATE_START;
      pending.length -= 2;
      push(TEMPLATE_END, at++, '>');
      return;
    }
    const text = symbolAt(source, at, c);
    if (!text) fail(at, c === 0 ? 'a null code point is not valid WGSL text' : 'invalid character');
    push(text, at, text);
    at += text.length;
    switch (text) {
      case '(': case '[': depth++; break;
      case ')': case ']':
        closeNesting();
        depth = Math.max(0, depth - 1);
        break;
      case '&&': case '||': closeNesting(); break;
      case '=': case ';': case '{': case ':': case '+=': case '-=': case '*=': case '/=': case '%=':
      case '&=': case '|=': case '^=': case '<<=': case '>>=':
        depth = 0;
        pending.length = 0;
        break;
      default:
    }
  }
  for (;;) {
    skipBlank();
    if (at >= length) break;
    const c = source.charCodeAt(at);
    const type = charClass(c);
    if (type & NAME_START || c >= 128) name();
    else if (type & DIGIT || (c === 0x2e && CLASS[source.charCodeAt(at + 1) & 127] & DIGIT &&
        source.charCodeAt(at + 1) < 128)) number();
    else symbol(c);
  }
  push('end', length, 'end of source');
  return { kinds, positions, texts };
}

export { TEMPLATE_END, TEMPLATE_START, tokenize };
