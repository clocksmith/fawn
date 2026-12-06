// Workgroup size 2×3×2 and dispatch 2×2×2 exercise all three input coordinates.
export const workgroupInputs = `
@group(0) @binding(0) var<storage, read> src: array<u32>;
@group(0) @binding(1) var<storage, read_write> dst: array<u32>;
@compute @workgroup_size(2, 3, 2)
fn main(
  @builtin(local_invocation_index) lane: u32,
  @builtin(workgroup_id) group: vec3u,
  @builtin(global_invocation_id) gid: vec3<u32>,
  @builtin(local_invocation_id) local: vec3u,
) {
  let i = gid.x + 4u * (gid.y + 6u * gid.z);
  let packedLocal = local.x + 4u * local.y + 16u * local.z;
  let packedGroup = group.x + 4u * group.y + 16u * group.z;
  dst[i] = src[i] + lane + 256u * packedLocal + 65536u * packedGroup;
}`;

export function workgroupCase() {
  const input = Uint32Array.from({ length: 96 }, (_, i) => 100 + i);
  const expected = Uint32Array.from(input, (value, index) => {
    const x = index % 4;
    const y = Math.floor(index / 4) % 6;
    const z = Math.floor(index / 24);
    const group = (x >> 1) | (Math.floor(y / 3) << 2) | ((z >> 1) << 4);
    const local = (x % 2) | ((y % 3) << 2) | ((z % 2) << 4);
    const lane = (x % 2) + 2 * (y % 3) + 6 * (z % 2);
    return value + lane + (local << 8) + (group << 16);
  });
  return { code: workgroupInputs, input, expected, dispatch: [2, 2, 2] };
}
