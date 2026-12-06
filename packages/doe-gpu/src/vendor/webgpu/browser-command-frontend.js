// Record in JS without creating a native encoder until the selected route needs it.
import { unwrapBrowserResource } from './browser.js';
import { createFawnCommandBackend } from './fawn-native.js';
import { COMMAND_METHODS, PASS_KINDS, createCommandRecording } from './shared/command-recording.js';
import { replayWebGpuCommandRecording } from './shared/command-replay-webgpu.js';
import { failValidation } from './shared/resource-lifecycle.js';

const FRONTEND = 'BrowserCommandFrontend';
const ROOT_ENCODER = 0;

function createBrowserCommandFrontend(device, { route = 'webgpu' } = {}) {
  const native = unwrapBrowserResource(device);
  const queue = native?.queue;
  if (typeof native?.createCommandEncoder !== 'function'
      || typeof queue?.submit !== 'function' || typeof queue.onSubmittedWorkDone !== 'function') {
    failValidation(FRONTEND, 'expected a browser GPUDevice');
  }
  const recordings = new WeakSet();
  let selected;
  let submitRecording;
  let lost = false;
  let fawn;
  native.lost?.then(() => { lost = true; }, () => { lost = true; });

  function assertLive() {
    if (lost) failValidation(FRONTEND, 'device is lost');
  }

  function setRoute(next) {
    assertLive();
    let submit;
    if (next === 'webgpu') {
      submit = (recording) => {
        const commandBuffer = replayWebGpuCommandRecording(native, recording, unwrapBrowserResource);
        queue.submit([commandBuffer]);
        return queue.onSubmittedWorkDone();
      };
    } else if (next === 'fawn-batch') {
      fawn ??= createFawnCommandBackend(native);
      submit = fawn.submit;
    } else {
      failValidation(`${FRONTEND}.route`, 'expected webgpu or fawn-batch');
    }
    submitRecording = submit;
    selected = next;
  }

  function createCommandEncoder(descriptor) {
    assertLive();
    const recording = createCommandRecording('command', descriptor);
    let active = ROOT_ENCODER;
    let finished = false;
    function assertOpen(target) {
      assertLive();
      if (finished) failValidation(FRONTEND, 'encoder already finished');
      if (active !== target) failValidation(FRONTEND, 'encoder or pass is not active');
    }

    function receiver(kind, target) {
      const methods = Object.create(null);
      for (const method of COMMAND_METHODS[kind]) {
        methods[method] = (...args) => {
          assertOpen(target);
          const childKind = Object.hasOwn(PASS_KINDS, method) ? PASS_KINDS[method] : undefined;
          const id = recording.append(target, method, args, childKind);
          if (childKind) {
            active = id;
            return receiver(childKind, id);
          }
          if (method === 'end') active = ROOT_ENCODER;
          return undefined;
        };
      }
      if (target === ROOT_ENCODER) {
        methods.finish = (finishDescriptor) => {
          assertOpen(target);
          const sealed = recording.seal(finishDescriptor);
          finished = true;
          recordings.add(sealed);
          return sealed;
        };
      }
      return Object.freeze(methods);
    }
    return receiver('command', ROOT_ENCODER);
  }

  setRoute(route);
  return Object.freeze({
    get route() { return selected; },
    setRoute,
    createCommandEncoder,
    submit(recording) {
      assertLive();
      if (!recordings.has(recording)) failValidation(FRONTEND, 'recording belongs to another frontend');
      // Both transports enqueue on the same queue before returning a completion.
      return submitRecording(recording);
    },
  });
}

export { createBrowserCommandFrontend };
