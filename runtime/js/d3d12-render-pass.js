// Encodes render passes.
//
// Everything a pass uses is in its state before the pass starts, so draws need no barriers. Only an indirect draw
// whose shader reads the first vertex or instance has some, for its copied arguments.
import { CLEAR, COLOR_FORMAT, INDEX_FORMAT, READ_ONLY } from './d3d12-formats.js';
import { alignPitch, subresource } from './d3d12-images.js';
import { PLACEMENT } from './d3d12-copies.js';
import { DRAW_INDEXED_WORDS, DRAW_WORDS, FIRST_WORDS } from './d3d12-render-pipeline.js';
import { STATE } from './d3d12-states.js';
import { OP } from './d3d12-stream.js';
import { RootTables } from './d3d12-tables.js';
import { ASPECT, mipSize } from './native-contents.js';
import { NativeRenderEncoder } from './native-render-encoder.js';
import { TWO_32 } from './native-stream.js';

// A pass names its vertex, index and indirect buffers together, and arguments may be copied during it.
const DRAW_BUFFER_STATES = STATE.VERTEX_AND_CONSTANT | STATE.INDEX | STATE.INDIRECT | STATE.COPY_SOURCE;
const LARGEST_VIEW = TWO_32 - 4;
const FILL_BYTES = 1 << 16;
const NO_STRIDE = -1;

const hasContents = ({ texture, baseMipLevel, baseArrayLayer }, aspect) =>
  (texture.contents[baseMipLevel * texture.slices + baseArrayLayer] & aspect) !== 0;
const isSliced = ({ texture, baseMipLevel }) => texture.is3D && mipSize(texture.depth, baseMipLevel) > 1;

/** Clear values travel as 32-bit floats, which hold integers exactly only up to 2^24. */
const needsFill = ({ texture }, color) => ['uint', 'sint'].includes(texture.info.sampleType) && color.some((value) => Math.fround(value) !== value);

/** Whether each plane is read-only. The depth plane behind a stencil8 texture goes along with its stencil. */
function readOnlyPlanes({ view: { texture: { info } }, depthReadOnly, stencilReadOnly }) {
  const depth = info.hasDepth ? depthReadOnly : stencilReadOnly;
  return [depth, info.hasStencil ? stencilReadOnly : depth];
}

/**
 * AMD's driver reads size / stride vertices of a view. So when the last stride of the bound range is cut short after its
 * attributes, the view covers all of it. The rest lies in the buffer, or in the margin that vertex buffers get.
 */
function vertexViewSize({ buffer, offset, size }, stride, end) {
  const last = stride ? size % stride : 0, whole = size - last + stride;
  return Math.min(last >= end && offset + whole <= buffer.bytes ? whole : size, LARGEST_VIEW);
}

class D3D12RenderEncoder extends NativeRenderEncoder {
  constructor(driver) {
    super();
    this.driver = driver;
    this.queue = driver.queue;
    this.images = driver.images;
    this.states = driver.states;
    this.stream = driver.queue.stream;
    this.tables = new RootTables(this.stream, driver.list, true);
    this.strides = this.vertexBuffers.map(() => NO_STRIDE); // what each slot was last set with
    this.isIndexDirty = true;
    this.topology = 0;
    this.query = 0;
  }

  // === The pass ===

  begin(pass) {
    this.pass = pass;
    const { driver, states, stream } = this, { width, height, timestampWrites, depthStencilAttachment: depth } = pass;
    for (const group of pass.bindGroups) driver.fillGroup(group);
    for (const buffer of pass.buffers) driver.buffers.fill(buffer);
    const clears = pass.colorAttachments.map((attachment) => attachment && this.fillColor(attachment));
    if (depth) this.fillReadOnly(depth);

    for (const group of pass.bindGroups) driver.useGroup(group);
    for (const buffer of pass.buffers) {
      driver.touch(buffer, false);
      states.useBuffer(buffer, DRAW_BUFFER_STATES);
    }
    for (const attachment of pass.colorAttachments) {
      if (attachment) this.useAttachment(attachment.view, STATE.RENDER_TARGET);
    }
    if (depth) this.useDepth(depth);
    states.flush();
    if (timestampWrites) driver.queries.timestamp(timestampWrites.querySet, timestampWrites.beginningOfPassWriteIndex);

    pass.colorAttachments.forEach((attachment, slot) => {
      if (!attachment) this.images.emptyColorView(slot);
      else {
        const { texture, targetFormat, baseMipLevel, baseArrayLayer } = attachment.view;
        this.images.colorView(slot, texture, targetFormat, baseMipLevel, texture.is3D ? attachment.depthSlice : baseArrayLayer);
      }
    });
    if (depth) {
      const { texture, baseMipLevel, baseArrayLayer } = depth.view, [readsDepth, readsStencil] = readOnlyPlanes(depth);
      this.images.depthView(texture, baseMipLevel, baseArrayLayer, (readsDepth ? READ_ONLY.DEPTH : 0) |
        (readsStencil && texture.info.hasStencil ? READ_ONLY.STENCIL : 0));
    }
    stream.record(OP.TARGETS, pass.colorAttachments.length, depth ? 1 : 0);
    clears.forEach((color, slot) => color && stream.clearColor(slot, color));
    if (depth) this.clearDepth(depth);

    this.clearState();
    this.topology = 0;
    this.setViewport(0, 0, width, height, 0, 1);
    this.setScissor(0, 0, width, height);
    this.setBlendConstant(0, 0, 0, 0);
    this.setStencilReference(0);
  }

  useAttachment({ texture, baseMipLevel, baseArrayLayer }, state) {
    this.states.useTexture(texture, state, { level: baseMipLevel, levels: 1, layer: baseArrayLayer, layers: 1 });
  }

  /** Decide how one attachment starts. Returns the color for a native clear, or null. */
  fillColor({ view, depthSlice, resolveTarget, loadOp, storeOp, clearValue }) {
    const { texture, baseMipLevel, baseArrayLayer } = view, { images } = this;
    texture.use = this.queue.serial;
    // One mark covers every slice of a 3D mip, so the slices this pass skips need their zeros now.
    if (isSliced(view)) images.ensureView(view);
    const isEmpty = !hasContents(view, ASPECT.MAIN);
    if (resolveTarget) {
      resolveTarget.texture.use = this.queue.serial;
      images.mark(resolveTarget.texture, resolveTarget.baseMipLevel, resolveTarget.baseArrayLayer, 1, ASPECT.MAIN);
    }
    if (storeOp === 'store') images.mark(texture, baseMipLevel, baseArrayLayer, 1, ASPECT.MAIN);
    if (loadOp === 'clear' && needsFill(view, clearValue)) {
      this.fillExactly(view, depthSlice, clearValue);
      return null;
    }
    return loadOp === 'clear' ? clearValue : isEmpty ? [0, 0, 0, 0] : null;
  }

  /** Write an integer color through a copy, which keeps all 32 bits. */
  fillExactly({ texture, baseMipLevel, baseArrayLayer }, depthSlice, color) {
    const { info } = texture, { queue, states } = this;
    const pitch = alignPitch(mipSize(texture.width, baseMipLevel) * info.bytes), rows = Math.max(1, Math.floor(FILL_BYTES / pitch));
    const texels = new Uint32Array(pitch * rows / 4), channels = info.bytes / 4;
    for (let i = 0; i < texels.length; i++) texels[i] = color[i % channels]; // a negative value keeps its two's complement bits
    const staged = queue.stage(new Uint8Array(texels.buffer), PLACEMENT);
    states.useTexture(texture, STATE.COPY_TARGET, { level: baseMipLevel, levels: 1, layer: baseArrayLayer, layers: 1 });
    states.flush();
    this.images.repeatRows(texture, baseMipLevel, baseArrayLayer, depthSlice, 1, staged.handle, staged.offset, texels.byteLength,
      COLOR_FORMAT[texture.format][1]);
  }

  /** A shader may read a read-only aspect during the pass, so its zeros must be in memory already. */
  fillReadOnly({ view, depthReadOnly, stencilReadOnly }) {
    const { texture, baseMipLevel, baseArrayLayer } = view, { hasDepth, hasStencil } = texture.info;
    texture.use = this.queue.serial;
    if (hasDepth && depthReadOnly) this.images.ensure(texture, baseMipLevel, baseArrayLayer, 1, ASPECT.MAIN);
    if (hasStencil && stencilReadOnly) this.images.ensure(texture, baseMipLevel, baseArrayLayer, 1, this.stencilBit(texture));
  }

  stencilBit(texture) { return texture.isCombined ? ASPECT.STENCIL : ASPECT.MAIN; }

  useDepth(depth) {
    const { texture, baseMipLevel, baseArrayLayer } = depth.view, isRead = readOnlyPlanes(depth);
    const place = { level: baseMipLevel, levels: 1, layer: baseArrayLayer, layers: 1 };
    const use = (state, planes) => this.states.useTexture(texture, state, { ...place, planes });
    if (isRead[0] === isRead[1]) use(isRead[0] ? STATE.DEPTH_READ : STATE.DEPTH_WRITE, texture.planes);
    else for (const plane of texture.planes) use(isRead[plane] ? STATE.DEPTH_READ : STATE.DEPTH_WRITE, [plane]);
  }

  clearDepth({ view, depthLoadOp, depthStoreOp, depthClearValue, stencilLoadOp, stencilStoreOp, stencilClearValue }) {
    const { texture, baseMipLevel, baseArrayLayer } = view, { hasDepth, hasStencil } = texture.info, stencilBit = this.stencilBit(texture);
    // Without a load operation the aspect is read-only, and its contents are already there.
    const clearsDepth = hasDepth && depthLoadOp && (depthLoadOp === 'clear' || !hasContents(view, ASPECT.MAIN));
    const clearsStencil = hasStencil && stencilLoadOp && (stencilLoadOp === 'clear' || !hasContents(view, stencilBit));
    if (clearsDepth || clearsStencil) {
      this.stream.clearDepth((clearsDepth ? CLEAR.DEPTH : 0) | (clearsStencil ? CLEAR.STENCIL : 0), depthLoadOp === 'clear' ? depthClearValue : 0,
        stencilLoadOp === 'clear' ? stencilClearValue & 0xff : 0);
    }
    if (hasDepth && depthStoreOp === 'store') this.images.mark(texture, baseMipLevel, baseArrayLayer, 1, ASPECT.MAIN);
    if (hasStencil && stencilStoreOp === 'store') this.images.mark(texture, baseMipLevel, baseArrayLayer, 1, stencilBit);
  }

  end() {
    const { pass, images } = this, { timestampWrites, depthStencilAttachment: depth } = pass;
    this.resolve(pass.colorAttachments.filter((attachment) => attachment?.resolveTarget));
    if (timestampWrites) this.driver.queries.timestamp(timestampWrites.querySet, timestampWrites.endOfPassWriteIndex);
    for (const attachment of pass.colorAttachments) {
      if (attachment?.storeOp !== 'discard') continue;
      const { texture, baseMipLevel, baseArrayLayer } = attachment.view;
      if (isSliced(attachment.view)) images.zeroPlanes(texture, baseMipLevel, 0, attachment.depthSlice, 1);
      else images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.MAIN);
    }
    if (depth) {
      const { texture, baseMipLevel, baseArrayLayer } = depth.view;
      if (depth.depthStoreOp === 'discard') images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.MAIN);
      if (depth.stencilStoreOp === 'discard') images.unmark(texture, baseMipLevel, baseArrayLayer, this.stencilBit(texture));
    }
    this.pass = null;
  }

  resolve(attachments) {
    if (!attachments.length) return;
    for (const { view, resolveTarget } of attachments) {
      this.useAttachment(view, STATE.RESOLVE_SOURCE);
      this.useAttachment(resolveTarget, STATE.RESOLVE_TARGET);
    }
    this.states.flush();
    for (const { view, resolveTarget } of attachments) {
      this.stream.record(OP.RESOLVE, resolveTarget.texture.handle, subresource(resolveTarget.texture, resolveTarget.baseMipLevel, resolveTarget.baseArrayLayer),
        view.texture.handle, 0, view.targetFormat);
    }
  }

  /** Drop a pass that failed part way. */
  abandon() { this.pass = null; }

  // === State ===

  setIndexBuffer(buffer, format, offset, size) {
    super.setIndexBuffer(buffer, format, offset, size);
    this.isIndexDirty = true;
  }

  setViewport(x, y, width, height, near, far) {
    this.isViewportEmpty = width === 0 || height === 0;
    this.stream.floats(OP.VIEWPORT, x, y, width, height, near, far);
  }

  setScissor(x, y, width, height) {
    this.isScissorEmpty = width === 0 || height === 0;
    this.stream.record(OP.SCISSOR, x, y, x + width, y + height);
  }

  setBlendConstant(red, green, blue, alpha) { this.stream.floats(OP.BLEND_FACTOR, red, green, blue, alpha); }
  setStencilReference(reference) { this.stream.one(OP.STENCIL_REFERENCE, reference & 0xff); }

  beginQuery(index) {
    this.query = index;
    this.driver.queries.begin(this.pass.occlusionQuerySet, index);
  }

  endQuery() { this.driver.queries.end(this.pass.occlusionQuerySet, this.query); }

  bindVertexBuffers() {
    for (const { slot, stride, end } of this.pipeline.strides) {
      if (!(this.dirtyVertexBuffers >>> slot & 1) && this.strides[slot] === stride) continue;
      const { buffer, offset, size } = this.vertexBuffers[slot];
      this.stream.record(OP.VERTEX_BUFFER, slot, buffer.handle, offset % TWO_32, offset / TWO_32, vertexViewSize(this.vertexBuffers[slot], stride, end), stride);
      this.strides[slot] = stride;
      this.dirtyVertexBuffers &= ~(1 << slot);
    }
  }

  bindIndexBuffer() {
    if (!this.isIndexDirty) return;
    const { buffer, format, offset, size } = this.index;
    this.stream.record(OP.INDEX_BUFFER, buffer.handle, offset % TWO_32, offset / TWO_32, Math.min(size, LARGEST_VIEW), INDEX_FORMAT[format]);
    this.isIndexDirty = false;
  }

  /** Bring the list up to date before a draw. */
  prepare() {
    const { driver: { list }, pipeline, stream } = this;
    list.refresh();
    list.bindPipeline(stream, pipeline.handle);
    this.tables.apply(pipeline.layout, this.state);
    if (this.topology !== pipeline.topology) stream.one(OP.TOPOLOGY, this.topology = pipeline.topology);
    this.bindVertexBuffers();
  }

  // === Draws ===

  setFirst(vertex, instance) {
    const { pipeline } = this;
    if (pipeline.readsFirst) this.tables.setHidden(pipeline.layout.constants.first, vertex >>> 0, instance);
  }

  draw(count, instances, first, firstInstance) {
    this.prepare();
    this.setFirst(first, firstInstance);
    this.stream.draw(count, instances, first, firstInstance);
  }

  drawIndexed(count, instances, firstIndex, baseVertex, firstInstance) {
    this.prepare();
    this.bindIndexBuffer();
    this.setFirst(baseVertex, firstInstance);
    this.stream.drawIndexed(count, instances, firstIndex, baseVertex, firstInstance);
  }

  drawIndirect(buffer, offset) { this.indirect(this.pipeline.commands.draw, buffer, offset, DRAW_WORDS); }

  drawIndexedIndirect(buffer, offset) {
    this.bindIndexBuffer();
    this.indirect(this.pipeline.commands.drawIndexed, buffer, offset, DRAW_INDEXED_WORDS);
  }

  /** The first vertex or base vertex and the first instance are the last two words of either kind of arguments. */
  indirect(command, buffer, offset, count) {
    const { driver, pipeline } = this;
    let place = { handle: buffer.handle, offset };
    if (pipeline.readsFirst) {
      place = driver.indirect.compose(buffer, offset, count - FIRST_WORDS, FIRST_WORDS, count);
      this.states.flush();
    }
    this.prepare();
    this.stream.indirect(command, place.handle, place.offset);
    if (pipeline.readsFirst) this.tables.forgetHidden();
  }
}

export { D3D12RenderEncoder };
