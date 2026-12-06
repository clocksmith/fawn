// Two entry points share one WGSL shader module. Each stage computes its own result.
export const graphics = `
@vertex fn vertices(@location(0) point: vec2f, @builtin(vertex_index) index: u32)
    -> @builtin(position) vec4f {
  if index >= 6u { return vec4f(2.0, 2.0, 0.0, 1.0); }
  return vec4f(point, 0.0, 1.0);
}
@fragment fn colors(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
  if pixel.y < 2f { return vec4f(1, 0, 0, 1); }
  return vec4f(0, 1, 0, 1);
}`;

export const interpolatedGraphics = `
struct VertexResult {
  @location(1) heat: f32,
  @builtin(position) position: vec4f,
}
struct FragmentInput {
  @builtin(position) pixel: vec4f,
  @location(1) heat: f32,
}
@vertex fn vertices(@location(0) point: vec2f, @builtin(vertex_index) index: u32) -> VertexResult {
  var result: VertexResult;
  result.position = vec4f(point, 0, 1);
  result.heat = point.x + 1f;
  if index >= 6u { return VertexResult(0, vec4f(2,2,0,1)); }
  return result;
}
@fragment fn colors(input: FragmentInput) -> @location(0) vec4f {
  if input.heat < 0.5 { return vec4f(1, 0, 0, 1); }
  return vec4f(0, 1, 0, 1);
}`;
