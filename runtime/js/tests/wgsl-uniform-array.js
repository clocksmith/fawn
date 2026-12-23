// A uniform array of vec3u with nonzero padding between elements, and the sums it must produce.
export const uniformArray = `
  const entries = 2;
  @group(0) @binding(0) var<uniform> coefficients: array<vec3u, entries>;
  @group(0) @binding(1) var<storage, read_write> dst: array<u32>;
  @compute @workgroup_size(2) fn main(@builtin(local_invocation_index) i: u32) {
    let value = coefficients[i];
    dst[i] = value.x + 2u * value.y + 3u * value.z;
  }`;

export function uniformArrayCase() {
  return { code: uniformArray, inputUsage: 64,
    input: Uint32Array.of(11, 12, 13, 0xdeadbeef, 21, 22, 23, 0xdeadbeef),
    expected: Uint32Array.of(74, 134), dispatch: [1] };
}
