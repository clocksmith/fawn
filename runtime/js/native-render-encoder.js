// The part of render pass encoding that every native driver shares: bound state, and the loop that reads commands.
//
// A subclass adds the draws and the state changes that go straight to its API.
import { COMMAND, commandLength } from './driver-contract.js';
import { BoundState } from './native-bound-state.js';

const MAX_VERTEX_BUFFERS = 8;

class NativeRenderEncoder {
  constructor() {
    this.state = new BoundState();
    this.vertexBuffers = Array.from({ length: MAX_VERTEX_BUFFERS }, () => ({ buffer: null, offset: 0, size: 0 }));
    this.index = { buffer: null, format: 'uint16', offset: 0, size: 0 };
    this.pipeline = null;
    this.dirtyVertexBuffers = 0;
    this.isViewportEmpty = this.isScissorEmpty = false;
  }

  /** What WebGPU unsets at the start of a pass and around each bundle. */
  clearState() {
    this.state.clear();
    this.pipeline = null;
    for (const slot of this.vertexBuffers) slot.buffer = null;
    this.index.buffer = null;
    this.dirtyVertexBuffers = 0;
  }

  setVertexBuffer(slot, buffer, offset, size) {
    const bound = this.vertexBuffers[slot];
    if (bound.buffer === buffer && bound.offset === offset && bound.size === size) return;
    bound.buffer = buffer;
    bound.offset = offset;
    bound.size = size;
    this.dirtyVertexBuffers |= 1 << slot;
  }

  setIndexBuffer(buffer, format, offset, size) {
    this.index.buffer = buffer;
    this.index.format = format;
    this.index.offset = offset;
    this.index.size = size;
  }

  /** True while no draw can reach a pixel. */
  get isEmpty() { return this.isViewportEmpty || this.isScissorEmpty; }

  /** Encode the command at `i` and return the index of the next one. */
  encode(commands, i) {
    switch (commands[i]) {
      case COMMAND.SET_RENDER_PIPELINE: this.pipeline = commands[i + 1]; return i + 2;
      case COMMAND.SET_BIND_GROUP:
        this.state.setGroup(commands[i + 1], commands[i + 2], commands, i + 4, commands[i + 3]);
        return i + 4 + commands[i + 3];
      case COMMAND.SET_IMMEDIATES: this.state.setImmediates(commands[i + 1], commands[i + 2]); return i + 3;
      case COMMAND.SET_VERTEX_BUFFER: this.setVertexBuffer(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]); return i + 5;
      case COMMAND.SET_INDEX_BUFFER: this.setIndexBuffer(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]); return i + 5;
      case COMMAND.DRAW: if (!this.isEmpty) this.draw(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]); return i + 5;
      case COMMAND.DRAW_INDEXED:
        if (!this.isEmpty) this.drawIndexed(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4], commands[i + 5]);
        return i + 6;
      case COMMAND.DRAW_INDIRECT: if (!this.isEmpty) this.drawIndirect(commands[i + 1], commands[i + 2]); return i + 3;
      case COMMAND.DRAW_INDEXED_INDIRECT: if (!this.isEmpty) this.drawIndexedIndirect(commands[i + 1], commands[i + 2]); return i + 3;
      case COMMAND.SET_VIEWPORT:
        this.setViewport(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4], commands[i + 5], commands[i + 6]);
        return i + 7;
      case COMMAND.SET_SCISSOR_RECT: this.setScissor(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]); return i + 5;
      case COMMAND.SET_BLEND_CONSTANT:
        this.setBlendConstant(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.SET_STENCIL_REFERENCE: this.setStencilReference(commands[i + 1]); return i + 2;
      case COMMAND.BEGIN_OCCLUSION_QUERY: this.beginQuery(commands[i + 1]); return i + 2;
      case COMMAND.END_OCCLUSION_QUERY: this.endQuery(); return i + 1;
      case COMMAND.EXECUTE_BUNDLE: this.executeBundle(commands[i + 1]); return i + 2;
      default: return i + commandLength(commands, i); // debug groups and markers
    }
  }

  executeBundle({ commands }) {
    this.clearState();
    for (let i = 0; i < commands.length;) i = this.encode(commands, i);
    this.clearState();
  }
}

export { NativeRenderEncoder };
