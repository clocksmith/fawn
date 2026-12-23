// Preloaded into a test process: writes each uncaptured WebGPU error to stderr.
//
// A test whose shader was refused usually fails later, on bytes nobody wrote.
// This line tells that apart from a wrong result.
const dispatchEvent = EventTarget.prototype.dispatchEvent;

EventTarget.prototype.dispatchEvent = function reportThenDispatch(event) {
  if (event?.type === 'uncapturederror') {
    process.stderr.write(`uncaptured: ${event.error?.constructor?.name}: ${event.error?.message}\n`);
  }
  return dispatchEvent.call(this, event);
};
