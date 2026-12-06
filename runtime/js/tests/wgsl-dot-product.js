// Each row packs two four-component vectors, followed by the next row.
export const dotProduct = `
@group(0) @binding(0) var<storage, read> src: array<f32>;
@group(0) @binding(1) var<storage, read_write> dst: array<f32>;
@compute @workgroup_size(4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&dst)) { return; }
  let base = id.x * 8u;
  var i = 0u;
  var sum = 0.0f;
  while i < 4u {
    let x = src[base + i];
    let y = src[base + 4u + i];
    sum = sum + x * y;
    i = i + 1u;
  }
  dst[id.x] = sum;
}`;
