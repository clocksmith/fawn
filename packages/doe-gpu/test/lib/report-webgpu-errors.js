// Preloaded into a test process: writes each uncaptured WebGPU error to stderr,
// and on the JavaScript runtime each shader it refused and each internal error.
//
// A test whose shader was refused usually fails later, on bytes nobody wrote.
// These lines tell that apart from a wrong result.
import './remove-host-webgpu.js';

const SHADER_ERROR_PREFIX = 'descriptor.code: ';
const dispatchEvent = EventTarget.prototype.dispatchEvent;

EventTarget.prototype.dispatchEvent = function reportThenDispatch(event) {
  if (event?.type === 'uncapturederror') {
    process.stderr.write(`uncaptured: ${event.error?.constructor?.name}: ${event.error?.message}\n`);
  }
  return dispatchEvent.call(this, event);
};

// The event comes in a later task, which a failing test may not reach, and an
// error scope hides it. The frontend's own report function has neither gap.
if (process.env.DOE_WEBGPU_RUNTIME === 'js') {
  const { DeviceCore } = await import('../../../../runtime/js/gpu-core.js');
  const { report } = DeviceCore.prototype;
  DeviceCore.prototype.report = function reportThenRoute(kind, message) {
    if (kind === 'internal') process.stderr.write(`internal error: ${message}\n`);
    if (message.startsWith(SHADER_ERROR_PREFIX)) {
      process.stderr.write(`refused shader: ${message.slice(SHADER_ERROR_PREFIX.length)}\n`);
    }
    return report.call(this, kind, message);
  };
}
