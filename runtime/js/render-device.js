import { createDebugGroups } from './debug-groups.js';

export function supportsColorTarget(format) {
  return format === 'rgba8unorm' || format === 'bgra8unorm' || format === 'rgba32float';
}

function clearColor(value) {
  if (value === undefined) return new Float32Array(4);
  if (value === null || typeof value !== 'object') throw new TypeError('Expected a GPUColor');
  const components = value[Symbol.iterator] ? [...value] : [value.r, value.g, value.b, value.a];
  if (components.length !== 4) throw new TypeError('GPUColor requires four components');
  return Float32Array.from(components, (component) => {
    const n = +component;
    if (!Number.isFinite(n)) throw new TypeError('GPUColor components must be finite');
    return n;
  });
}

export function createRenderPass(descriptor, renderView, encoder, beginPass, endPass, invalidate, renderMethods, trackBuffer, maxDimension, bundles) {
  const label = String(descriptor.label ?? '');
  const maxDrawCount = descriptor.maxDrawCount === undefined ? 50000000 : Math.trunc(+descriptor.maxDrawCount);
  if (maxDrawCount < 0 || !Number.isSafeInteger(maxDrawCount)) throw new TypeError('Invalid renderPass.maxDrawCount');
  // WebIDL converts the descriptor on the content timeline before locking the encoder.
  const attachments = [...descriptor.colorAttachments].map((attachment) => {
    if (attachment == null) return null;
    const { view, loadOp, storeOp } = attachment;
    if (!view || !['load', 'clear'].includes(loadOp) || !['store', 'discard'].includes(storeOp)) {
      throw new TypeError('Expected a view, loadOp and storeOp for a render color attachment');
    }
    return {
      view,
      loadOp,
      storeOp,
      clearValue: clearColor(attachment.clearValue),
      resolveTarget: attachment.resolveTarget,
      depthSlice: attachment.depthSlice,
    };
  });
  let active = false;
  let attachment;
  const commands = [];
  try {
    beginPass();
    active = true;
    const color = attachments[0];
    if (
      attachments.length !== 1 ||
      !color ||
      color.resolveTarget !== undefined ||
      color.depthSlice !== undefined ||
      descriptor.depthStencilAttachment !== undefined ||
      descriptor.timestampWrites !== undefined ||
      descriptor.occlusionQuerySet !== undefined
    ) {
      throw new Error('Expected one single-sampled color attachment');
    }
    if (color.loadOp === 'clear' && !color.clearValue.every(Number.isFinite)) {
      throw new Error('Clear color is outside the f32 range');
    }
    attachment = renderView(color.view);
    encoder.renderPass({
      view: attachment.handle,
      commands,
      loadOp: color.loadOp,
      storeOp: color.storeOp,
      clearValue: color.clearValue,
    });
  } catch (error) {
    invalidate(error);
  }
  function checked(action) {
    try {
      if (!active) throw new Error('Render pass is inactive');
      action();
    } catch (error) {
      invalidate(error);
    }
  }
  const debug = createDebugGroups(checked);
  return {
    label,
    ...debug.methods,
    ...renderMethods?.(commands, checked, trackBuffer, attachment, maxDimension, bundles, maxDrawCount),
    end() {
      checked(() => {
        endPass();
        active = false;
        debug.finish();
      });
    },
  };
}
