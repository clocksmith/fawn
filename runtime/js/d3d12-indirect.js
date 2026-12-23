// Indirect arguments for shaders that read values D3D12 does not provide: the workgroup count, the first vertex and
// the first instance. They travel in the same record, in front of the arguments they are copied from.
import { STATE } from './d3d12-states.js';

const CHUNK_BYTES = 1 << 16;

class D3D12IndirectArguments {
  constructor(queue, states) {
    this.queue = queue;
    this.states = states;
    this.chunk = null; // { buffer, used, serial }
    this.chunks = []; // earlier ones, oldest first
  }

  nextChunk() {
    if (this.chunk) this.chunks.push(this.chunk);
    if (this.chunks.length && this.queue.isIdle(this.chunks[0].serial)) {
      this.chunk = this.chunks.shift();
      this.chunk.used = 0;
      return;
    }
    this.chunk = null;
    this.chunk = { buffer: { handle: this.queue.buffer(CHUNK_BYTES), ...this.states.newBuffer(false) }, used: 0, serial: 0 };
  }

  /** Copy `hidden` words starting at `from` of the arguments, then all `count` words of them. */
  compose(source, offset, from, hidden, count) {
    const bytes = (hidden + count) * 4;
    if (!this.chunk || this.chunk.used + bytes > CHUNK_BYTES) this.nextChunk();
    const { chunk, states, queue: { stream } } = this, { buffer, used } = chunk;
    chunk.used += bytes;
    chunk.serial = this.queue.serial;
    states.useBuffer(source, STATE.COPY_SOURCE);
    states.useBuffer(buffer, STATE.COPY_TARGET);
    states.flush();
    stream.copyBuffer(source.handle, offset + from * 4, buffer.handle, used, hidden * 4);
    stream.copyBuffer(source.handle, offset, buffer.handle, used + hidden * 4, count * 4);
    states.useBuffer(buffer, STATE.INDIRECT);
    return { handle: buffer.handle, offset: used };
  }
}

export { D3D12IndirectArguments };
