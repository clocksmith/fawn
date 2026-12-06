// A bundle holds immutable draw commands and their WebGPU resources until replay.
// Each execution imports the resources into the enclosing command buffer's submit checks.
import { supportsColorTarget } from './render-device.js';
import { createDebugGroups } from './debug-groups.js';

export function createRenderBundles(renderMethods, bufferState, errors) {
  const bundles = new WeakMap();

  function createRenderBundleEncoder(descriptor) {
    if (descriptor?.colorFormats == null) throw new TypeError('renderBundle.colorFormats is required');
    const formats = [...descriptor.colorFormats];
    const label = String(descriptor.label ?? '');
    const target = { format: formats[0] };
    const commands = [];
    const resources = new Set();
    let failed, finished = false;
    if (formats.length !== 1 || !supportsColorTarget(formats[0]) || descriptor.depthStencilFormat !== undefined ||
        (descriptor.sampleCount ?? 1) !== 1) {
      failed = 'Unsupported render bundle attachment state';
      errors.validation(failed);
    }
    function checked(action) {
      if (errors.isLost()) return;
      if (finished) { errors.validation('Render bundle encoder is finished'); return; }
      try { action(); }
      catch (error) { failed ??= error.message; }
    }
    function track(buffer) {
      const state = bufferState(buffer);
      if (state.invalid) throw new Error('Invalid buffer in render bundle');
      resources.add(buffer);
      return state.handle;
    }
    const debug = createDebugGroups(checked);
    return {
      label, ...debug.methods, ...renderMethods(commands, checked, track, target),
      finish(descriptor = {}) {
        const handle = { label: String(descriptor.label ?? '') };
        checked(() => { debug.finish(); });
        if (!finished && !errors.isLost()) {
          if (failed) errors.validation(failed);
          else {
            const draws = commands.reduce((n, [op]) => n + Number(op === 'draw' || op === 'drawIndexed' || op === 'checkedDrawIndirect'), 0);
            bundles.set(handle, { commands, resources, format: target.format, draws });
          }
        }
        finished = true;
        return handle;
      },
    };
  }

  function replay(handles, target, track, commands, countDraws) {
    const records = handles.map(handle => {
      const bundle = bundles.get(handle);
      if (!bundle || bundle.format !== (target?.format ?? 'rgba8unorm')) {
        throw new Error('Expected a compatible render bundle from this device');
      }
      countDraws(bundle.draws);
      return bundle;
    });
    for (const bundle of records) {
      for (const resource of bundle.resources) track(resource);
      commands.push(['resetBindings']);
      for (const command of bundle.commands) commands.push(command);
    }
    commands.push(['resetBindings']);
  }
  return { createRenderBundleEncoder, replay };
}
