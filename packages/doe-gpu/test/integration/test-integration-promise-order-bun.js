#!/usr/bin/env bun
// test-integration-promise-order.js for Bun's own binding of the C runtime.
import { setupGlobals } from '../../src/bun.js';
import { checkPromiseOrder } from '../lib/promise-order.js';

setupGlobals();
const adapter = await navigator.gpu.requestAdapter();
if (adapter === null) {
  console.log('promise order (bun): skipped (GPU adapter unavailable)');
  process.exit(0);
}
const turns = await checkPromiseOrder(await adapter.requestDevice());
console.log(`ok: ${turns} timer turns during a map, and every promise settled in order`);
