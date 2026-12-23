// Shaders that read, write and copy whole vectors, matrices, arrays and structures through pointers, for each
// address space. The C runtime has the same cases in runtime/c/native/tests/whole_object_pointers.c.
const SLOTS = [
  'before any write',
  'let pointer',
  'forwarded parameter',
  'written by a function',
  'returned by a function',
  'pointer to pointer',
  'copy in a local',
  'one part written',
  'one part returned',
  'the part before',
  'the part after',
];
const STAYS_ZERO = new Set(['before any write', 'the part before', 'the part after']);
const POISON = 0x5a5a5a5a;
const PARTS = 3, SELECTED_PART = 1;
const ROW_WORDS = 4;

// Each type with a map of its words: 'x' holds data and '.' is padding, which a copy may skip.
const ITEM = 'xxx.xxx.xxx.x...';
const SHAPES = [
  ['vec3u', 'xxx.'],
  ['mat4x2f', 'xxxxxxxx'],
  ['mat3x3f', 'xxx.xxx.xxx.'],
  ['array<u32, 5>', 'xxxxx'],
  ['array<vec4f, 3>', 'xxxxxxxxxxxx'],
  ['array<vec3u, 2>', 'xxx.xxx.'],
  ['array<array<vec2u, 3>, 2>', 'xxxxxxxxxxxx'],
  ['array<mat2x3f, 2>', 'xxx.xxx.xxx.xxx.'],
  ['Flat', 'x...xxx.xxxx', 'struct Flat { a: u32, b: vec3f, c: array<vec2u, 2> }'],
  [
    'Nested',
    `x...${ITEM}${ITEM}xxxx`,
    'struct Item { m: mat3x3f, k: u32 } struct Nested { a: u32, items: array<Item, 2>, m: mat2x2f }',
  ],
];

const declare = prefix => `${prefix} first: T; ${prefix} second: T; ${prefix} third: T; ${prefix} outer: Outer;`;
const storage = ['first: T', 'second: T', 'third: T', 'outer: Outer']
  .map((variable, i) => `@group(0) @binding(${i + 3}) var<storage, read_write> ${variable};`).join('\n');
const SPACES = [
  { space: 'private', pointer: 'private, T', module: declare('var<private>'), local: '' },
  { space: 'workgroup', pointer: 'workgroup, T', module: declare('var<workgroup>'), local: '' },
  { space: 'function', pointer: 'function, T', module: '', local: declare('var') },
  { space: 'storage', pointer: 'storage, T, read_write', module: storage, local: '' },
];

const FUNCTIONS = `
struct Outer { head: u32, parts: array<T, ${PARTS}> }
@group(0) @binding(0) var<storage, read> source: T;
@group(0) @binding(1) var<storage, read_write> results: array<T, ${SLOTS.length}>;
@group(0) @binding(2) var<uniform> selected: u32;
fn give(p: P) -> T { return *p; }
fn fill(p: P) { *p = source; }
fn publish(p: P) { results[2] = *p; }
fn forward(p: P) { publish(p); }
fn copy(into: P, origin: P) { *into = *origin; }
fn local_copy(p: P) -> T { var value = *p; let again = &value; return *again; }`;
const STATEMENTS = `
  results[0] = first; let p = &first; *p = source; results[1] = *p;
  forward(&first);
  fill(&second); results[3] = second; results[4] = give(&second);
  copy(&third, &first); results[5] = third; results[6] = local_copy(&third);
  fill(&outer.parts[selected]); results[7] = outer.parts[selected];
  results[8] = give(&outer.parts[selected]);
  results[9] = outer.parts[selected - 1u]; results[10] = outer.parts[selected + 1u];`;

function wholeObjectCase({ space, pointer, module, local }, [type, map, declarations = '']) {
  const { length } = map;
  const values = new Uint32Array(Float32Array.from(map, (_, i) => i + 1).buffer);
  const code = `${declarations}\nalias T = ${type}; alias P = ptr<${pointer}>;\n${FUNCTIONS}\n${module}
@compute @workgroup_size(1) fn main() {\n  ${local}${STATEMENTS}\n}\n`;
  const objects = space === 'storage' ? [length, length, length, ROW_WORDS + PARTS * length] : [];
  const buffers = [values, new Uint32Array(SLOTS.length * length).fill(POISON), Uint32Array.of(SELECTED_PART, 0, 0, 0),
    ...objects.map(words => new Uint32Array(words))];
  const wrongSlots = words => SLOTS.filter((name, slot) => [...map].some((mark, i) =>
    mark === 'x' && words[slot * length + i] !== (STAYS_ZERO.has(name) ? 0 : values[i])));
  return { type, code, buffers, options: { result: 1, uniforms: [2] }, wrongSlots };
}

const wholeObjectCases = () =>
  SPACES.map(item => ({ space: item.space, cases: SHAPES.map(shape => wholeObjectCase(item, shape)) }));

export { wholeObjectCases };
