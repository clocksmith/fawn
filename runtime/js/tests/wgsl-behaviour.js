// Small compute shaders whose exact results follow from the WGSL text. Each writes `out`, which starts filled
// with FILL, and may read `data`, which starts as DATA. A test runs them on a device and compares every word.
const FILL = 0xaaaaaaaa;
const OUTPUT_WORDS = 16;
const DATA = Uint32Array.of(5, 0xfffffffd, 7, 0x80000000, 3, 1, 0, 9);
const HEAD = `
@group(0) @binding(0) var<storage, read_write> out: Out;
@group(0) @binding(1) var<storage, read> data: array<u32>;
`;
const WORDS = `${HEAD}alias Out = array<u32, ${OUTPUT_WORDS}>;\n`;
const bits = value => new Uint32Array(Float32Array.of(value).buffer)[0];
const main = body => `@compute @workgroup_size(1) fn main() {\n${body}\n}`;
const signed = value => value >>> 0;

const BEHAVIOURS = [
  { name: 'signed arithmetic wraps, and division never traps', code: `${WORDS}${main(`
    let big = bitcast<i32>(data[3]); let zero = i32(data[6]); let minus = bitcast<i32>(data[1]) + 2;
    out[0] = u32(big - 1); out[1] = u32(-big); out[2] = u32(big * 3); out[3] = u32(big / minus);
    out[4] = u32(big % minus);
    out[5] = u32(7 / zero); out[6] = u32(7 % zero); out[7] = data[0] / data[6]; out[8] = u32(bitcast<i32>(data[1]) % 2);
    out[9] = u32(big << (data[0] + 27u)); out[10] = u32(big >> data[0]); out[11] = u32(abs(big));`)}`,
  expected: [0x7fffffff, 0x80000000, 0x80000000, 0x80000000, 0, 7, 0, 5, signed(-1), 0x80000000, 0xfc000000,
    0x80000000] },

  { name: 'conversions of floats clamp to the integer range', code: `${WORDS}${main(`
    let f = f32(data[0]) * 1e20; out[0] = u32(i32(f)); out[1] = u32(i32(-f)); out[2] = u32(f); out[3] = u32(-f);
    out[4] = u32(bool(data[6])); out[5] = u32(bool(data[0])); out[6] = bitcast<u32>(f32(bool(data[0])));`)}`,
  expected: [0x7fffff80, 0x80000000, 0xffffff00, 0, 0, 1, bits(1)] },

  { name: 'stores leave padding alone', code: `${HEAD}
    struct Inner { v: vec3f, }
    struct Out { a: vec3f, @align(16) b: Inner, m: mat2x3f, c: vec3u, d: u32, }
    ${main(`let one = f32(data[5]); var whole: Out; whole.a = vec3f(one); whole.b.v = vec3f(one);
    whole.m = mat2x3f(vec3f(one), vec3f(one)); whole.c = vec3u(1); whole.d = 2; out = whole;`)}`,
  expected: [bits(1), bits(1), bits(1), FILL, bits(1), bits(1), bits(1), FILL, bits(1), bits(1), bits(1), FILL,
    bits(1), bits(1), bits(1), FILL, 1, 1, 1, 2] },

  { name: 'a vec3 and the scalar in its fourth lane stay apart', code: `${HEAD}
    struct Out { v: vec3u, s: u32, list: array<vec3u, 2>, }
    ${main('out.s = 9; out.v = vec3u(1, 2, 3); out.v[data[5]] = 7; out.list[data[5]] = out.v.zyx; out.list[0].y = out.s;')}`,
  expected: [1, 7, 3, 9, FILL, 9, FILL, FILL, 3, 7, 1, FILL] },

  { name: 'indices outside an array stay inside the buffer', code: `${WORDS}
    var<private> table: array<u32, 4>;
    ${main(`for (var i = 0u; i < 4; i++) { table[i] = 10 + i; }
    out[0] = table[data[7]]; table[bitcast<i32>(data[1])] = 50; out[1] = table[3];
    out[2] = data[data[7]]; out[3] = data[bitcast<i32>(data[1])]; var v = vec4u(1, 2, 3, 4); v[data[7]] = 8;
    out[4] = v.w;
    let fixed = array(6u, 7u, 8u); out[5] = fixed[data[7]]; out[6] = arrayLength(&data); out[data[1]] = 77;`)}`,
  expected: [13, 50, 9, 9, 8, 8, 8, FILL, FILL, FILL, FILL, FILL, FILL, FILL, FILL, 77],
  // Where the device bounds storage buffers itself, a read past the end may give zero and a write there may do nothing.
  alternatives: { 2: 0, 3: 0, 15: FILL } },

  { name: 'continuing blocks run after continue and see the variables of the body', code: `${WORDS}${main(`
    var sum = 0u; var i = 0u;
    loop {
      let twice = i * 2; var extra = data[4];
      switch i { case 1: { continue; } case 3 { extra = 100; } default {} }
      if i == 2 { continue; }
      sum += 1;
      continuing { sum += twice + extra; i++; break if i == 5; }
    }
    out[0] = sum;
    var count = 0u;
    for (var a = 0u; a < 4; a++) {
      for (var b = 0u; ; b += 2) { if b > a { break; } if (a + b) % 3 == 0 { continue; } count += a * 10 + b; }
    }
    out[1] = count;
    var n = 0u; while true { n++; if n < 5 { continue; } break; } out[2] = n;`)}`,
  // i:      0    1    2    3      4       twice + extra each round, plus one for rounds 0, 3 and 4
  expected: [(0 + 3) + (2 + 3) + (4 + 3) + (6 + 100) + (8 + 3) + 3, 10 + 20 + 22 + 32, 5] },

  { name: 'operands run from left to right, and logical operators stop early', code: `${WORDS}
    var<private> calls: u32;
    fn next(k: u32) -> u32 { calls = calls * 10 + k; return calls; }
    fn yes(k: u32) -> bool { calls = calls * 10 + k; return true; }
    ${main(`out[0] = calls + next(1) * 1000 + calls; let skip = data[6] == 1 && yes(2);
    let ran = data[6] == 0 && yes(3);
    let also = data[6] == 0 || yes(4); out[1] = calls; out[2] = select(0u, 1u, !skip && ran && also);
    var v = vec3u(1, 2, 3); let p = &v; (*p).y += next(5); out[3] = v.y; v = v.zxy;
    out[4] = v.x * 100 + v.y * 10; calls = 0;
    var a = array(1u, 2u, 3u); a[next(1)] += next(2); out[5] = a[1]; a[calls - 12] *= 4; out[6] = a[0];`)}`,
  expected: [1001, 13, 1, 137, 310, 14, 4] },

  { name: 'bit built-ins follow WGSL at their edges', code: `${WORDS}${main(`
    let zero = data[6]; let high = data[3]; let minus = bitcast<i32>(data[1]);
    out[0] = firstLeadingBit(zero); out[1] = firstLeadingBit(high); out[2] = u32(firstLeadingBit(minus));
    out[3] = firstTrailingBit(zero);
    out[4] = countLeadingZeros(zero); out[5] = countTrailingZeros(zero);
    out[6] = extractBits(data[1], data[6], data[7] * 5);
    out[7] = u32(extractBits(minus, 1u, data[5])); out[8] = extractBits(data[1], data[7] + 23, 4u);
    out[9] = insertBits(zero, 0xffu, 28u, data[7]);
    out[10] = reverseBits(data[5]); out[11] = countOneBits(data[1]); out[12] = u32(sign(minus));
    out[13] = dot(vec3u(1, 2, 3), vec3u(data[0]));
    out[14] = pack4xI8(vec4i(-1, 2, 300, minus)); out[15] = u32(dot4I8Packed(0xff010203u, data[5]));`)}`,
  expected: [0xffffffff, 31, 1, 0xffffffff, 32, 32, 0xfffffffd, 0, 0, 0xf0000000, 0x80000000, 31, 0xffffffff,
    30, 0xfd2c02ff, 3] },

  { name: 'float built-ins split and scale exactly', code: `${WORDS}${main(`
    let x = -f32(data[0]) - 0.25; let m = modf(x); let f = frexp(x);
    out[0] = bitcast<u32>(m.fract); out[1] = bitcast<u32>(m.whole); out[2] = bitcast<u32>(f.fract); out[3] = u32(f.exp);
    out[4] = bitcast<u32>(ldexp(f.fract, f.exp)); out[5] = bitcast<u32>(x % 2);
    out[6] = bitcast<u32>(round(f32(data[0]) * 0.5));
    out[7] = bitcast<u32>(quantizeToF16(f32(data[5]) + 0.0001)); out[8] = pack2x16float(vec2f(1, x));
    out[9] = pack4x8unorm(vec4f(0, 1, 0.5, 2));
    out[10] = bitcast<u32>(saturate(x)); out[11] = bitcast<u32>(clamp(x, -1.5, 2.5));
    out[12] = bitcast<u32>(length(x));`)}`,
  expected: [bits(-0.25), bits(-5), bits(-5.25 / 8), 3, bits(-5.25), bits(-1.25), bits(2), bits(1), 0xc5403c00,
    0xff80ff00, 0, bits(-1.5), bits(5.25)] },

  { name: 'matrices multiply by columns', code: `${HEAD}
    struct Out { m: mat2x3f, v: vec3f, w: vec2f, t: f32 }
    ${main(`let a = mat2x3f(1, 2, 3, 4, 5, 6); var b = mat2x2f(1, 0, 1, f32(data[4]));
    b[data[5]][0] = 2; out.m = a * b; out.v = a * vec2f(1, 2); out.w = vec3f(1, 0, 1) * a;
    out.t = determinant(b) + transpose(a)[2][1];`)}`,
  expected: [1, 2, 3].map(bits).concat(FILL, [14, 19, 24].map(bits), FILL, [9, 12, 15].map(bits), FILL,
    [4, 10].map(bits), bits(9)) },

  { name: 'atomics return the old value', code: `${HEAD}
    struct Out { a: atomic<u32>, b: atomic<i32>, r: array<u32, 10> }
    var<workgroup> w: array<atomic<u32>, 2>;
    ${main(`atomicStore(&out.a, 5); atomicStore(&out.b, -2);
    out.r[0] = atomicAdd(&out.a, 3); out.r[1] = atomicSub(&out.a, 1); out.r[2] = atomicMax(&out.a, 20);
    out.r[3] = u32(atomicMin(&out.b, -9));
    out.r[4] = atomicExchange(&out.a, 6); out.r[5] = atomicXor(&out.a, 3);
    out.r[6] = atomicLoad(&w[1]) + atomicAdd(&w[data[7]], 4) + atomicLoad(&w[1]);
    let miss = atomicCompareExchangeWeak(&out.a, 99, 1); out.r[7] = miss.old_value; out.r[8] = u32(miss.exchanged);
    loop { let hit = atomicCompareExchangeWeak(&out.a, 5, 42);
      if hit.exchanged { out.r[9] = hit.old_value; break; } }`)}`,
  expected: [42, signed(-9), 5, 8, 7, signed(-2), 20, 6, 4, 5, 0, 5] },

  { name: 'pointers reach through functions, and values are copied', code: `${WORDS}
    struct P { list: array<vec2u, 3>, n: u32 }
    var<private> g: P; var<workgroup> w: array<P, 2>;
    fn bump(p: ptr<function, vec2u>, k: u32) { (*p).y += k; }
    fn put(p: ptr<private, P>, i: u32, v: u32) -> u32 { (*p).list[i].x = v; return (*p).list[2].x; }
    fn whole(f: ptr<function, P>, h: ptr<private, P>, s: ptr<workgroup, P>) { let t = *f; *f = *h; *h = *s; *s = t; }
    fn deep(p: ptr<workgroup, array<P, 2>>, i: u32) { let q = &(*p)[i]; (*q).n = 31; (*q).list[i] = vec2u(8, 9); }
    fn total(p: P, i: u32) -> u32 { return p.list[i].x + p.n; }
    ${main(`var v = vec2u(1, 2); bump(&v, 5); bump(&v, 1); out[0] = v.y; out[1] = put(&g, data[7], 12);
    out[2] = g.list[2].x;
    let copy = g; g.n = 100; out[3] = total(copy, data[7]); out[4] = total(g, 2); deep(&w, data[5]);
    out[5] = w[1].n + w[0].n; out[6] = w[1].list[1].y;
    var f = P(array(vec2u(1, 2), vec2u(3, 4), vec2u(5, 6)), 7); whole(&f, &g, &w[1]);
    out[7] = f.n + f.list[2].x; out[8] = g.n + g.list[1].x; out[9] = w[1].n + w[1].list[2].y;`)}`,
  expected: [8, 12, 12, 12, 112, 31, 9, 112, 39, 13] },

  { name: 'a pointer that a function never uses does not undo a write to the same variable', code: `${WORDS}
    struct S { n: u32 }
    fn first(p: ptr<function, u32>, unused: ptr<function, u32>) { let q = &*unused; *p = 42; }
    fn second(unused: ptr<function, u32>, p: ptr<function, u32>) { let q = &*unused; *p = 43; }
    fn through(p: ptr<function, S>, unused: ptr<function, S>) { (*p).n = 44; }
    fn both(p: ptr<function, S>) { through(p, p); }
    ${main(`var x = data[0]; first(&x, &x); out[0] = x; second(&x, &x); out[1] = x;
    var s = S(data[1]); both(&s); out[2] = s.n;`)}`,
  expected: [42, 43, 44] },

  { name: 'operands are read from left to right, their indices too', code: `${WORDS}
    struct S { list: array<u32, 3>, }
    var<private> g: array<u32, 3>; var<workgroup> w: S;
    fn bump(p: ptr<function, u32>) -> u32 { *p += 1u; return *p; }
    ${main(`var i = 0u; out[0] = data[i] + 10u * bump(&i); out[1] = i;
    g = array(1u, 2u, 3u); i = 0u; out[2] = g[i] + 10u * bump(&i);
    w.list = array(4u, 5u, 6u); i = 1u; out[3] = w.list[i] + 10u * bump(&i);
    var l = array(vec2u(7, 8), vec2u(9, 10)); i = 0u; out[4] = l[i].y + 10u * bump(&i);
    out[5] = 7u; i = 5u; out[6] = out[i] + 10u * bump(&i);
    i = 0u; let pair = vec2u(data[i], bump(&i)); out[7] = pair.x; out[8] = pair.y;
    i = 4u; out[9] = data[data[i] + 1u] + 10u * bump(&i);`)}`,
  expected: [15, 1, 11, 25, 18, 7, 67, 5, 1, 53] },

  { name: 'a limit that is looked up with the counter is not a fixed limit', code: `${WORDS}
    ${main('for (var i = 0xffffffffu; i <= (data[i & 1u] | 2u); i += 1u) { out[0] += 1u; }')}`, // 0xffffffff, then 0 to 7
  expected: [FILL + 9] },

  { name: 'loops end in the right round when their counter wraps or they hold the only return', code: `${WORDS}
    fn factor(n: u32) -> u32 { var i = 2u; loop { if (n % i == 0) { return i; } i++; } }
    fn pair(n: u32) -> vec2u { var i = n; loop { loop { i = i * 3; if (i > 100) { return vec2u(i, n); } } } }
    ${main(`let last = data[1] + 2; var i = last; for (; i <= last; i++) { if (data[i & 3u] == 7u) { break; } }
    var k = last; while (k <= last && data[k & 3u] != 7u) { k++; }
    out[0] = i; out[1] = k; out[2] = factor(data[7] * 7u); out[3] = factor(data[2]); let p = pair(data[0]);
    out[4] = p.x; out[5] = p.y;`)}`,
  expected: [2, 2, 3, 7, 135, 5] },

  { name: 'a barrier publishes workgroup memory that starts as zero', code: `${WORDS}
    var<workgroup> slots: array<u32, 8>; var<workgroup> flag: u32;
    @compute @workgroup_size(8) fn main(@builtin(local_invocation_index) i: u32) {
      let before = slots[i]; workgroupBarrier(); slots[i] = before + i * i; if i == 3 { flag = 6; } workgroupBarrier();
      out[i] = slots[(i + 1) % 8] + workgroupUniformLoad(&flag);
    }`,
  expected: [7, 10, 15, 22, 31, 42, 55, 6] },
].map(item => {
  const length = Math.max(OUTPUT_WORDS, item.expected.length);
  return { ...item, expected: Array.from({ length }, (_, i) => item.expected[i] ?? FILL) };
});

export { BEHAVIOURS, DATA, FILL };
