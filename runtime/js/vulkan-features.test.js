// The device features the Vulkan driver can enable. Needs no device.
//   node --test vulkan-features.test.js
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');

test('JavaScript and C list the same features in the same order', () => {
  const [, header] = /#define FEATURES\(X\)((?:.*\\\n)*.*)/.exec(read('vulkan-features-abi.h'));
  const [, list] = /const NATIVE_FEATURES = Object\.freeze\(\[([^\]]*)\]/.exec(read('vulkan-adapter.js'));
  const inC = Array.from(header.matchAll(/X\([\w.]*?(\w+)\)/g), ([, name]) => name);
  const inJavaScript = Array.from(list.matchAll(/'(\w+)'/g), ([, name]) => name);
  assert.ok(inC.length > 0);
  assert.deepEqual(inJavaScript, inC);
  assert.ok(!inC.includes('vulkanMemoryModel'), 'our shaders use the GLSL450 memory model');
});
