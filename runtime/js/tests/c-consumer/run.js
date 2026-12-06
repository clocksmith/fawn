// In-process, little-endian POSIX diagnostic. The C main owns the assertions.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { endianness } from 'node:os';
import { createInterface } from 'node:readline';
import { createGPU } from '../../provider-adapter.js';

assert.equal(endianness(), 'LE');
const addon = createRequire(import.meta.url)(process.argv[2]);
const { fd, done } = addon.start();
const socket = new Socket({ fd, readable: true, writable: true });
const lines = createInterface({ input: socket });
const objects = new Map();
let sequence = 0;
let selected;
let submitted = 0;
let readbacks = 0;

function save(kind, value) {
  objects.set(++sequence, { kind, value });
  return sequence;
}
function object(id, kind) {
  const obj = objects.get(id);
  assert.ok(obj && obj.kind === kind, `expected live ${kind} handle ${id}`);
  return obj.value;
}

async function handle(line) {
  const [op, aString, bString, xString, yString, zString, hex = ''] = line.split(' ');
  assert.ok(hex.length <= 2 * 65536 && hex.length % 2 === 0);
  const [a, b, x, y, z] = [aString, bString, xString, yString, zString].map(Number);
  const payload = Buffer.from(hex, 'hex');
  switch (op) {
    case 'instance': return save('instance', createGPU({ backend: 'vulkan', adapterType: 'software' }));
    case 'adapter': {
      const adapter = await object(a, 'instance').requestAdapter({ forceFallbackAdapter: Boolean(x) });
      return adapter ? save('adapter', adapter) : 0;
    }
    case 'info': {
      const { info } = object(a, 'adapter');
      assert.ok(info.isFallbackAdapter);
      const ids = Buffer.alloc(8);
      ids.writeUInt32LE(parseInt(info.vendor, 16), 0);
      ids.writeUInt32LE(parseInt(info.device, 16), 4);
      return [Number(info.isFallbackAdapter), Buffer.concat([ids, Buffer.from(info.description)])];
    }
    case 'device': {
      const device = await object(a, 'adapter').requestDevice();
      selected = device.adapterInfo;
      return save('device', device);
    }
    case 'queue': return save('queue', object(a, 'device').queue);
    case 'buffer': return save('buffer', {
      value: object(a, 'device').createBuffer({ size: x, usage: y, mappedAtCreation: Boolean(z) }),
      view: null,
    });
    case 'write': object(a, 'queue').writeBuffer(object(b, 'buffer').value, x, payload); break;
    case 'encoder': return save('encoder', object(a, 'device').createCommandEncoder());
    case 'copy':
      assert.equal(payload.length, 8);
      object(a, 'encoder').copyBufferToBuffer(object(b, 'buffer').value, y,
        object(x, 'buffer').value, z, Number(payload.readBigUInt64LE()));
      break;
    case 'finish': return save('recording', object(a, 'encoder').finish());
    case 'submit':
      object(a, 'queue').submit([object(b, 'recording')]);
      submitted++;
      break;
    case 'map': {
      const future = object(a, 'buffer').value.mapAsync(1, x, y);
      future.catch(() => {});
      return save('mapFuture', future);
    }
    case 'wait': {
      object(a, 'instance');
      const future = object(b, 'mapFuture');
      let timer;
      try {
        const ready = await Promise.race([
          future.then(() => true),
          new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.min(2147483647, Math.ceil(x / 1e6))); }),
        ]);
        if (ready) objects.delete(b);
        return Number(ready);
      } finally { clearTimeout(timer); }
    }
    case 'range': {
      const buffer = object(a, 'buffer');
      buffer.view = new Uint8Array(buffer.value.getMappedRange(x, y));
      readbacks++;
      return [0, buffer.view];
    }
    case 'unmap': {
      const buffer = object(a, 'buffer');
      if (payload.length) { assert.equal(payload.length, buffer.view.byteLength); buffer.view.set(payload); }
      buffer.value.unmap();
      buffer.view = null;
      break;
    }
    case 'release': {
      const ref = objects.get(a);
      assert.ok(ref);
      if (ref.kind === 'device') {
        await ref.value.queue.onSubmittedWorkDone();
        ref.value.destroy();
      }
      objects.delete(a);
      break;
    }
    default: throw new Error(`unsupported C ABI operation ${op}`);
  }
  return 0;
}

try {
  for await (const line of lines) {
    const result = await handle(line);
    const [value, bytes] = Array.isArray(result) ? result : [result];
    socket.write(`=${value} ${bytes ? Buffer.from(bytes).toString('hex') : ''}\n`);
  }
  assert.equal(await done, 0);
  assert.equal(objects.size, 0);
  assert.equal(submitted, 1);
  assert.equal(readbacks, 4);
  console.log(JSON.stringify({ host: process.version, backend: selected, submitted, mappedRanges: readbacks }));
} catch (error) {
  if (!socket.destroyed) socket.end(`! ${error.message}\n`);
  throw error;
} finally { lines.close(); socket.destroy(); }
