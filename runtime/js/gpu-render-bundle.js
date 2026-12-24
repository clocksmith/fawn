// GPURenderBundleEncoder and GPURenderBundle.
import { requireFormatFeature } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, stateOf } from './gpu-object.js';
import { renderLayoutId } from './gpu-pipeline.js';
import { Recorder, STATUS } from './gpu-recorder.js';
import { RenderState, addRenderCommands } from './gpu-render-commands.js';
import { validateColorFormats } from './gpu-render-state.js';
import { TEXTURE_FORMAT_NAMES } from './texture-formats.js';
import { required, toDictionary, toEnum, toLabel, toSequence, toU32 } from './webidl.js';

const MULTISAMPLE_COUNT = 4;

class GPURenderBundle extends GPUObjectBase {}
defineInterface(GPURenderBundle);

class GPURenderBundleEncoder extends GPUObjectBase {
  finish(descriptor) {
    const state = stateOf(this, KIND.BUNDLE_ENCODER);
    return new GPURenderBundle(CONSTRUCT, finishBundle(state, toLabel(toDictionary(descriptor, 'descriptor'))));
  }
}
addRenderCommands(GPURenderBundleEncoder, KIND.BUNDLE_ENCODER);
defineInterface(GPURenderBundleEncoder);

function validateDescriptor(core, { colorFormats, depthStencilFormat, sampleCount }) {
  validateColorFormats(core, colorFormats, 'descriptor.colorFormats');
  if (sampleCount !== 1 && sampleCount !== MULTISAMPLE_COUNT) {
    failValidation('descriptor.sampleCount', 'must be 1 or 4');
  }
  if (depthStencilFormat === null) {
    if (colorFormats.every(format => format === null)) {
      failValidation('descriptor', 'needs a color format or depthStencilFormat');
    }
  } else if (core.format(depthStencilFormat).info.hasColor) {
    failValidation('descriptor.depthStencilFormat', `${depthStencilFormat} is not a depth or stencil format`);
  }
}

function createRenderBundleEncoder(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const format = (item, path) => requireFormatFeature(core, toEnum(item, TEXTURE_FORMAT_NAMES, path), path);
  const descriptor = {
    colorFormats: toSequence(
      required(raw.colorFormats, 'descriptor.colorFormats'),
      'descriptor.colorFormats',
      (item, path) => (item === null || item === undefined ? null : format(item, path))
    ),
    depthStencilFormat:
      raw.depthStencilFormat === undefined
        ? null
        : format(raw.depthStencilFormat, 'descriptor.depthStencilFormat'),
    sampleCount: raw.sampleCount === undefined ? 1 : toU32(raw.sampleCount, 'descriptor.sampleCount'),
    depthReadOnly: Boolean(raw.depthReadOnly),
    stencilReadOnly: Boolean(raw.stencilReadOnly),
  };
  const recorder = new Recorder(KIND.BUNDLE_ENCODER, core, label);
  let layoutId = 0;
  if (!core.isLost) {
    try {
      validateDescriptor(core, descriptor);
      layoutId = renderLayoutId(core, descriptor.colorFormats, descriptor.depthStencilFormat, descriptor.sampleCount);
    } catch (error) {
      core.capture(error);
      recorder.fail('the bundle encoder is invalid');
    }
  }
  return new GPURenderBundleEncoder(
    CONSTRUCT,
    new RenderState(KIND.BUNDLE_ENCODER, core, recorder, label, { ...descriptor, layoutId })
  );
}

function finishBundle(state, label) {
  const { recorder, device: core } = state;
  const bundle = {
    kind: KIND.RENDER_BUNDLE,
    label,
    device: core,
    valid: false,
    layoutId: state.layoutId,
    depthReadOnly: state.depthReadOnly,
    stencilReadOnly: state.stencilReadOnly,
    drawCount: state.drawCount,
    resources: recorder.resources,
    scope: state.scope,
    boundGroups: state.boundGroups,
    fixedBuffers: state.fixedBuffers,
    indirects: state.indirects,
    native: { commands: recorder.commands, bindGroups: [], buffers: [], native: null },
  };
  if (state.status === STATUS.ENDED) {
    core.report('validation', 'finish: the bundle encoder has already finished');
    return bundle;
  }
  state.status = STATUS.ENDED;
  if (state.debugDepth !== 0) recorder.fail(`finish: ${state.debugDepth} debug groups are still open`);
  if (state.scope.conflict !== null) recorder.fail(`finish: ${state.scope.conflict}`);
  if (recorder.problem !== null) {
    core.report('validation', recorder.problem);
    return bundle;
  }
  bundle.valid = true;
  bundle.native.bindGroups = Array.from(state.boundGroups, group => group.native);
  bundle.native.buffers = Array.from(state.fixedBuffers, buffer => buffer.native);
  if (core.driver.releaseRenderBundle !== undefined) {
    core.releaseWhenUnused(bundle, 'releaseRenderBundle', bundle.native);
  }
  return bundle;
}

export { GPURenderBundle, GPURenderBundleEncoder, createRenderBundleEncoder };
