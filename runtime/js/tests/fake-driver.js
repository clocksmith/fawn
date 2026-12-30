// A driver in memory that runs nothing: it writes down its calls, and a test decides when the GPU is done and what fails.
import { DRIVER_METHODS } from '../driver-contract.js';
import { createGPUObject } from '../gpu-adapter.js';
import { KIND, stateOf } from '../gpu-object.js';

/**
 * `calls` holds [method, ...arguments], with bytes as they were at the call. `failures` maps a method to what its next call
 * throws. `finish()` ends all work so far and answers in the order of the requests.
 */
class FakeDriver {
  constructor({ onLost }) {
    Object.assign(this, { name: 'fake', onLost, calls: [], failures: new Map(), waiting: [], isClosed: false });
    this.traits = { timestampPeriod: 1, checksIndirectDispatch: true, checksIndirectDraw: true };
    for (const method of [...DRIVER_METHODS, 'createComputePipelineAsync']) this[method] = (...args) => this.take(method, args);
  }

  take(method, args) {
    this.calls.push([method, ...args.map(value => (value instanceof Uint8Array ? [...value] : value))]);
    const failure = this.failures.get(method);
    this.failures.delete(method);
    if (failure) throw typeof failure === 'function' ? failure() : failure;
    if (method === 'close') this.isClosed = true;
    if (/^create.*Async$|^mapBuffer$|^onSubmittedWorkDone$/.test(method)) {
      return new Promise((resolve, reject) => { this.waiting.push({ method, resolve, reject }); });
    }
    return method === 'close' ? Promise.resolve() : { method, args };
  }

  finish(which = () => true) {
    const ended = this.waiting.filter(({ method }) => which(method));
    this.waiting = this.waiting.filter(entry => !ended.includes(entry));
    for (const { method, resolve } of ended) resolve({ method });
  }

  /** The names of the calls since the last time. */
  names() { return this.calls.splice(0).map(([method]) => method); }
}

/** A device on a FakeDriver, with the record behind it. */
async function openFakeDevice({ isSwitchable = true } = {}) {
  let driver;
  const adapter = await createGPUObject(() => ({
    info: { backend: 'fake', adapterType: 'software' }, features: [], limits: {}, isSwitchable, close() {},
    openDevice(options) { return (driver = new FakeDriver(options)); },
  })).requestAdapter();
  const device = await adapter.requestDevice();
  const core = stateOf(device.queue, KIND.QUEUE).device;
  const uncaptured = [];
  device.addEventListener('uncapturederror', event => {
    event.preventDefault();
    uncaptured.push(event.error);
  });
  return { device, driver, core, fence: core.fence, uncaptured };
}

export { openFakeDevice };
