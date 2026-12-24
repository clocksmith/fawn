// D3D12 buffers: memory, queue writes, and zeros where nothing has been written yet.
//
// Microsoft only says that new memory is "almost always" zeroed, and WARP can hand out what a released buffer left
// there. So a buffer is zeroed right before its first use, unless that use overwrites all of it.
import { STATE } from './d3d12-states.js';

const ZERO_BYTES = 4 << 20;

class D3D12Buffers {
  constructor(queue, states) {
    this.queue = queue;
    this.states = states;
    this.zeros = null; // a buffer that holds only zeros
    this.journal = null; // buffers the submission being recorded filled, for rollback
  }

  /** What a buffer over `bytes` of new memory starts with. The processor sees memory that is `isFixed`. */
  wrap(handle, bytes, isFixed) { return { handle, bytes, size: bytes, needsZero: true, ...this.states.newBuffer(isFixed) }; }

  /** A buffer in GPU memory for the driver itself. */
  createInternal(bytes) { return this.wrap(this.queue.buffer(bytes), bytes, false); }

  /** `ZERO_BYTES` of zeros to copy from. The first call records commands, so it comes before any state is named. */
  zeroMemory() {
    const { queue, states } = this;
    this.zeros ??= this.createInternal(ZERO_BYTES);
    if (this.zeros.needsZero) {
      const staged = queue.stage(new Uint8Array(ZERO_BYTES));
      states.useBuffer(this.zeros, STATE.COPY_TARGET);
      states.flush();
      queue.stream.copyBuffer(staged.handle, staged.offset, this.zeros.handle, 0, ZERO_BYTES);
      this.markFilled(this.zeros);
    }
    return this.zeros;
  }

  markFilled(buffer) {
    buffer.needsZero = false;
    this.journal?.push(buffer);
  }

  /** Zero a buffer nothing has written. This can record commands, so it comes before any state is named. */
  fill(buffer) {
    if (!buffer.needsZero) return;
    if (buffer.isFixed) this.fillMapped(buffer);
    else this.clear(buffer, 0, buffer.bytes);
    this.markFilled(buffer);
  }

  fillMapped({ handle, bytes }) {
    const zeros = new Uint8Array(Math.min(bytes, ZERO_BYTES));
    for (let done = 0; done < bytes; done += ZERO_BYTES) this.queue.write(handle, done, zeros.subarray(0, Math.min(bytes - done, ZERO_BYTES)));
  }

  /** Called before `length` bytes at `offset` are overwritten. Overwriting everything makes zeroing needless. */
  overwrite(buffer, offset, length) {
    if (!buffer.needsZero) return;
    if (offset === 0 && length === buffer.size) this.markFilled(buffer);
    else this.fill(buffer);
  }

  clear(buffer, offset, size) {
    const zeros = this.zeroMemory(), { queue: { stream }, states } = this;
    states.useBuffer(zeros, STATE.COPY_SOURCE);
    states.useBuffer(buffer, STATE.COPY_TARGET);
    states.flush();
    for (let done = 0; done < size; done += ZERO_BYTES) {
      stream.copyBuffer(zeros.handle, 0, buffer.handle, offset + done, Math.min(size - done, ZERO_BYTES));
    }
  }

  beginRecording() { this.journal = []; }
  endRecording() { this.journal = null; }

  /** The commands since `beginRecording` were dropped, and the zeros with them. */
  rollBack() {
    for (const buffer of this.journal) buffer.needsZero = true;
    this.journal = null;
  }
}

export { D3D12Buffers, ZERO_BYTES };
