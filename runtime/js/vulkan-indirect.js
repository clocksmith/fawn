// Words 0..3 (0..4 when indexed) are copied from the GPU's indirect buffer. Words 5 and 6 bound the
// vertex/index and instance streams selected at this draw. Word 7 selects the
// firstInstance field for the draw kind. The default WebGPU device
// does not enable indirect-first-instance. An invalid command must draw nothing.
const validate = `
@group(0) @binding(0) var<storage, read_write> args: array<u32>;
@compute @workgroup_size(1) fn main() {
  let count = args[0u];
  let instances = args[1u];
  let first = args[2u];
  let maxCount = args[5u];
  if (args[args[7u]] != 0u || first > maxCount || count > maxCount - first || instances > args[6u]) {
    args[0u] = 0u;
    args[1u] = 0u;
    args[2u] = 0u;
    args[3u] = 0u;
    args[4u] = 0u;
  }
}`;

export function makeIndirectDrawValidator({ vk, transport, allocate, compute, recordDispatch, barrier }) {
  let pipeline;
  const indexBounds = new WeakMap();
  function prepare(command, pass, pools, used, initialized, transient) {
    if (!pass.commands?.some(([op]) => op === 'checkedDrawIndirect')) return pass;
    pipeline ??= compute.createComputePipeline(compute.compileShader(validate));
    const commands = pass.commands.map(item => {
      if (item[0] !== 'checkedDrawIndirect') return item;
      const [, buffer, offset, maxCount, maxInstances, indexed] = item;
      const scratch = allocate(32, 0x80 | 0x100);
      transient.push(scratch);
      if (indexed) indexBounds.set(scratch, maxCount);
      const limits = Uint32Array.of(maxCount, maxInstances, indexed ? 4 : 3);
      transport.write(scratch.mapping, 20, new Uint8Array(limits.buffer), 32);
      used.add(buffer);
      vk.copy(command, buffer.buffer, scratch.buffer, BigInt(offset), 0n, indexed ? 20n : 16n);
      barrier(command);
      recordDispatch(command, { pipeline, buffers: [scratch], lengths: [32], counts: [1, 1, 1] },
        pools, used, initialized);
      return [indexed ? 'drawIndexedIndirect' : 'drawIndirect', scratch, 0];
    });
    return { ...pass, commands };
  }
  return { prepare, indexBounds };
}
