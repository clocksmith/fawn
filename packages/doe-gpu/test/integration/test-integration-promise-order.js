#!/usr/bin/env node
// mapAsync never holds up the program: the event loop turns while the GPU works, and unmap() or destroy() can still
// cancel. A map settles before an onSubmittedWorkDone that was asked for after it, whether the queue is busy or not.
import { checkPromiseOrder } from '../lib/promise-order.js';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const turns = await checkPromiseOrder(await requestNativeDeviceOrSkip('promise order'));
console.log(`ok: ${turns} timer turns during a map, and every promise settled in order`);
