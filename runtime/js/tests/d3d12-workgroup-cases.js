// Read back every result. Swapping dimensions can compile and still alias different rows.
import assert from 'node:assert/strict';
import { computeSetup, createBuffer, dispatch, inPass, readWords, submit } from './d3d12-fixture.js';

const OUTPUT = '@group(0) @binding(0) var<storage, read_write> out: array<u32>;';
const GRID = 'alias Row = array<u32, 3>; alias Grid = array<Row, 2>; var<workgroup> tile: Grid;';
const FILL = 'tile = Grid(Row(1, 2, 3), Row(4, 5, 6));';
const MAIN = '@compute @workgroup_size(1) fn main()';
const lanes = count => `@compute @workgroup_size(${count}) fn main(@builtin(local_invocation_index) i: u32)`;
const words = (count, value) => Array.from({ length: count }, (_, i) => value(i));
const floats = (count, value) => [...new Uint32Array(Float32Array.from(words(count, value)).buffer)];

function check(name, shader, expected, constants) {
  return [`workgroup arrays: ${name}`, async driver => {
    const output = createBuffer(driver, expected.length * 4);
    const { pipeline, group } = computeSetup(driver, `${OUTPUT}\n${shader}`, [{ buffer: output }], constants);
    submit(driver, ...inPass(...dispatch(pipeline, group)));
    assert.deepEqual(await readWords(driver, output, expected.length), expected);
  }];
}

const WORKGROUP_CASES = [
  check('row and column order', `${GRID} ${MAIN} {
    tile[0][2] = 19; tile[1][0] = 31;
    out[0] = tile[0][2]; out[1] = tile[1][0]; out[2] = tile[1][2];
  }`, [19, 31, 0]),
  check('a whole-array load takes a copy', `${GRID} ${MAIN} {
    ${FILL} let a = tile; tile = Grid();
    out[0] = a[0][2]; out[1] = a[1][0]; out[2] = tile[1][1];
  }`, [3, 4, 0]),
  check('row load and assignment', `${GRID} ${MAIN} {
    ${FILL} let a = tile[1]; tile[0] = a; tile[1] = Row(15, 20, 30);
    out[0] = tile[0][1]; out[1] = tile[1][0]; out[2] = a[2];
  }`, [5, 15, 6]),
  check('pointer to the whole array', `${GRID}
    fn writeLast(p: ptr<workgroup, Grid>) { (*p)[1][2] = 71; }
    ${MAIN} { writeLast(&tile); out[0] = tile[1][2]; }`, [71]),
  check('workgroupUniformLoad returns an independent value', `${GRID} ${MAIN} {
    ${FILL} let a = workgroupUniformLoad(&tile); tile[0][1] = 91;
    out[0] = a[0][1]; out[1] = a[1][2]; out[2] = tile[0][1];
  }`, [2, 6, 91]),
  check('structure elements keep their array members', `
    struct Part { values: array<u32, 3>, tag: u32 }
    var<workgroup> tile: array<Part, 2>;
    ${MAIN} {
      tile[1] = Part(array<u32, 3>(1, 3, 7), 41); let p = tile[1];
      out[0] = p.values[2]; out[1] = tile[1].tag; out[2] = tile[0].values[1];
    }`, [7, 41, 0]),
  check('atomic elements', `var<workgroup> tile: array<array<atomic<u32>, 3>, 2>;
    ${MAIN} {
      out[0] = atomicAdd(&tile[1][2], 9u);
      out[1] = atomicLoad(&tile[1][2]); out[2] = atomicLoad(&tile[0][2]);
    }`, [0, 9, 0]),
  check('specialized outer extent', `override n: u32 = 2; var<workgroup> tile: array<array<u32, 2>, n>;
    ${MAIN} { tile[n - 1u][1] = n + 100u; out[0] = tile[4][1]; out[1] = tile[1][1]; }`, [105, 0], { n: 5 }),
  check('long rows copied in loops', `alias R = array<u32, 32>; var<workgroup> tile: array<R, 2>;
    ${MAIN} {
      tile[1][31] = 7; tile[1][3] = 11; let before = tile;
      tile[0] = tile[1]; tile[1] = R();
      out[0] = before[1][31]; out[1] = tile[0][3]; out[2] = tile[1][31];
    }`, [7, 11, 0]),
  check('private arrays and workgroup structures', `
    var<private> a: array<u32, 2>; struct Nested { values: array<u32, 2> } var<workgroup> n: Nested;
    ${MAIN} { a[0] = 12; n.values[1] = a[0] + 8u; out[0] = n.values[0]; out[1] = n.values[1]; }`, [0, 20]),
  check('three distinct dimensions across lanes', `var<workgroup> t: array<array<array<u32, 5>, 3>, 2>;
    ${lanes(30)} {
      t[i / 15u][(i / 5u) % 3u][i % 5u] = i * 7u + 1u;
      workgroupBarrier();
      out[i] = t[1u - i / 15u][2u - (i / 5u) % 3u][4u - i % 5u];
    }`, words(30, i => (29 - i) * 7 + 1)),
  check('dynamic indexing into a copied vector row', `var<workgroup> t: array<array<vec3f, 4>, 3>;
    ${lanes(12)} {
      t[i / 4u][i % 4u] = vec3f(f32(i), f32(i) + 0.5, 2.0);
      workgroupBarrier();
      var r = t[i / 4u]; r[1].y = 9.0;
      let v = r[(i + 1u) % 4u]; out[i] = bitcast<u32>(v.x + v.y * v.z);
    }`, floats(12, i => {
      const next = i % 4 === 3 ? i - 3 : i + 1;
      return next + 2 * (next % 4 === 1 ? 9 : next + 0.5);
    })),
  check('matrix elements', `var<workgroup> t: array<array<mat3x2f, 2>, 3>;
    ${lanes(6)} {
      t[i / 2u][i % 2u] = mat3x2f(f32(i), 1.0, 2.0, 3.0, 4.0, f32(i) * 0.25);
      workgroupBarrier();
      t[i / 2u][i % 2u][1][0] = f32(i) + 0.125;
      let m = t[i / 2u][i % 2u];
      out[i] = bitcast<u32>(dot(m * vec3f(1, 2, 3), vec2f(1, 10)));
    }`, floats(6, i => 82.25 + 10.5 * i)),
  check('a copy of boolean rows', `var<workgroup> t: array<array<bool, 3>, 2>;
    ${lanes(6)} {
      t[i / 3u][i % 3u] = (i & 1u) == 1u; workgroupBarrier();
      let c = t; out[i] = select(5u, 8u, c[1u - i / 3u][i % 3u]);
    }`, [8, 5, 8, 5, 8, 5]),
  check('pointer to a row selected by another lane', `alias R = array<vec4u, 4>; var<workgroup> t: array<R, 3>;
    fn fill(p: ptr<workgroup, R>, k: u32) { (*p)[k] = vec4u(k, k + 1u, k * k, 99u); }
    fn sum(p: ptr<workgroup, R>) -> u32 {
      var s = 0u;
      for (var k = 0u; k < 4u; k++) { let v = (*p)[k]; s += v.x + v.y * 3u + v.z; }
      return s;
    }
    ${lanes(12)} {
      fill(&t[i / 4u], i % 4u); workgroupBarrier();
      out[i] = sum(&t[(i / 4u + 1u) % 3u]) + i;
    }`, words(12, i => 50 + i)),
  check('an out-of-range write cannot reach another array', `
    var<workgroup> tile: array<array<u32, 4>, 2>;
    var<workgroup> guard: array<array<u32, 4>, 2>;
    ${lanes(8)} {
      guard[i / 4u][i % 4u] = 1000u + i; tile[i / 4u][i % 4u] = i + 1u;
      workgroupBarrier();
      if i == 0u { tile[i + 7u][i + 90u] = 5u; }
      workgroupBarrier();
      out[i] = guard[i / 4u][i % 4u];
      if i == 0u { out[8] = tile[1][3]; }
    }`, [...words(8, i => 1000 + i), 5]),
];

// Alternate writes to 16 KiB of shared memory with reads from fresh workgroups in one pass.
// Count both dispatches so that a dropped dispatch cannot look like a successful zero read.
const REPEATS = 200, GROUPS = 16, LANES = 64;
const COUNTERS = '@group(0) @binding(0) var<storage, read_write> counts: array<atomic<u32>>;';
const DIRTY = `${COUNTERS} var<workgroup> d: array<u32, 4096>;
  ${lanes(LANES)} {
    for (var k = 0u; k < 64u; k++) { d[i * 64u + k] = 0xdeadbeefu; }
    workgroupBarrier();
    atomicAdd(&counts[2], u32(d[(i * 67u) % 4096u] == 0xdeadbeefu));
  }`;

for (const [name, type, width, nonzero] of [
  ['scalar rows', 'array<array<u32, 16>, 64>', 16, 't[i][k] != 0u'],
  ['vector planes', 'array<array<array<vec4f, 4>, 8>, 8>', 4, 'any(t[i / 8u][i % 8u][k] != vec4f())'],
]) {
  const read = `${COUNTERS} var<workgroup> t: ${type};
    ${lanes(LANES)} {
      for (var k = 0u; k < ${width}u; k++) { if (${nonzero}) { atomicAdd(&counts[0], 1u); } }
      atomicAdd(&counts[1], 1u);
    }`;
  WORKGROUP_CASES.push([`workgroup arrays: zero-initialize ${name} between dispatches`, async driver => {
    const output = createBuffer(driver, 12);
    const commands = [DIRTY, read].flatMap(code => {
      const { pipeline, group } = computeSetup(driver, code, [{ buffer: output }]);
      return dispatch(pipeline, group, [GROUPS]);
    });
    submit(driver, ...inPass(...Array(REPEATS).fill(commands).flat()));
    const total = REPEATS * GROUPS * LANES;
    assert.deepEqual(await readWords(driver, output, 3), [0, total, total]);
  }]);
}

export { WORKGROUP_CASES };
