// Internal padding, tail padding, and a scalar occupying the fourth word after a vec3.
export const storageStruct = `
struct Data {
  tag: u32,
  direction: vec3f,
  signed_value: i32,
  pair: vec2u,
  weight: f32,
}
@group(0) @binding(0) var<storage, read> src: Data;
@group(0) @binding(1) var<storage, read_write> dst: Data;
@compute @workgroup_size(1) fn main() {
  dst.tag = src.tag;
  dst.direction = src.direction;
  dst.direction.x = src.direction.z;
  dst.signed_value = src.signed_value - 1;
  dst.pair = src.pair;
  dst.pair = dst.pair.yx;
  dst.weight = src.weight;
}`;
