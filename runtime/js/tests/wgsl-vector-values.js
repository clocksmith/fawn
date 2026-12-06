// Combine dynamically loaded scalars and vectors, then reorder, repeat and extract components.
export const vectorValues = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  let a = src[i];
  let pair = vec2<u32>(a, i);
  let color = vec4u(pair, vec2u(a + 1, i + 2));
  let pick = color.abgr.zyx;
  let repeated = vec3u(src[i]).yxy;
  var zero: vec2i;
  let signs = vec3<bool>(a > 10u, i == 0u, false);
  let floats = vec4f(f32(a), 1.5f, vec2f(0));
  dst[4u*i] = pick.r + pick.g + pick.b + u32(zero.x);
  dst[4u*i + 1u] = repeated.x + repeated.z;
  if signs.y || signs.x { dst[4u*i + 2u] = 33u; }
  if floats.x == f32(a) && floats.w == 0f { dst[4u*i + 3u] = 7u; }
}`;

export function vectorValuesCase() {
  const input = Uint32Array.of(13, 0, 4, 16, 0xffffffff);
  const output = [];
  for (const [i, a] of input.entries())
    output.push(i + (a + 1) + (i + 2), a * 2, i === 0 || a > 10 ? 33 : 0, 7);
  return { code: vectorValues, input, expected: Uint32Array.from(output),
    dispatch: [Math.ceil(input.length / 4)] };
}

export const storageValues = `
  @group(0) @binding(0) var<storage> src: vec3<i32>;
  @group(0) @binding(1) var<storage, read_write> dst: vec3i;
  @group(0) @binding(2) var<storage, read_write> index: u32;
  @compute @workgroup_size(1) fn main() {
    dst = src;
    dst = vec3i(vec3f(vec3(dst))).zyx;
    dst[index] = -dst.y;
    put(-5);
    index = pick(array<u32, 2>(42u, u32(dst.x)), 1u);
  }
  fn put(value: i32) { dst.z = value; }
  fn pick(values: array<u32, 2>, lane: u32) -> u32 {
    if (lane == 0u) { return values[0]; }
    return values[lane];
  }`;
