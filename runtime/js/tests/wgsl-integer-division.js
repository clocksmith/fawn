// Interpret each pair of input words both as signed and unsigned integers.
export const integerDivision = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  // The last workgroup is partly past the end, where WGSL lets a store change any element.
  if (2u * i >= arrayLength(&src)) { return; }
  let a = src[2u * i];
  let b = src[2u * i + 1u];
  dst[4u * i] = u32(i32(a) / i32(b));
  dst[4u * i + 1u] = u32(i32(a) % i32(b));
  dst[4u * i + 2u] = a / b;
  dst[4u * i + 3u] = a % b;
}`;

export function integerDivisionCase() {
  const pairs = [[7, 3], [-7, 3], [7, -3], [-7, -3], [0, 0], [13, 0],
    [-13, 0], [-2147483648, -1], [-2147483648, 3], [2147483647, -2], [-1, 2]];
  const output = [];
  // Unbounded BigInt arithmetic and conversion to words is independent of shader lowering.
  for (const [a, b] of pairs) {
    for (const signed of [true, false]) {
      const left = BigInt(signed ? a : a >>> 0);
      const right = BigInt(signed ? b : b >>> 0);
      const quotient = right === 0n ? left : left / right;
      const remainder = right === 0n ? 0n : left % right;
      output.push(Number(BigInt.asUintN(32, quotient)), Number(BigInt.asUintN(32, remainder)));
    }
  }
  return { code: integerDivision, dispatch: [Math.ceil(pairs.length / 4)],
    input: Uint32Array.from(pairs.flat()), expected: Uint32Array.from(output) };
}
