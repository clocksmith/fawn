// A native write into a small, fresh typed array must arrive. Bun moves such an array's storage when an
// addon asks for its ArrayBuffer, so an addon that keeps the earlier data pointer loses the write.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const abiPath = process.env.DOE_JS_VULKAN_NODE_ABI;

test('the Vulkan addon writes results into small fresh arrays', { skip: !abiPath }, () => {
  const vk = createRequire(import.meta.url)(abiPath).openTransport();
  const instance = new BigUint64Array(1);
  assert.equal(vk.instance(instance), 0);
  assert.notEqual(instance[0], 0n);
  const count = new Uint32Array(1);
  assert.equal(vk.physical_devices(instance[0], count, null), 0);
  assert.ok(count[0] > 0);
  vk.destroy_instance(instance[0]);
});
