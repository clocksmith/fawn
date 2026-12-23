// Invocations exchange values through workgroup memory sized by an override, across a barrier.
export const workgroupMemory = `
override width: u32 = 4;
var<workgroup> exchange: array<u32, width>;
var<workgroup> nested: array<array<u32, 2>, 2>;
var<private> state: array<u32, 2>;
@group(0) @binding(0) var<storage, read_write> output: array<u32>;

fn setPrivate(p: ptr<private, array<u32, 2>>, value: u32) { (*p)[1] = value; }
fn write(p: ptr<workgroup, array<u32, width>>, index: u32, value: u32) { (*p)[index] = value; }

@compute @workgroup_size(width)
fn main(@builtin(local_invocation_index) lane: u32, @builtin(workgroup_id) group: vec3u) {
  let sharedPointer = &exchange;
  let initial = exchange[lane] + nested[1][1] + state[1];
  setPrivate(&state, lane + 1u);
  write(sharedPointer, lane, initial + 10u * (1u + group.x) + state[1]);
  workgroupBarrier();
  if lane == 0u { nested[1][1] = 100u; }
  workgroupBarrier();
  output[group.x * width + lane] = exchange[width - 1u - lane] + nested[1][1];
}`;
