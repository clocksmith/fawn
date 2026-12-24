// GPURenderPassEncoder: attachments, dynamic state, occlusion queries and bundles.
import { COMMAND } from './driver-contract.js';
import { GPUTextureUsage } from './gpu-constants.js';
import { endPass, useTimestampWrites } from './gpu-compute-pass.js';
import { describe, requireUsable } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, readState, requireState, stateOf } from './gpu-object.js';
import { renderLayoutId } from './gpu-pipeline.js';
import { convertTimestampWrites } from './gpu-query.js';
import { canRecord } from './gpu-recorder.js';
import { RenderState, addRenderCommands, checkIndirectDraw } from './gpu-render-commands.js';
import { validateColorFormats } from './gpu-render-state.js';
import { ASPECT, IDENTITY_SWIZZLE, defaultView } from './gpu-texture.js';
import { USAGE } from './gpu-usage.js';
import {
  requireArguments, required, toColor, toDictionary, toEnum, toFloat, toLabel, toSequence, toU32, toU64,
} from './webidl.js';

const { RENDER_ATTACHMENT, TRANSIENT_ATTACHMENT } = GPUTextureUsage;
const LOAD_OPS = Object.freeze(new Set(['load', 'clear']));
const STORE_OPS = Object.freeze(new Set(['store', 'discard']));
const DEFAULT_MAX_DRAW_COUNT = 50000000;
const TRANSPARENT_BLACK = Object.freeze([0, 0, 0, 0]);
const INTEGER_RANGE = Object.freeze({ uint: [0, 0xffffffff], sint: [-0x80000000, 0x7fffffff] });
// The viewport may start this many times the largest texture size away from the origin.
const VIEWPORT_BOUNDS_FACTOR = 2;

const passOf = pass => stateOf(pass, KIND.RENDER_PASS);

class GPURenderPassEncoder extends GPUObjectBase {
  setViewport(x, y, width, height, minDepth, maxDepth) {
    const state = passOf(this);
    requireArguments(arguments.length, 6, 'setViewport');
    setViewport(state, toFloat(x, 'x'), toFloat(y, 'y'), toFloat(width, 'width'), toFloat(height, 'height'),
      toFloat(minDepth, 'minDepth'), toFloat(maxDepth, 'maxDepth'));
  }

  setScissorRect(x, y, width, height) {
    const state = passOf(this);
    requireArguments(arguments.length, 4, 'setScissorRect');
    const [left, top, w, h] = [toU32(x, 'x'), toU32(y, 'y'), toU32(width, 'width'), toU32(height, 'height')];
    if (!canRecord(state, state.recorder, 'setScissorRect')) return;
    if (left + w > state.width || top + h > state.height) {
      state.recorder.fail('setScissorRect: the rectangle is outside the attachments');
    } else {
      state.commands.push(COMMAND.SET_SCISSOR_RECT, left, top, w, h);
    }
  }

  setBlendConstant(color) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'setBlendConstant');
    const [r, g, b, a] = toColor(color, 'color');
    if (canRecord(state, state.recorder, 'setBlendConstant')) {
      state.commands.push(COMMAND.SET_BLEND_CONSTANT, r, g, b, a);
    }
  }

  setStencilReference(reference) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'setStencilReference');
    const value = toU32(reference, 'reference');
    if (canRecord(state, state.recorder, 'setStencilReference')) {
      state.commands.push(COMMAND.SET_STENCIL_REFERENCE, value);
    }
  }

  beginOcclusionQuery(queryIndex) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'beginOcclusionQuery');
    beginOcclusionQuery(state, toU32(queryIndex, 'queryIndex'));
  }

  endOcclusionQuery() {
    const state = passOf(this);
    if (!canRecord(state, state.recorder, 'endOcclusionQuery')) return;
    if (!state.isQueryOpen) {
      state.recorder.fail('endOcclusionQuery: no occlusion query is active');
      return;
    }
    state.isQueryOpen = false;
    state.commands.push(COMMAND.END_OCCLUSION_QUERY);
  }

  executeBundles(bundles) {
    const state = passOf(this);
    requireArguments(arguments.length, 1, 'executeBundles');
    const list = toSequence(bundles, 'bundles', (item, path) => requireState(item, KIND.RENDER_BUNDLE, path));
    if (canRecord(state, state.recorder, 'executeBundles')) executeBundles(state, list);
  }

  end() {
    const state = passOf(this);
    if (endPass(state, 'end')) finishPass(state);
  }
}
addRenderCommands(GPURenderPassEncoder, KIND.RENDER_PASS);
defineInterface(GPURenderPassEncoder);

// === Dynamic state and queries ===

function setViewport(state, x, y, width, height, minDepth, maxDepth) {
  const { recorder } = state;
  if (!canRecord(state, recorder, 'setViewport')) return;
  const maxSize = state.device.limits.maxTextureDimension2D;
  const bounds = maxSize * VIEWPORT_BOUNDS_FACTOR;
  if (width < 0 || height < 0 || width > maxSize || height > maxSize) {
    recorder.fail(`setViewport: width and height must be within 0 and ${maxSize}`);
  } else if (x < -bounds || y < -bounds || x + width > bounds - 1 || y + height > bounds - 1) {
    recorder.fail('setViewport: the rectangle is outside the viewport bounds');
  } else if (!(minDepth >= 0 && minDepth <= maxDepth && maxDepth <= 1)) {
    recorder.fail('setViewport: needs 0 <= minDepth <= maxDepth <= 1');
  } else {
    state.commands.push(COMMAND.SET_VIEWPORT, x, y, width, height, minDepth, maxDepth);
  }
}

function beginOcclusionQuery(state, index) {
  const { recorder, querySet } = state;
  if (!canRecord(state, recorder, 'beginOcclusionQuery')) return;
  if (querySet === null) {
    recorder.fail('beginOcclusionQuery: the pass has no occlusionQuerySet');
  } else if (index >= querySet.count) {
    recorder.fail(`beginOcclusionQuery: ${index} is outside the query set (${querySet.count})`);
  } else if (state.isQueryOpen) {
    recorder.fail('beginOcclusionQuery: another occlusion query is active');
  } else if (state.usedQueries.has(index)) {
    recorder.fail(`beginOcclusionQuery: query ${index} was already used in this pass`);
  } else {
    state.isQueryOpen = true;
    state.usedQueries.add(index);
    state.commands.push(COMMAND.BEGIN_OCCLUSION_QUERY, index);
  }
}

// === Bundles ===

function executeBundles(state, bundles) {
  const { recorder, commands } = state;
  for (const bundle of bundles) {
    let problem = null;
    if (!bundle.valid) problem = 'is invalid';
    else if (bundle.device !== state.device) {
      problem = 'belongs to another device';
    } else if (bundle.layoutId !== state.layoutId) {
      problem = 'has other attachment formats or another sample count than the pass';
    } else if (
      (state.depthReadOnly && !bundle.depthReadOnly) ||
      (state.stencilReadOnly && !bundle.stencilReadOnly)
    ) {
      problem = 'must be read-only where the pass is';
    }
    if (problem !== null) {
      recorder.fail(`executeBundles: ${describe(bundle, 'a bundle')} ${problem}`);
      return;
    }
  }
  for (const bundle of bundles) {
    recorder.resources.references.push(bundle);
    recorder.resources.addAll(bundle.resources);
    state.scope.addScope(bundle.scope);
    for (const group of bundle.boundGroups) state.boundGroups.add(group);
    for (const buffer of bundle.fixedBuffers) state.fixedBuffers.add(buffer);
    state.drawCount += bundle.drawCount;
    if (bundle.indirects === null) commands.push(COMMAND.EXECUTE_BUNDLE, bundle.native);
    else inlineBundle(state, bundle);
  }
  state.resetBindings();
}

/** A bundle with unchecked indirect draws is copied into the pass, reading checked arguments. */
function inlineBundle(state, { native: { commands: source }, indirects }) {
  const { commands } = state;
  let next = 0;
  for (const draw of indirects) {
    while (next <= draw.position) commands.push(source[next++]);
    const checked = checkIndirectDraw(state, draw);
    commands.push(checked.buffer, checked.offset);
    next += 2;
  }
  while (next < source.length) commands.push(source[next++]);
}

// === Descriptor ===

const convertView = (value, path) => {
  const state = readState(required(value, path));
  if (state?.kind === KIND.TEXTURE_VIEW || state?.kind === KIND.TEXTURE) return state;
  throw new TypeError(`${path}: expected a GPUTexture or GPUTextureView`);
};

function convertColorAttachment(value, path) {
  if (value === null || value === undefined) return null;
  const raw = toDictionary(value, path);
  return {
    path,
    clearValue: raw.clearValue === undefined ? TRANSPARENT_BLACK : toColor(raw.clearValue, `${path}.clearValue`),
    depthSlice: raw.depthSlice === undefined ? undefined : toU32(raw.depthSlice, `${path}.depthSlice`),
    loadOp: toEnum(required(raw.loadOp, `${path}.loadOp`), LOAD_OPS, `${path}.loadOp`),
    resolveTarget: raw.resolveTarget === undefined ? null : convertView(raw.resolveTarget, `${path}.resolveTarget`),
    storeOp: toEnum(required(raw.storeOp, `${path}.storeOp`), STORE_OPS, `${path}.storeOp`),
    view: convertView(raw.view, `${path}.view`),
  };
}

function convertDepthStencilAttachment(value, path) {
  const raw = toDictionary(value, path);
  const op = (name, values) => (raw[name] === undefined ? null : toEnum(raw[name], values, `${path}.${name}`));
  return {
    path,
    depthClearValue:
      raw.depthClearValue === undefined ? undefined : toFloat(raw.depthClearValue, `${path}.depthClearValue`),
    depthLoadOp: op('depthLoadOp', LOAD_OPS),
    depthReadOnly: Boolean(raw.depthReadOnly),
    depthStoreOp: op('depthStoreOp', STORE_OPS),
    stencilClearValue:
      raw.stencilClearValue === undefined ? 0 : toU32(raw.stencilClearValue, `${path}.stencilClearValue`),
    stencilLoadOp: op('stencilLoadOp', LOAD_OPS),
    stencilReadOnly: Boolean(raw.stencilReadOnly),
    stencilStoreOp: op('stencilStoreOp', STORE_OPS),
    view: convertView(raw.view, `${path}.view`),
  };
}

function convertRenderPassDescriptor(value) {
  const raw = toDictionary(value, 'descriptor');
  return {
    label: toLabel(raw),
    colorAttachments: toSequence(
      required(raw.colorAttachments, 'descriptor.colorAttachments'),
      'descriptor.colorAttachments',
      convertColorAttachment
    ),
    depthStencilAttachment:
      raw.depthStencilAttachment === undefined
        ? null
        : convertDepthStencilAttachment(raw.depthStencilAttachment, 'descriptor.depthStencilAttachment'),
    maxDrawCount:
      raw.maxDrawCount === undefined
        ? DEFAULT_MAX_DRAW_COUNT
        : toU64(raw.maxDrawCount, 'descriptor.maxDrawCount'),
    occlusionQuerySet:
      raw.occlusionQuerySet === undefined
        ? null
        : requireState(raw.occlusionQuerySet, KIND.QUERY_SET, 'descriptor.occlusionQuerySet'),
    timestampWrites: convertTimestampWrites(raw.timestampWrites, 'descriptor.timestampWrites'),
  };
}

// === Attachments ===

/** The view an attachment uses, after the checks every attachment shares. */
function attachmentView(core, value, path) {
  requireUsable(value, core, path);
  const view = value.kind === KIND.TEXTURE ? defaultView(value) : value;
  requireUsable(view, core, path);
  if ((view.usage & RENDER_ATTACHMENT) === 0) failValidation(path, 'the view needs the RENDER_ATTACHMENT usage');
  if (view.mipLevelCount !== 1 || view.arrayLayerCount !== 1) {
    failValidation(path, 'an attachment has one mip level and one array layer');
  }
  if (view.swizzle !== IDENTITY_SWIZZLE) failValidation(path, 'an attachment cannot be swizzled');
  return view;
}

function depthSliceOf(view, depthSlice, path) {
  if (view.dimension !== '3d') {
    if (depthSlice !== undefined) failValidation(`${path}.depthSlice`, 'is only for 3d views');
    return 0;
  }
  if (depthSlice === undefined) failValidation(`${path}.depthSlice`, 'is required for 3d views');
  if (depthSlice >= view.depth) {
    failValidation(`${path}.depthSlice`, `${depthSlice} is outside the ${view.depth} slices`);
  }
  return depthSlice;
}

/** Track the common size and sample count of all attachments. */
function matchAttachment(target, view, path) {
  const { sampleCount } = view.texture;
  if (target.sampleCount === 0) Object.assign(target, { width: view.width, height: view.height, sampleCount });
  if (view.width !== target.width || view.height !== target.height) {
    failValidation(path, 'all attachments must have the same size');
  }
  if (sampleCount !== target.sampleCount) failValidation(path, 'all attachments must have the same sample count');
}

function resolveView(core, view, value, path) {
  const target = attachmentView(core, value, path);
  if (view.texture.sampleCount === 1) failValidation(path, 'needs a multisampled color attachment');
  if (target.texture.sampleCount !== 1) failValidation(path, 'must not be multisampled');
  if ((target.usage & TRANSIENT_ATTACHMENT) !== 0) failValidation(path, 'cannot be a transient attachment');
  if (target.dimension === '3d') failValidation(path, 'cannot be a 3d view');
  if (target.width !== view.width || target.height !== view.height) {
    failValidation(path, 'must have the size of the color attachment');
  }
  if (target.format !== view.format) {
    failValidation(path, `is ${target.format}, the color attachment is ${view.format}`);
  }
  if (target.texture.format !== view.texture.format) {
    failValidation(
      path,
      `is a view of a ${target.texture.format} texture, the color attachment of a ${view.texture.format} one`
    );
  }
  if (!core.format(target.format).resolvable) failValidation(path, `${target.format} cannot be resolved`);
  return target;
}

/** The clear color as the attachment's component type stores it. */
function clearColor(info, color) {
  const range = INTEGER_RANGE[info.sampleType];
  return range === undefined ? color : color.map(value => Math.min(range[1], Math.max(range[0], Math.trunc(value))));
}

function requireTransientOps({ usage }, loadOp, storeOp, path) {
  if ((usage & TRANSIENT_ATTACHMENT) !== 0 && (loadOp !== 'clear' || storeOp !== 'discard')) {
    failValidation(path, 'a transient attachment must use loadOp "clear" and storeOp "discard"');
  }
}

/** A transient depth-stencil attachment clears and discards every aspect it has, so none can be read-only. */
function requireTransientDepthStencil(
  { path, view, depthLoadOp, depthStoreOp, stencilLoadOp, stencilStoreOp },
  { hasDepth, hasStencil }
) {
  if (hasDepth) requireTransientOps(view, depthLoadOp, depthStoreOp, path);
  if (hasStencil) requireTransientOps(view, stencilLoadOp, stencilStoreOp, path);
}

/** Slices of one 3d mip level count as separate subresources; the usage scope does not know about them. */
function addColorUse(state, view, depthSlice, path) {
  if (view.dimension === '3d') {
    const key = `${view.baseMipLevel},${depthSlice}`;
    const slices = (state.slices ??= new Map());
    const used = slices.get(view.texture) ?? new Set();
    if (used.has(key)) failValidation(path, 'the slice is attached twice');
    slices.set(view.texture, used.add(key));
    // Other uses of the texture still conflict; two slices of one level do not.
    if (used.size > 1) return;
  }
  addAttachment(state, view, USAGE.ATTACHMENT, view.aspects, path);
}

/** Two attachments may not share a subresource, though equal usage bits would let them. */
function addAttachment(state, view, usage, aspects, path) {
  if (usage === USAGE.ATTACHMENT && state.scope.isAttached(view, aspects)) {
    failValidation(path, 'the same subresource is attached twice');
  }
  state.scope.addView(view, usage, aspects);
  state.recorder.resources.textures.add(view.texture);
  state.recorder.resources.references.push(view);
}

function prepareColorAttachment(core, state, target, attachment) {
  if (attachment === null) return null;
  const { path, loadOp, storeOp, clearValue } = attachment;
  const view = attachmentView(core, attachment.view, `${path}.view`);
  const depthSlice = depthSliceOf(view, attachment.depthSlice, path);
  matchAttachment(target, view, `${path}.view`);
  requireTransientOps(view, loadOp, storeOp, path);
  addColorUse(state, view, depthSlice, `${path}.view`);
  let resolveTarget = null;
  if (attachment.resolveTarget !== null) {
    resolveTarget = resolveView(core, view, attachment.resolveTarget, `${path}.resolveTarget`);
    addAttachment(state, resolveTarget, USAGE.ATTACHMENT, resolveTarget.aspects, `${path}.resolveTarget`);
  }
  return {
    view: view.native,
    depthSlice,
    resolveTarget: resolveTarget && resolveTarget.native,
    loadOp,
    storeOp,
    clearValue: clearColor(core.format(view.format).info, clearValue),
  };
}

function requireAspectOps(attachment, aspect, isWritable) {
  const load = attachment[`${aspect}LoadOp`];
  const store = attachment[`${aspect}StoreOp`];
  if (isWritable) {
    if (load === null || store === null) {
      failValidation(attachment.path, `${aspect}LoadOp and ${aspect}StoreOp are required`);
    }
  } else if (load !== null || store !== null) {
    failValidation(
      attachment.path,
      `${aspect}LoadOp and ${aspect}StoreOp are not allowed when the aspect is absent or read-only`
    );
  }
}

function prepareDepthStencil(core, state, target, converted) {
  if (converted === null) return null;
  const {
    path,
    depthReadOnly,
    stencilReadOnly,
    depthClearValue,
    stencilClearValue,
    depthLoadOp,
    stencilLoadOp,
  } = converted;
  const view = attachmentView(core, converted.view, `${path}.view`);
  const { info } = core.format(view.format);
  if (info.hasColor || view.aspects !== ((info.hasDepth ? ASPECT.DEPTH : 0) | (info.hasStencil ? ASPECT.STENCIL : 0))) {
    failValidation(`${path}.view`, 'must be a depth-stencil view of every aspect');
  }
  if (view.dimension === '3d') failValidation(`${path}.view`, 'cannot be a 3d view');
  matchAttachment(target, view, `${path}.view`);
  const attachment = { ...converted, view };
  requireAspectOps(attachment, 'depth', info.hasDepth && !depthReadOnly);
  requireAspectOps(attachment, 'stencil', info.hasStencil && !stencilReadOnly);
  requireTransientDepthStencil(attachment, info);
  if (depthLoadOp === 'clear' && !(depthClearValue >= 0 && depthClearValue <= 1)) {
    failValidation(`${path}.depthClearValue`, 'must be between 0 and 1');
  }
  if (info.hasDepth) {
    addAttachment(state, view, depthReadOnly ? USAGE.READ : USAGE.ATTACHMENT, ASPECT.DEPTH, `${path}.view`);
  }
  if (info.hasStencil) {
    addAttachment(
      state,
      view,
      stencilReadOnly ? USAGE.READ : USAGE.ATTACHMENT,
      ASPECT.STENCIL,
      `${path}.view`
    );
  }
  return {
    view: view.native,
    depthLoadOp,
    depthStoreOp: converted.depthStoreOp,
    depthClearValue: depthClearValue ?? 0,
    depthReadOnly,
    stencilLoadOp,
    stencilStoreOp: converted.stencilStoreOp,
    stencilClearValue,
    stencilReadOnly,
  };
}

/** Validate the descriptor, record the start of the pass, and fill in the pass state. */
function beginRenderPass(state, descriptor) {
  const { recorder, device: core } = state;
  const {
    label,
    colorAttachments,
    depthStencilAttachment,
    occlusionQuerySet,
    timestampWrites,
    maxDrawCount,
  } = descriptor;
  const path = 'descriptor.colorAttachments';
  const formatOf = attachment => attachment && attachment.view.format;
  if (colorAttachments.length > core.limits.maxColorAttachments) {
    failValidation(path, `${colorAttachments.length} exceed maxColorAttachments`);
  }
  for (const attachment of colorAttachments) {
    if (attachment !== null) {
      requireUsable(attachment.view, core, attachment.path);
    }
  }
  validateColorFormats(core, colorAttachments.map(formatOf), path);
  if (depthStencilAttachment === null && colorAttachments.every(attachment => attachment === null)) {
    failValidation('descriptor', 'needs at least one attachment');
  }
  const target = { width: 0, height: 0, sampleCount: 0 };
  const colors = colorAttachments.map(attachment => prepareColorAttachment(core, state, target, attachment));
  const depthStencil = prepareDepthStencil(core, state, target, depthStencilAttachment);
  if (occlusionQuerySet !== null) {
    requireUsable(occlusionQuerySet, core, 'descriptor.occlusionQuerySet');
    if (occlusionQuerySet.type !== 'occlusion') {
      failValidation('descriptor.occlusionQuerySet', 'must be an occlusion query set');
    }
    recorder.resources.querySets.add(occlusionQuerySet);
  }
  Object.assign(state, {
    width: target.width,
    height: target.height,
    querySet: occlusionQuerySet,
    maxDrawCount,
    layoutId: renderLayoutId(
      core,
      colorAttachments.map(formatOf),
      formatOf(depthStencilAttachment),
      target.sampleCount
    ),
    depthReadOnly: depthStencil !== null && depthStencil.depthReadOnly,
    stencilReadOnly: depthStencil !== null && depthStencil.stencilReadOnly,
  });
  state.descriptor = {
    label, ...target, colorAttachments: colors, depthStencilAttachment: depthStencil,
    timestampWrites: useTimestampWrites(core, recorder, timestampWrites),
    occlusionQuerySet: occlusionQuerySet && occlusionQuerySet.native, occlusionQueries: [], bindGroups: [], buffers: [],
  };
  state.start = state.commands.length;
  state.commands.push(COMMAND.BEGIN_RENDER_PASS, state.descriptor);
}

class RenderPassState extends RenderState {
  constructor(core, recorder, label) {
    super(KIND.RENDER_PASS, core, recorder, label, { layoutId: 0, depthReadOnly: false, stencilReadOnly: false });
    this.width = 0;
    this.height = 0;
    this.querySet = null;
    this.isQueryOpen = false;
    this.usedQueries = new Set();
    this.maxDrawCount = DEFAULT_MAX_DRAW_COUNT;
    this.descriptor = null;
    this.start = 0;
    this.slices = null;
  }
}

function finishPass(state) {
  const { recorder, commands, descriptor, scope } = state;
  if (state.isQueryOpen) recorder.fail('end: an occlusion query is still active');
  if (scope.conflict !== null) recorder.fail(`end: ${scope.conflict}`);
  if (state.drawCount > state.maxDrawCount) {
    recorder.fail(`end: ${state.drawCount} draws exceed maxDrawCount (${state.maxDrawCount})`);
  }
  if (recorder.problem !== null) return;
  recorder.items += state.drawCount;
  descriptor.occlusionQueries = Array.from(state.usedQueries);
  descriptor.bindGroups = Array.from(state.boundGroups, group => group.native);
  descriptor.buffers = Array.from(state.fixedBuffers, buffer => buffer.native);
  commands.push(COMMAND.END_RENDER_PASS);
  if (state.prologue === null) return;
  const { internal } = state.device;
  // Checked draws read what the prologue wrote, so the driver has to order the two like any other write and read.
  descriptor.buffers.push(...internal.checkedBuffers(state.prologue));
  insertPrologue(commands, state.start, internal.endChecks(state.prologue));
}

/** Move the pass back and put `prologue` before it. A spread call would overflow the stack for large passes. */
function insertPrologue(commands, start, prologue) {
  const pass = commands.splice(start);
  for (const item of prologue) commands.push(item);
  for (const item of pass) commands.push(item);
}

const wrapRenderPass = state => new GPURenderPassEncoder(CONSTRUCT, state);

export { GPURenderPassEncoder, RenderPassState, beginRenderPass, convertRenderPassDescriptor, wrapRenderPass };
