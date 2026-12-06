// Native bridge controls. Run with the same explicitly selected Node-API
// bridge and Vulkan CPU ICD used by compute-parity.js vulkan-software.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { requestRawDevice } from './provider.js';

const abiPath = process.env.DOE_JS_VULKAN_NODE_ABI;
const run = abiPath && !process.versions.bun && !process.versions.deno ? test : test.skip;

run('Node Vulkan enforces adapter selection and owns its transport handles', async () => {
  await assert.rejects(requestRawDevice({ backend: 'vulkan', abiPath }), /Choose adapterType/);
  const { openTransport } = createRequire(import.meta.url)(abiPath);
  const first = openTransport(), second = openTransport();
  const instance = new BigUint64Array(1);
  assert.equal(first.instance(instance), 0);
  assert.throws(() => second.destroy_instance(instance[0]), /invalid or released/);
  assert.throws(() => first.properties(instance[0], new Uint32Array(24), new Uint8Array(256)), /invalid or released/);
  assert.throws(() => first.physical_devices(instance[0], new Uint32Array(), null), /type or length/);
  assert.throws(() => first.physical_devices(instance[0], new Uint32Array(new SharedArrayBuffer(4)), null), /shared/);

  const count = new Uint32Array(1);
  assert.equal(first.physical_devices(instance[0], count, null), 0);
  const adapters = new BigUint64Array(count[0]);
  assert.equal(first.physical_devices(instance[0], count, adapters), 0);
  const properties = new Uint32Array(24), name = new Uint8Array(256);
  let cpuDevice;
  for (const gpu of adapters) {
    first.properties(gpu, properties, name);
    if (properties[0] === 4) { cpuDevice = gpu; break; }
  }
  assert.ok(cpuDevice, 'provide a CPU Vulkan ICD for the transport control');
  const families = new Uint32Array(1);
  first.queue_families(cpuDevice, families, null);
  const queueProps = new Uint8Array(families[0] * first.queue_family_stride());
  first.queue_families(cpuDevice, families, queueProps);
  const family = Array.from({ length: families[0] }, (_, i) => i)
    .find(i => first.queue_family_flags(queueProps, i) & 2);
  const device = new BigUint64Array(1);
  assert.equal(first.device(cpuDevice, family, device), 0);
  const buffer = new BigUint64Array(1), required = new BigUint64Array(1), bits = new Uint32Array(1);
  assert.equal(first.buffer(device[0], 16n, 35, buffer), 0);
  first.requirements(device[0], buffer[0], required, bits);
  const flags = new Uint32Array(32), types = first.memory_types(cpuDevice, flags);
  const type = flags.subarray(0, types).findIndex((v, i) => (bits[0] & (1 << i)) && (v & 6) === 6);
  const memory = new BigUint64Array(1), mapping = new BigUint64Array(1);
  assert.equal(first.allocate(device[0], required[0], type, memory), 0);
  assert.equal(first.bind(device[0], buffer[0], memory[0]), 0);
  assert.equal(first.map(device[0], memory[0], 16n, mapping), 0);
  first.zero_mapping(mapping[0], 16);
  first.write_mapping(mapping[0], 12, new Uint8Array([7, 8, 9, 10]));
  assert.deepEqual([...first.read_mapping(mapping[0], 12, 4)], [7, 8, 9, 10]);
  assert.throws(() => first.read_mapping(mapping[0], 16, 1), /exceeds allocation/);
  assert.throws(() => first.write_mapping(mapping[0], 14, new Uint8Array(4)), /exceeds allocation/);
  assert.throws(() => first.zero_mapping(mapping[0], 17), /exceeds allocation/);
  first.unmap(device[0], memory[0]);
  assert.throws(() => first.read_mapping(mapping[0], 0, 4), /invalid or released/);
  if (first.queue_family_flags(queueProps, family) & 1) {
    const pass = new BigUint64Array(1), framebuffer = new BigUint64Array(1), rgba = Uint32Array.of(37, 1, 1, 0, 2, 1);
    const unused = 0xffffffff;
    assert.throws(() => first.graphics_pass(device[0], Uint32Array.of(37, 1, 9, 0, 2, 1), 1, Uint32Array.of(0, unused, unused), 1, pass),
      /invalid render pass attachment/);
    assert.throws(() => first.graphics_pass(device[0], rgba, 1, Uint32Array.of(unused, unused, 0), 1, pass), /aspect does not match/);
    assert.throws(() => first.graphics_pass(device[0], Uint32Array.of(37, 4, 1, 0, 2, 1, 37, 1, 2, 0, 2, 1), 2,
      Uint32Array.of(1, 0, unused), 1, pass), /invalid resolve attachment/);
    assert.equal(first.graphics_pass(device[0], rgba, 1, Uint32Array.of(0, unused, unused), 1, pass), 0);
    assert.throws(() => first.framebuffer_views(device[0], pass[0], BigUint64Array.of(buffer[0]), 1, 1, 1, framebuffer), /invalid or released/);
    assert.throws(() => first.framebuffer_views(device[0], pass[0], new BigUint64Array(2), 2, 1, 1, framebuffer), /view count differs/);
    assert.throws(() => first.destroy_framebuffer(device[0], pass[0]), /invalid or released/);
    const image = new BigUint64Array(1);
    // Depth formats cannot carry storage usage, and multisampled images must be attachments.
    assert.throws(() => first.texture_image(device[0], Uint32Array.of(1, 126, 4, 4, 1, 1, 1, 3 | 8, 0), image), /invalid or unsupported image/);
    assert.throws(() => first.texture_image(device[0], Uint32Array.of(1, 37, 4, 4, 1, 1, 4, 3 | 4, 0), image), /invalid or unsupported image/);
    assert.throws(() => first.texture_image(device[0], Uint32Array.of(1, 37, 4, 4, 1, 4, 1, 3, 0), image), /invalid or unsupported image/);
    assert.equal(first.texture_image(device[0], Uint32Array.of(1, 37, 4, 4, 2, 3, 1, 3 | 16, 0), image), 0);
    const view = new BigUint64Array(1);
    assert.throws(() => first.texture_view(device[0], image[0], Uint32Array.of(1, 37, 1, 0, 1, 0, 1), view), /invalid image view/);
    first.destroy_image(device[0], image[0]);
    // Draw-state commands need an open render pass with a bound graphics pipeline.
    const queue = new BigUint64Array(1), pool = new BigUint64Array(1), command = new BigUint64Array(1);
    first.queue(device[0], family, queue);
    assert.equal(first.pool(device[0], family, pool), 0);
    assert.equal(first.command(device[0], pool[0], command), 0);
    assert.equal(first.begin(command[0]), 0);
    assert.throws(() => first.draw(command[0], 3, 1, 0, 0), /open render pass/);
    assert.throws(() => first.vertex_buffer(command[0], 0, buffer[0], 0n), /open render pass/);
    assert.throws(() => first.draw_indexed(command[0], 3, 1, 0, -1.5, 0), /open render pass|int32/);
    const layout = new BigUint64Array(1);
    assert.throws(() => first.set_layout(device[0], Uint32Array.of(0, 4, 0x10), 1, layout), /invalid descriptor binding/);
    assert.equal(first.set_layout(device[0], Uint32Array.of(0, 6, 0x10), 1, layout), 0);
    first.free_command(device[0], pool[0], command[0]);
    first.destroy_pool(device[0], pool[0]);
    first.destroy_set_layout(device[0], layout[0]);
    first.destroy_render_pass(device[0], pass[0]);
    assert.throws(() => first.destroy_render_pass(device[0], pass[0]), /invalid or released/);
  }
  first.destroy_buffer(device[0], buffer[0]);
  first.free(device[0], memory[0]);
  first.destroy_device(device[0]);
  first.destroy_instance(instance[0]);
  first.close_transport();
  second.close_transport();
});
