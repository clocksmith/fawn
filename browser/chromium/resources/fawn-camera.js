// Camera mode: frames stay on this device and become particle targets, never an upload.
import { INPUT_SIZE, createPersonModel } from './fawn-person.js';
const CAMERA_POLICY = Object.freeze({ version: 2, width: 640, height: 480, minimumIntervalMs: 33, lostMs: 700, motionHoldS: 0.08, motionGapS: 0.25, arrivalMs: 6000,
  sliceMs: 5, maxSlices: 6 });

export function createCameraMode({ grid, extent, apply, lose, onChange, onError }) {
  const video = document.createElement('video');
  video.muted = video.playsInline = true;
  let model, worker = null, answer = null, stream = null, state = 'off', session = 0;
  let motion = null, motionAt = 0;
  let slices = 1, turn = null, spare = null;
  let reading = false, shaping = null, lastRun = 0, lastSeen = 0, arrivedAt = 0, visible = false;

  function set(next) {
    state = next;
    onChange(next);
  }
  // quiet: the page asked by itself, so a refusal is not reported as a failure.
  async function start(device, { quiet = false } = {}) {
    if (state !== 'off') return;
    const current = ++session;
    set('starting');
    let opened;
    try {
      // Ask for the camera first: the model is only fetched once a person has agreed.
      opened = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: 'user', width: { ideal: CAMERA_POLICY.width }, height: { ideal: CAMERA_POLICY.height } } });
      if (current !== session) { opened.getTracks().forEach(track => track.stop()); return; }
      stream = opened;
      stream.getVideoTracks()[0].addEventListener('ended', stop);
      video.srcObject = stream;
      await video.play();
      model ??= (async () => {
        const response = await fetch(new URL('./fawn-person.bin', import.meta.url));
        if (!response.ok) throw Error('Could not load the camera model.');
        const network = await createPersonModel(device, await response.arrayBuffer());
        // Time it on this GPU: a slow one spreads each frame of the network over several drawn frames.
        const blank = new Float32Array(INPUT_SIZE * INPUT_SIZE * 4);
        let fastest = Infinity;
        for (let i = 0; i < 3; i++) {
          const began = performance.now();
          await network.segment(blank);
          fastest = Math.min(fastest, performance.now() - began);
        }
        slices = Math.max(1, Math.min(CAMERA_POLICY.maxSlices, Math.round(fastest / CAMERA_POLICY.sliceMs)));
        return network;
      })();
      await model;
      if (current !== session) return;
      worker ??= new Worker(new URL('./fawn-portrait-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => { const reply = answer; answer = null; data.error ? reply.reject(Error(data.error)) : reply.resolve(data); };
      worker.onerror = () => { answer?.reject(Error('The camera could not be read.')); answer = null; };
      await shaping;
      worker.postMessage({ reset: true, grid, frame: INPUT_SIZE });
      visible = false;
      set('on');
    } catch (error) {
      if (current !== session) return;
      if (stream) model = undefined;
      stop();
      if (quiet && ['NotAllowedError', 'NotFoundError'].includes(error.name)) return;
      onError(error.name === 'NotAllowedError' ? 'Camera access is blocked.'
        : error.name === 'NotFoundError' ? 'No camera found.' : error.message || 'Camera unavailable.');
    }
  }
  function stop() {
    if (state === 'off') return;
    session++;
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    if (visible) { visible = false; lose(); }
    set('off');
  }
  // The worker does one job at a time.
  function ask(message, transfer) {
    return new Promise((resolve, reject) => { answer = { resolve, reject }; worker.postMessage(message, transfer); });
  }
  const nextFrame = () => new Promise(resolve => { turn = resolve; });
  function failed(error, current) {
    if (current === session) { stop(); onError(error.message || 'Camera unavailable.'); }
  }
  // Called once per drawn frame. A blend draws two scenes, so the network takes smaller slices then.
  async function tick(now, blending = false) {
    const waiting = turn;
    turn = null;
    waiting?.();
    if (state !== 'on' || reading || now - lastRun < CAMERA_POLICY.minimumIntervalMs || !video.videoWidth) return;
    reading = true;
    const gapS = (now - lastRun) / 1000;
    lastRun = now;
    const current = session;
    try {
      const area = extent(), network = await model, image = await createImageBitmap(video);
      await shaping;
      if (current !== session) return;
      const { input, pixels } = await ask({ image, extent: area }, [image]);
      const mask = await network.segment(input, gapS < CAMERA_POLICY.motionGapS ? gapS : 0,
        blending && slices > 1 ? CAMERA_POLICY.maxSlices : slices, nextFrame);
      if (current !== session) return;
      motion = network.motion;
      motionAt = performance.now();
      await shaping;
      if (current !== session) return;
      // The next frame can enter the network while the worker shapes this one.
      shaping = shapeFrame(pixels, mask, area, now, current);
    } catch (error) { failed(error, current); } finally { reading = false; }
  }
  async function shapeFrame(pixels, mask, area, now, current) {
    try {
      const progress = visible ? Math.min(1, (now - arrivedAt) / CAMERA_POLICY.arrivalMs) : 0;
      const returned = spare;
      spare = null;
      const { shape } = await ask({ pixels, mask, extent: area, arrival: progress ** 3, spare: returned },
        [pixels.buffer, mask.buffer, ...(returned ?? []).map(array => array.buffer)]);
      if (shape) spare = [shape.targets, shape.raster];
      if (current !== session) return;
      if (shape) {
        const arrived = !visible;
        lastSeen = now;
        if (arrived) arrivedAt = now;
        visible = true;
        apply(shape, arrived);
      } else if (visible && now - lastSeen > CAMERA_POLICY.lostMs) {
        visible = false;
        lose();
      }
    } catch (error) { failed(error, current); }
  }
  return {
    supported: () => location.protocol !== 'file:' && Boolean(navigator.mediaDevices?.getUserMedia),
    start, stop, tick, state: () => state,
    // Give drawing more of a busy GPU. False when there is nothing left to give.
    yieldTime() {
      if (state !== 'on' || slices >= CAMERA_POLICY.maxSlices) return false;
      slices = Math.min(CAMERA_POLICY.maxSlices, slices + 2);
      return true;
    },
    // The person's movement, fading quickly when frames stop arriving.
    motion: () => (state === 'on' && motion
      ? { buffer: motion, strength: Math.exp(-(performance.now() - motionAt) / 1000 / CAMERA_POLICY.motionHoldS) } : null), visible: () => visible,
    destroy() {
      stop();
      model?.then(created => created.destroy(), () => {});
      model = undefined;
      motion = null;
      worker?.terminate();
      worker = null;
    },
  };
}
export { CAMERA_POLICY };
