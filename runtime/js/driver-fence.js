// Holds a device's queue work for a moment, so that something behind the frontend can be replaced, and then lets it run in
// the order of its calls.
//
// `front` has the methods of a driver, and the frontend uses it as one. Only a device that can switch its compiler has it.
// While the fence is up, objects are still created and mapped memory is still read and written. Everything that the order
// of the queue decides waits: work, the end of objects, and requests that are answered later.
import { DRIVER_ERROR, DRIVER_METHODS, DriverError, OPTIONAL_DRIVER_METHODS } from './driver-contract.js';

const CALL_BYTES = 256; // what a held call counts beside its data, so that endless small ones end too
const ANSWERED_LATER = Object.freeze(new Set([
  'mapBuffer', 'onSubmittedWorkDone', 'createComputePipelineAsync', 'createRenderPipelineAsync',
]));
const isHeld = name => /^(?:destroy|release|write(?:Buffer|Texture)$|submit|unmapBuffer$)/.test(name);
const isWork = name => /^(?:submit|write)/.test(name);

// The caller may reuse its bytes and spends its command buffers. `new Uint8Array` copies, also where slice() of a Buffer
// does not.
const KEEP = Object.freeze({
  submit: ([buffers]) => [buffers.map(({ label, commands, items }) => ({ label, commands, items }))],
  writeBuffer: ([buffer, offset, bytes]) => [buffer, offset, new Uint8Array(bytes)],
  writeTexture: ([destination, bytes, layout]) => [destination, new Uint8Array(bytes), layout],
});
const DATA = Object.freeze({ writeBuffer: args => args[2].byteLength, writeTexture: args => args[1].byteLength });

class DriverFence {
  #driver;
  #core;
  #owed = new Set(); // { answer } of each request that the driver has not answered
  #held = null; // while the fence is up: { note, run, isPromised, reject }, oldest first
  #bytes = 0;
  #limit = 0;
  #raised = null; // what raise() returned, and how to end it

  /** `core` notes the error scopes of a held call and runs it later: noteCall(), resume() and conclude(). */
  constructor(driver, core) {
    this.#driver = driver;
    this.#core = core;
    this.front = { name: driver.name, traits: driver.traits, wgslTarget: driver.wgslTarget };
    for (const name of [...DRIVER_METHODS, ...OPTIONAL_DRIVER_METHODS]) {
      if (driver[name] !== undefined) this.front[name] = this.#wrap(name);
    }
    this.front.submit = (buffers, isPromised = false) => this.#call('submit', [buffers], isPromised);
    if (driver.submitRecording !== undefined) {
      this.front.submitRecording = recording => this.#call('submitRecording', [recording], true);
    }
    Object.freeze(this.front);
  }

  #wrap(name) {
    if (ANSWERED_LATER.has(name)) return (...args) => this.#request(name, args);
    if (isHeld(name)) return (...args) => this.#call(name, args, false);
    return (...args) => this.#driver[name](...args);
  }

  /**
   * Hold all calls from now on, with at most `maxBytes` of data. More than that lowers the fence at once.
   *
   * `drained` resolves when everything from before the fence has ended and the app has had the answers: with true, or with
   * false as soon as the fence is down. `lowered` resolves when it is down, with 'released', 'full', 'lost', or 'failed' when
   * the driver could not tell the end of earlier work. When raise() throws, no fence is up.
   */
  raise({ maxBytes }) {
    if (this.#raised !== null) throw new TypeError('the fence is already up');
    if (this.#core.isLost) throw new DriverError(DRIVER_ERROR.DEVICE_LOST, 'the device is lost');
    const end = this.#askForEnd();
    if (this.#core.isLost) { // the driver found out while it was asked
      end.catch(() => {});
      throw this.#lostError();
    }
    let lower;
    const lowered = new Promise(resolve => { lower = resolve; });
    const before = [...this.#owed].map(({ answer }) => answer);
    this.#held = [];
    this.#bytes = 0;
    this.#limit = maxBytes;
    const raised = { isUp: true, lowered, drained: null };
    this.#raised = { raised, lower };
    // One more task, because what the app does with an answer comes after the answer.
    const ended = Promise.allSettled([...before, end]).then(() => new Promise(resolve => { setImmediate(resolve); }));
    end.catch(error => {
      if (error?.code === DRIVER_ERROR.DEVICE_LOST) this.#core.lose('unknown', error.message);
      else if (raised.isUp) this.#end('failed');
    });
    raised.drained = Promise.race([ended, lowered]).then(() => raised.isUp);
    return raised;
  }

  /** The end of all work so far. Asked of the driver itself: the app does not wait for this answer. */
  #askForEnd() {
    try {
      return this.#driver.onSubmittedWorkDone();
    } catch (error) {
      if (error?.code === DRIVER_ERROR.DEVICE_LOST) this.#core.lose('unknown', error.message);
      throw error;
    }
  }

  /** Run what was held, in order, and hold nothing more. */
  lower() { this.#end('released'); }

  /** The device is lost: held work never runs, and whoever waits for it is told. */
  drop(message) {
    for (const { note, reject } of this.#held?.splice(0) ?? []) {
      reject?.(new DriverError(DRIVER_ERROR.DEVICE_LOST, message));
      this.#core.conclude(note);
    }
    this.#down('lost');
  }

  #end(reason) {
    // A call that loses the device drops the ones behind it.
    for (let call; (call = this.#held?.shift()) !== undefined;) this.#core.resume(call.note, call.run, call.isPromised);
    this.#down(reason);
  }

  #down(reason) {
    if (this.#raised === null) return;
    const { raised, lower } = this.#raised;
    this.#held = null;
    this.#raised = null;
    raised.isUp = false;
    lower(reason);
  }

  /** Whether a call with this much data has to wait. If not, the device may have been lost in here. */
  #admit(bytes) {
    if (this.#held === null) return false;
    this.#bytes += bytes + CALL_BYTES;
    if (this.#bytes <= this.#limit) return true;
    this.#end('full');
    return false;
  }

  #lostError() { return new DriverError(DRIVER_ERROR.DEVICE_LOST, this.#core.lostInfo.message); }

  /** A call without an answer. `isPromised` when the app was told that the work is taken. */
  #call(name, args, isPromised) {
    const wasUp = this.#held !== null;
    if (!this.#admit(DATA[name]?.(args) ?? 0)) {
      if (!wasUp || !this.#core.isLost) return this.#driver[name](...args);
      if (isWork(name)) throw this.#lostError();
      return undefined; // like the held calls that a loss drops
    }
    const kept = KEEP[name]?.(args) ?? args;
    this.#held.push({ note: this.#core.noteCall(), run: () => this.#driver[name](...kept), isPromised, reject: null });
    return undefined;
  }

  /** A request takes the same number of microtasks whether it was held or not, so that answers keep their order. */
  #request(name, args) {
    const owed = { answer: null };
    this.#owed.add(owed);
    owed.answer = new Promise((resolve, reject) => {
      const settle = action => value => {
        this.#owed.delete(owed);
        action(value);
      };
      const run = () => {
        try {
          this.#driver[name](...args).then(settle(resolve), settle(reject));
        } catch (error) {
          settle(reject)(error);
        }
      };
      const wasUp = this.#held !== null;
      if (this.#admit(0)) this.#held.push({ note: this.#core.noteCall(), run, isPromised: false, reject: settle(reject) });
      else if (wasUp && this.#core.isLost) settle(reject)(this.#lostError());
      else run();
    });
    return owed.answer;
  }
}

export { DriverFence };
