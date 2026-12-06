// Nonconstant operands exercise eager booleans and signed and unsigned bit operations.
export const bitwise = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  let a = src[2u * i];
  let b = src[2u * i + 1u];
  let both = (a != 0u) & (b != 0u);
  let either = (a != 0u) | (b != 0u);
  var flags = 0u;
  if both { flags = 2u; }
  if either { flags = flags | 1u; }
  dst[5u*i] = a & b & ~0u;
  dst[5u*i + 1u] = u32(i32(a | b) ^ i32(a & b));
  dst[5u*i + 2u] = u32(~i32(a));
  dst[5u*i + 3u] = ~b;
  dst[5u*i + 4u] = flags;
}`;

export function bitwiseCase() {
  const pairs = [[0, 0], [255, 0], [0, 255], [0xffffffff, 0x80000000], [0xdeadbeef, 0x55555555]];
  const expected = [];
  for (const [a, b] of pairs)
    expected.push(a & b, a ^ b, ~a, ~b, (a && b ? 2 : 0) + (a || b ? 1 : 0));
  return { code: bitwise, dispatch: [Math.ceil(pairs.length / 4)],
    input: Uint32Array.from(pairs.flat()), expected: Uint32Array.from(expected) };
}
