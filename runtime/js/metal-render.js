// Encodes render passes.
import { COMMAND, commandLength } from './driver-contract.js';
import { STAGE } from './metal-bindings.js';
import { MetalDrawGuard, NO_LIMIT, fetchLimits } from './metal-draw-guard.js';
import { INDEX_TYPE, LOAD_ACTION, STORE_ACTION } from './metal-formats.js';
import { ASPECT, mipSize } from './metal-images.js';
import { INDEX_BYTES, indexRange } from './metal-index-ranges.js';
import { FIRST_VERTEX_SLOT } from './metal-render-pipeline.js';
import { QUERY_BYTES } from './metal-queries.js';
import { MetalStream, OP } from './metal-stream.js';
import { BoundState, StageTables } from './metal-tables.js';

const MAX_VERTEX_BUFFERS = 8;
const TWO_32 = 2 ** 32;
const VISIBILITY = Object.freeze({ off: 0, any: 1 });
// State that a pipeline sets in the encoder, with the values a new encoder starts with.
const FRESH_ENCODER = Object.freeze({ handle: 0, depthState: 0, cullMode: 0, frontFace: 0, clipMode: 0, depthBias: 0,
  depthBiasSlopeScale: 0, depthBiasClamp: 0 });

const hasContents = ({ texture, baseMipLevel, baseArrayLayer }, aspect) =>
  (texture.contents[baseMipLevel * texture.slices + baseArrayLayer] & aspect) !== 0;

class MetalRenderEncoder {
  constructor(driver, { allowsFirstInstance }) {
    this.driver = driver;
    this.queue = driver.queue;
    this.images = driver.images;
    this.stream = new MetalStream(); // apart, because draw checks found during the pass must run before it
    this.guard = new MetalDrawGuard(driver, { allowsFirstInstance });
    this.state = new BoundState();
    this.vertexTables = new StageTables(this.stream, STAGE.vertex);
    this.fragmentTables = new StageTables(this.stream, STAGE.fragment);
    this.vertexBuffers = Array.from({ length: MAX_VERTEX_BUFFERS }, () => ({ buffer: null, offset: 0, size: 0 }));
    this.index = { buffer: null, format: 'uint16', offset: 0, size: 0 };
  }

  // === The pass ===

  begin(pass) {
    this.pass = pass;
    const { serial } = this.queue;
    for (const group of pass.bindGroups) {
      for (const view of group.views) {
        if (view.texture.missing) this.images.ensureView(view);
        view.texture.use = serial;
      }
      for (const buffer of group.buffers) buffer.use = serial;
      for (const buffer of group.written) {
        buffer.version++;
        buffer.gpuWrite = serial;
      }
    }
    for (const buffer of pass.buffers) buffer.use = serial;
    const visibility = this.beginQueries(pass);
    const colors = pass.colorAttachments.map((attachment) => attachment && this.color(attachment));
    const { depth, stencil } = this.depthStencil(pass.depthStencilAttachment);
    this.stream.beginRender({ colors, depth, stencil, visibility, ...this.driver.queries.passSamples(pass.timestampWrites) });

    this.vertexTables.reset();
    this.fragmentTables.reset();
    this.clearState();
    this.bound = FRESH_ENCODER;
    this.isViewportEmpty = this.isScissorEmpty = false;
  }

  beginQueries({ occlusionQuerySet: set, occlusionQueries }) {
    if (!set) return 0;
    set.use = this.queue.serial;
    // A query without any draw writes nothing, and it may hold an older result.
    for (const index of occlusionQueries) this.queue.stream.fillBuffer(set.handle, index * QUERY_BYTES, QUERY_BYTES, 0);
    return set.handle;
  }

  color({ view, depthSlice, resolveTarget, loadOp, storeOp, clearValue }) {
    const { texture, baseMipLevel, baseArrayLayer } = view, { serial } = this.queue;
    texture.use = serial;
    // One mark covers every slice of a 3D mip, so the slices this pass skips need their zeros now.
    if (texture.is3D && mipSize(texture.depth, baseMipLevel) > 1) this.images.ensureView(view);
    const isEmpty = !hasContents(view, ASPECT.MAIN);
    if (resolveTarget) {
      resolveTarget.texture.use = serial;
      this.images.mark(resolveTarget.texture, resolveTarget.baseMipLevel, resolveTarget.baseArrayLayer, 1, ASPECT.MAIN);
    }
    const isStored = storeOp === 'store';
    if (isStored) this.images.mark(texture, baseMipLevel, baseArrayLayer, 1, ASPECT.MAIN);
    return { texture: view.handle, plane: texture.is3D ? depthSlice : 0, resolve: resolveTarget?.handle ?? 0,
      load: loadOp === 'clear' || isEmpty ? LOAD_ACTION.clear : LOAD_ACTION.load, clear: loadOp === 'clear' ? clearValue : null,
      store: resolveTarget ? (isStored ? STORE_ACTION.storeAndResolve : STORE_ACTION.resolve) : isStored ? STORE_ACTION.store : STORE_ACTION.discard };
  }

  depthStencil(attachment) {
    if (!attachment) return { depth: null, stencil: null };
    const { view } = attachment, { texture } = view, { hasDepth, hasStencil } = texture.info;
    texture.use = this.queue.serial;
    const aspect = (bit, isReadOnly, loadOp, storeOp, clear) => {
      // A shader may read a read-only aspect during the pass, so its zeros must be in memory already.
      if (isReadOnly) this.images.ensure(texture, view.baseMipLevel, view.baseArrayLayer, 1, bit);
      const isEmpty = !hasContents(view, bit), isCleared = loadOp === 'clear', isStored = isReadOnly || storeOp === 'store';
      if (isStored) this.images.mark(texture, view.baseMipLevel, view.baseArrayLayer, 1, bit);
      return { texture: view.handle, load: isCleared || isEmpty ? LOAD_ACTION.clear : LOAD_ACTION.load, clear: isCleared ? clear : 0,
        store: isStored ? STORE_ACTION.store : STORE_ACTION.discard };
    };
    const { depthReadOnly, depthLoadOp, depthStoreOp, depthClearValue, stencilReadOnly, stencilLoadOp, stencilStoreOp, stencilClearValue } = attachment;
    return {
      depth: hasDepth ? aspect(ASPECT.MAIN, depthReadOnly, depthLoadOp, depthStoreOp, depthClearValue) : null,
      stencil: hasStencil ? aspect(texture.isCombined ? ASPECT.STENCIL : ASPECT.MAIN, stencilReadOnly, stencilLoadOp, stencilStoreOp, stencilClearValue) : null,
    };
  }

  /** Drop a pass that failed part way. */
  abandon() {
    this.stream.length = 0;
    this.stream.encoder = 0;
    this.pass = null;
  }

  end() {
    this.stream.end();
    this.queue.stream.append(this.stream);
    for (const attachment of this.pass.colorAttachments) {
      if (!attachment || attachment.storeOp !== 'discard') continue;
      const { texture, baseMipLevel, baseArrayLayer } = attachment.view;
      if (texture.is3D && mipSize(texture.depth, baseMipLevel) > 1) this.images.zero(texture, baseMipLevel, 0, 'all', attachment.depthSlice, 1);
      else this.images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.MAIN);
    }
    const depth = this.pass.depthStencilAttachment;
    if (depth) {
      const { texture, baseMipLevel, baseArrayLayer } = depth.view;
      const stencilBit = texture.isCombined ? ASPECT.STENCIL : ASPECT.MAIN;
      if (depth.depthStoreOp === 'discard') this.images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.MAIN);
      if (depth.stencilStoreOp === 'discard') this.images.unmark(texture, baseMipLevel, baseArrayLayer, stencilBit);
    }
    this.pass = null;
  }

  // === State ===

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

  setViewport(x, y, width, height, near, far) {
    this.isViewportEmpty = width === 0 || height === 0;
    if (!this.isViewportEmpty) this.stream.floats(OP.VIEWPORT, x, y, width, height, near, far);
  }

  /** True while no draw can reach a pixel. */
  get isEmpty() { return this.isViewportEmpty || this.isScissorEmpty; }

  setScissor(x, y, width, height) {
    this.isScissorEmpty = width === 0 || height === 0; // Metal has no empty scissor
    if (!this.isScissorEmpty) this.stream.record(OP.SCISSOR, x, y, width, height);
  }

  bindPipeline(pipeline) {
    const { stream, bound } = this;
    if (pipeline === bound) return;
    if (pipeline.handle !== bound.handle) stream.one(OP.RENDER_PIPELINE, pipeline.handle);
    if (pipeline.depthState !== bound.depthState) stream.one(OP.DEPTH_STATE, pipeline.depthState);
    if (pipeline.cullMode !== bound.cullMode) stream.one(OP.CULL_MODE, pipeline.cullMode);
    if (pipeline.frontFace !== bound.frontFace) stream.one(OP.FRONT_FACE, pipeline.frontFace);
    if (pipeline.clipMode !== bound.clipMode) stream.one(OP.DEPTH_CLIP, pipeline.clipMode);
    if (pipeline.depthBias !== bound.depthBias || pipeline.depthBiasSlopeScale !== bound.depthBiasSlopeScale ||
        pipeline.depthBiasClamp !== bound.depthBiasClamp) {
      stream.floats(OP.DEPTH_BIAS, pipeline.depthBias, pipeline.depthBiasSlopeScale, pipeline.depthBiasClamp);
    }
    this.bound = pipeline;
  }

  bindVertexBuffers() {
    const { stream } = this;
    for (let slot = 0; this.dirtyVertexBuffers; slot++, this.dirtyVertexBuffers >>>= 1) {
      if (!(this.dirtyVertexBuffers & 1)) continue;
      const { buffer, offset } = this.vertexBuffers[slot];
      if (buffer) stream.record(OP.STAGE_BUFFERS, STAGE.vertex, FIRST_VERTEX_SLOT - slot, 1, buffer.handle, offset % TWO_32, offset / TWO_32);
    }
  }

  /** Bring the encoder up to date before a draw. */
  prepare() {
    const { pipeline, state } = this;
    this.bindPipeline(pipeline);
    this.vertexTables.apply(pipeline.layout, state, pipeline.usesVertexSizes);
    this.fragmentTables.apply(pipeline.layout, state, pipeline.usesFragmentSizes);
    this.bindVertexBuffers();
  }

  // === Draws ===

  draw(count, instances, first, firstInstance) {
    this.prepare();
    this.stream.draw(this.pipeline.primitive, first, count, instances, firstInstance);
  }

  /** A draw that would fetch outside a vertex buffer draws nothing. */
  drawIndexed(count, instances, firstIndex, baseVertex, firstInstance) {
    const { index, pipeline, vertexBuffers } = this, { buffer, format } = index;
    const start = index.offset + firstIndex * INDEX_BYTES[format], { vertices } = fetchLimits(pipeline.fetches, vertexBuffers);
    if (vertices !== NO_LIMIT) {
      if (!this.queue.isIdle(buffer.gpuWrite)) {
        const checked = this.guard.checkDirect(pipeline, vertexBuffers, index, count, instances, firstIndex, baseVertex, firstInstance);
        this.drawIndexedChecked(checked.handle, checked.offset);
        return;
      }
      const { low, high } = indexRange(this.driver.native, buffer, format, start, count, pipeline.isStrip);
      if (low <= high && (low + baseVertex < 0 || high + baseVertex >= vertices)) return;
    }
    this.prepare();
    this.stream.drawIndexed(pipeline.primitive, count, INDEX_TYPE[format], buffer.handle, start, instances, baseVertex, firstInstance);
  }

  drawIndirect(buffer, offset) {
    const { pipeline, guard } = this;
    const checked = guard.isAlwaysSafe(pipeline) ? { handle: buffer.handle, offset } :
      guard.check(pipeline, this.vertexBuffers, null, buffer.handle, offset);
    this.prepare();
    this.stream.drawIndirect(pipeline.primitive, checked.handle, checked.offset);
  }

  drawIndexedIndirect(buffer, offset) {
    const checked = this.guard.check(this.pipeline, this.vertexBuffers, this.index, buffer.handle, offset);
    this.drawIndexedChecked(checked.handle, checked.offset);
  }

  drawIndexedChecked(handle, offset) {
    const { index } = this;
    this.prepare();
    this.stream.drawIndexedIndirect(this.pipeline.primitive, INDEX_TYPE[index.format], index.buffer.handle, index.offset, handle, offset);
  }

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
        this.stream.floats(OP.BLEND_COLOR, commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.SET_STENCIL_REFERENCE: this.stream.one(OP.STENCIL_REFERENCE, commands[i + 1]); return i + 2;
      case COMMAND.BEGIN_OCCLUSION_QUERY: this.stream.record(OP.VISIBILITY, VISIBILITY.any, commands[i + 1] * QUERY_BYTES, 0); return i + 2;
      case COMMAND.END_OCCLUSION_QUERY: this.stream.record(OP.VISIBILITY, VISIBILITY.off, 0, 0); return i + 1;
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

export { MetalRenderEncoder };
