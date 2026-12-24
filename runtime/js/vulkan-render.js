// Records render passes and bundles.
import { COMMAND, commandLength } from './driver-contract.js';
import { groupConflicts, markGroup } from './vulkan-compute.js';
import { ACCESS, BIND_POINT, STAGE } from './vulkan-constants.js';
import { ASPECT, INDEX_TYPE } from './vulkan-names.js';
import { mipSize } from './vulkan-images.js';
import { VulkanPassState } from './vulkan-pass-state.js';
import { OP, VulkanStream } from './vulkan-stream.js';

const MAX_VERTEX_BUFFERS = 8;
const LOAD = Object.freeze({ LOAD: 0, CLEAR: 1 });
const STORE = Object.freeze({ STORE: 0, DISCARD: 1, NONE: 1000301000 }); // NONE leaves a read-only attachment unwritten
const DEPTH_STAGES = STAGE.EARLY_DEPTH | STAGE.LATE_DEPTH;
const BUFFER_STAGES = STAGE.VERTEX_INPUT | STAGE.INDIRECT;
const SHADER_STAGES = STAGE.VERTEX | STAGE.FRAGMENT;
const ZERO = Object.freeze([0, 0, 0, 0]);
const isReadOnlyDepth = ({ view: { texture: { info } }, depthReadOnly, stencilReadOnly }) =>
  (depthReadOnly || !info.hasDepth) && (stencilReadOnly || !info.hasStencil);

class VulkanRenderRecorder {
  constructor(driver) {
    this.driver = driver;
    this.queue = driver.queue;
    this.images = driver.images;
    this.passStream = driver.queue.stream;
    this.passState = new VulkanPassState(this.passStream, BIND_POINT.GRAPHICS);
    this.select(this.passStream, this.passState);
    this.vertexBuffers = Array.from({ length: MAX_VERTEX_BUFFERS }, () => ({ buffer: null, offset: 0, size: 0 }));
  }

  /** Where commands are recorded: the pass itself, or a bundle's own stream. */
  select(stream, state) {
    this.stream = stream;
    this.state = state;
  }

  // === The pass ===

  begin(pass) {
    this.pass = pass;
    const { driver, queue: { tracker } } = this;
    for (const group of pass.bindGroups) driver.prepareGroup(group);
    for (const buffer of pass.buffers) driver.prepareBuffer(buffer);
    if (pass.occlusionQuerySet) {
      for (const index of pass.occlusionQueries) {
        driver.queries.reset(pass.occlusionQuerySet, index);
      }
    }
    const attachments = this.attachments(pass);
    if (this.hasConflict(pass)) tracker.barrier();
    this.markUses(pass);
    driver.queries.beginPass(pass.timestampWrites);
    this.stream.beginRendering(pass.width, pass.height, attachments);
    this.passState.clear();
    this.clearState();
    this.viewport = [0, 0, pass.width, pass.height, 0, 1];
    this.scissor = [0, 0, pass.width, pass.height];
    this.recordViewport();
    this.recordScissor();
    this.stream.four(OP.BLEND_CONSTANT, 0, 0, 0, 0);
    this.stream.one(OP.STENCIL_REFERENCE, 0);
  }

  *attachedTextures({ colorAttachments, depthStencilAttachment }) {
    for (const color of colorAttachments) {
      if (!color) continue;
      yield [color.view.texture, STAGE.COLOR_OUTPUT, ACCESS.COLOR_WRITE];
      if (color.resolveTarget) yield [color.resolveTarget.texture, STAGE.COLOR_OUTPUT, ACCESS.COLOR_WRITE];
    }
    if (depthStencilAttachment) {
      const access = isReadOnlyDepth(depthStencilAttachment) ? 0 : ACCESS.DEPTH_STENCIL_WRITE;
      yield [depthStencilAttachment.view.texture, DEPTH_STAGES, access];
    }
  }

  hasConflict(pass) {
    const { tracker } = this.queue;
    for (const [texture, , access] of this.attachedTextures(pass)) {
      if (tracker.conflicts(texture, access !== 0)) {
        return true;
      }
    }
    return (
      pass.bindGroups.some(group => groupConflicts(tracker, group)) ||
      pass.buffers.some(buffer => tracker.conflicts(buffer, false))
    );
  }

  markUses(pass) {
    const { tracker, serial } = this.queue;
    for (const [texture, stages, access] of this.attachedTextures(pass)) {
      tracker.mark(texture, stages, access);
      texture.use = serial;
    }
    for (const group of pass.bindGroups) markGroup(tracker, group, group.stages & SHADER_STAGES, serial);
    for (const buffer of pass.buffers) {
      tracker.mark(buffer, BUFFER_STAGES, 0);
      buffer.use = serial;
    }
  }

  attachments({ colorAttachments, depthStencilAttachment }) {
    const { depth, stencil } = depthStencilAttachment
      ? this.depthStencil(depthStencilAttachment)
      : { depth: null, stencil: null };
    return { colors: colorAttachments.map(attachment => attachment && this.color(attachment)), depth, stencil };
  }

  color({ view, depthSlice, resolveTarget, loadOp, storeOp, clearValue }) {
    const { images } = this, { texture, baseMipLevel, baseArrayLayer } = view, isStored = storeOp === 'store';
    images.prepare(texture);
    // One mark covers every slice of a 3D mip, so the slices this pass skips need their zeros now.
    if (texture.is3D && mipSize(texture.depth, baseMipLevel) > 1) images.ensureView(view);
    const isCleared = loadOp === 'clear' || !images.hasContents(view, ASPECT.COLOR);
    if (resolveTarget) {
      images.prepare(resolveTarget.texture);
      images.mark(resolveTarget.texture, resolveTarget.baseMipLevel, resolveTarget.baseArrayLayer, 1, ASPECT.COLOR);
    }
    if (isStored) images.mark(texture, baseMipLevel, baseArrayLayer, 1, ASPECT.COLOR);
    return {
      view: images.attachmentSlot(view, depthSlice),
      resolve: resolveTarget ? images.attachmentSlot(resolveTarget, 0) : 0,
      load: isCleared ? LOAD.CLEAR : LOAD.LOAD,
      store: isStored ? STORE.STORE : STORE.DISCARD,
      clear: loadOp === 'clear' ? clearValue : ZERO,
      sampleType: texture.info.sampleType,
    };
  }

  depthStencil(attachment) {
    const { images } = this;
    const { view } = attachment;
    const { texture, baseMipLevel, baseArrayLayer } = view;
    const { hasDepth, hasStencil } = texture.info;
    images.prepare(texture);
    const aspect = (bit, isReadOnly, loadOp, storeOp, clear) => {
      // A shader may read a read-only aspect during the pass, so its zeros must be in memory already.
      if (isReadOnly) images.ensure(texture, baseMipLevel, baseArrayLayer, 1, bit);
      const isCleared = loadOp === 'clear', isStored = storeOp === 'store', hasContents = images.hasContents(view, bit);
      if (isStored) images.mark(texture, baseMipLevel, baseArrayLayer, 1, bit);
      return { view: view.slot, load: isCleared || !hasContents ? LOAD.CLEAR : LOAD.LOAD, clear: isCleared ? clear : 0,
        store: isReadOnly ? STORE.NONE : isStored ? STORE.STORE : STORE.DISCARD };
    };
    return {
      depth: hasDepth
        ? aspect(
            ASPECT.DEPTH,
            attachment.depthReadOnly,
            attachment.depthLoadOp,
            attachment.depthStoreOp,
            attachment.depthClearValue
          )
        : null,
      stencil: hasStencil
        ? aspect(
            ASPECT.STENCIL,
            attachment.stencilReadOnly,
            attachment.stencilLoadOp,
            attachment.stencilStoreOp,
            attachment.stencilClearValue
          )
        : null,
    };
  }

  end() {
    const { images, pass } = this;
    this.stream.op(OP.END_RENDERING);
    this.driver.queries.endPass(pass.timestampWrites);
    for (const color of pass.colorAttachments) {
      if (color?.storeOp !== 'discard') continue;
      const { texture, baseMipLevel, baseArrayLayer } = color.view;
      if (texture.is3D && mipSize(texture.depth, baseMipLevel) > 1) this.clearPlane(color);
      else images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.COLOR);
    }
    const depth = pass.depthStencilAttachment;
    if (depth) {
      const { texture, baseMipLevel, baseArrayLayer } = depth.view;
      if (depth.depthStoreOp === 'discard') images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.DEPTH);
      if (depth.stencilStoreOp === 'discard') images.unmark(texture, baseMipLevel, baseArrayLayer, ASPECT.STENCIL);
    }
    this.pass = null;
  }

  /** Vulkan clears whole mips of a 3D image, so one discarded slice is zeroed by an empty pass. */
  clearPlane({ view, depthSlice }) {
    this.queue.tracker.use(view.texture, STAGE.COLOR_OUTPUT, ACCESS.COLOR_WRITE);
    this.stream.beginRendering(this.pass.width, this.pass.height, {
      depth: null,
      stencil: null,
      colors: [
        {
          view: this.images.attachmentSlot(view, depthSlice),
          resolve: 0,
          load: LOAD.CLEAR,
          store: STORE.STORE,
          clear: ZERO,
          sampleType: view.texture.info.sampleType,
        },
      ],
    });
    this.stream.op(OP.END_RENDERING);
  }

  // === State ===

  /** What WebGPU unsets at the start of a pass and around each bundle. */
  clearState() {
    for (const slot of this.vertexBuffers) slot.buffer = null;
  }

  setVertexBuffer(slot, buffer, offset, size) {
    const bound = this.vertexBuffers[slot];
    if (bound.buffer === buffer && bound.offset === offset && bound.size === size) return;
    bound.buffer = buffer;
    bound.offset = offset;
    bound.size = size;
    if (buffer) this.stream.range(OP.VERTEX_BUFFER, slot, buffer.slot, offset, size);
  }

  recordViewport() {
    const [x, y, width, height, near, far] = this.viewport;
    // Vulkan's clip space points down, so the viewport is turned upside down. It must also not be empty: a draw into
    // an empty one still runs its vertices, and the empty scissor keeps it from touching a pixel.
    if (width === 0 || height === 0) this.stream.floats(OP.VIEWPORT, 0, 1, 1, -1, near, far);
    else this.stream.floats(OP.VIEWPORT, x, y + height, width, -height, near, far);
  }

  recordScissor() {
    const isEmpty = this.viewport[2] === 0 || this.viewport[3] === 0;
    if (isEmpty) this.stream.four(OP.SCISSOR, 0, 0, 0, 0);
    else this.stream.four(OP.SCISSOR, ...this.scissor);
  }

  setViewport(...viewport) {
    this.viewport = viewport;
    this.recordViewport();
    this.recordScissor();
  }

  setScissor(...scissor) {
    this.scissor = scissor;
    this.recordScissor();
  }

  /** Record the command at `i` and return the index of the next one. */
  record(commands, i) {
    const { state, stream } = this;
    switch (commands[i]) {
      case COMMAND.SET_RENDER_PIPELINE:
        state.pipeline = commands[i + 1];
        return i + 2;
      case COMMAND.SET_BIND_GROUP:
        state.setGroup(commands[i + 1], commands[i + 2], commands, i + 4, commands[i + 3]);
        return i + 4 + commands[i + 3];
      case COMMAND.SET_IMMEDIATES:
        state.setImmediates(commands[i + 1], commands[i + 2]);
        return i + 3;
      case COMMAND.SET_VERTEX_BUFFER:
        this.setVertexBuffer(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.SET_INDEX_BUFFER:
        stream.indexBuffer(
          commands[i + 1].slot,
          commands[i + 3],
          commands[i + 4],
          INDEX_TYPE[commands[i + 2]]
        );
        return i + 5;
      case COMMAND.DRAW:
        state.bind();
        stream.four(OP.DRAW, commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.DRAW_INDEXED:
        state.bind();
        stream.five(
          OP.DRAW_INDEXED,
          commands[i + 1],
          commands[i + 2],
          commands[i + 3],
          commands[i + 4],
          commands[i + 5]
        );
        return i + 6;
      case COMMAND.DRAW_INDIRECT:
      case COMMAND.DRAW_INDEXED_INDIRECT:
        state.bind();
        stream.at(
          commands[i] === COMMAND.DRAW_INDIRECT ? OP.DRAW_INDIRECT : OP.DRAW_INDEXED_INDIRECT,
          commands[i + 1].slot,
          commands[i + 2]
        );
        return i + 3;
      case COMMAND.SET_VIEWPORT:
        this.setViewport(
          commands[i + 1],
          commands[i + 2],
          commands[i + 3],
          commands[i + 4],
          commands[i + 5],
          commands[i + 6]
        );
        return i + 7;
      case COMMAND.SET_SCISSOR_RECT:
        this.setScissor(commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.SET_BLEND_CONSTANT:
        stream.floats(OP.BLEND_CONSTANT, commands[i + 1], commands[i + 2], commands[i + 3], commands[i + 4]);
        return i + 5;
      case COMMAND.SET_STENCIL_REFERENCE:
        stream.one(OP.STENCIL_REFERENCE, commands[i + 1]);
        return i + 2;
      case COMMAND.BEGIN_OCCLUSION_QUERY:
        this.query = commands[i + 1];
        stream.two(OP.BEGIN_QUERY, this.pass.occlusionQuerySet.slot, this.query);
        return i + 2;
      case COMMAND.END_OCCLUSION_QUERY:
        stream.two(OP.END_QUERY, this.pass.occlusionQuerySet.slot, this.query);
        return i + 1;
      case COMMAND.EXECUTE_BUNDLE:
        this.executeBundle(commands[i + 1]);
        return i + 2;
      default:
        return i + commandLength(commands, i); // debug groups and markers
    }
  }

  /** A bundle starts and ends with nothing set, so its records never change and are translated once. */
  executeBundle(bundle) {
    bundle.native ??= this.translate(bundle.commands);
    this.passStream.append(bundle.native);
    this.passState.clear();
    this.clearState();
  }

  translate(commands) {
    const stream = new VulkanStream();
    this.select(stream, new VulkanPassState(stream, BIND_POINT.GRAPHICS));
    this.clearState();
    try {
      for (let i = 0; i < commands.length;) i = this.record(commands, i);
    } finally {
      this.select(this.passStream, this.passState);
    }
    return stream.words.slice(0, stream.length);
  }
}

export { VulkanRenderRecorder };
