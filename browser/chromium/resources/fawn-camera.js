// Camera mode: frames stay on this device and become particle targets, never an upload.
import { INPUT_SIZE, createPersonModel } from './fawn-person.js';
import { createPortrait } from './fawn-portrait.js';
const CAMERA_POLICY = Object.freeze({ version: 1, width: 640, height: 480, minimumIntervalMs: 33, lostMs: 700, motionHoldS: 0.08, motionGapS: 0.25, arrivalMs: 6000 });

export function createCameraMode({ grid, extent, apply, lose, onChange, onError }) {
  const video = document.createElement('video');
  video.muted = video.playsInline = true;
  const frame = document.createElement('canvas');
  frame.width = frame.height = INPUT_SIZE;
  const context = frame.getContext('2d', { willReadFrequently: true });
  let model, portrait, stream = null, state = 'off', session = 0;
  let motion = null, motionAt = 0;
  let busy = false, lastRun = 0, lastSeen = 0, arrivedAt = 0, visible = false;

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
        return createPersonModel(device, await response.arrayBuffer());
      })();
      await model;
      if (current !== session) return;
      portrait = createPortrait(grid, INPUT_SIZE);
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
  // Mirror the camera and crop it to the visible canvas, stretched to the model's square.
  function capture([width, height]) {
    const scale = Math.max(width / video.videoWidth, height / video.videoHeight);
    const w = width / scale, h = height / scale;
    context.setTransform(-1, 0, 0, 1, INPUT_SIZE, 0);
    context.drawImage(video, (video.videoWidth - w) / 2, (video.videoHeight - h) / 2, w, h, 0, 0, INPUT_SIZE, INPUT_SIZE);
    return context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
  }
  async function tick(now) {
    if (state !== 'on' || busy || now - lastRun < CAMERA_POLICY.minimumIntervalMs || !video.videoWidth) return;
    busy = true;
    const gapS = (now - lastRun) / 1000;
    lastRun = now;
    const current = session;
    try {
      const area = extent(), pixels = capture(area);
      const network = await model;
      const mask = await network.segment(pixels, gapS < CAMERA_POLICY.motionGapS ? gapS : 0);
      if (current !== session) return;
      motion = network.motion;
      motionAt = performance.now();
      const progress = visible ? Math.min(1, (now - arrivedAt) / CAMERA_POLICY.arrivalMs) : 0;
      const shape = portrait.update(pixels, mask, area, progress ** 3);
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
    } catch (error) {
      if (current === session) { stop(); onError(error.message || 'Camera unavailable.'); }
    } finally { busy = false; }
  }
  return {
    supported: () => location.protocol !== 'file:' && Boolean(navigator.mediaDevices?.getUserMedia),
    start, stop, tick, state: () => state,
    // The person's movement, fading quickly when frames stop arriving.
    motion: () => (state === 'on' && motion
      ? { buffer: motion, strength: Math.exp(-(performance.now() - motionAt) / 1000 / CAMERA_POLICY.motionHoldS) } : null), visible: () => visible,
    destroy() {
      stop();
      model?.then(created => created.destroy(), () => {});
      model = undefined;
      motion = null;
    },
  };
}
export { CAMERA_POLICY };
