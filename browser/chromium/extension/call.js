// Give the call a camera track made of Fawn's material. Every frame stays on this device until
// the call itself sends it. The camera's own frames set the pace, so a hidden tab keeps moving.
import { createEngine } from './engine.js';
import { dress } from './track.js';
import { setVoice, wrapMicrophone } from './voice.js';
const CALL_POLICY = Object.freeze({ fadeS: 1.2, engineAttempts: 3, choiceWaitS: 1 });
// null until the extension has reported the saved choice.
let effect = null;
document.addEventListener('fawn-effect', event => {
  effect = ['flow', 'wave', 'particles'].includes(event.detail) ? event.detail : '';
});
let settle;
const voiceKnown = new Promise(resolve => { settle = resolve; setTimeout(resolve, CALL_POLICY.choiceWaitS * 1000); });
document.addEventListener('fawn-voice', event => { setVoice(JSON.parse(event.detail)); settle(); });
document.dispatchEvent(new CustomEvent('fawn-ready'));

function transform(source) {
  const processor = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 });
  const output = new MediaStreamTrackGenerator({ kind: 'video' });
  const reader = processor.readable.getReader(), writer = output.writable.getWriter();
  let engine = null, engineSize = '', opening = false, attempts = 0, shown = 0, last = null, chosen = '', ended = false;
  // Whether the call may see the plain camera: only while Off, or while fading from it.
  let plain = false, waited = 0;
  const blend = document.createElement('canvas'), blendContext = blend.getContext('2d');

  // A call can resize its camera. The old engine keeps drawing until its replacement is ready.
  function open(frame) {
    const size = `${frame.displayWidth}x${frame.displayHeight}`;
    if (engine && engineSize !== size && !opening) attempts = 0;
    if ((engine && engineSize === size) || opening || attempts >= CALL_POLICY.engineAttempts) return;
    opening = true;
    let own;
    attempts++;
    createEngine(frame.displayWidth, frame.displayHeight, chosen, () => { if (engine === own) { engine = null; shown = 0; } }).then(created => {
      if (ended) { created.destroy(); return; }
      engine?.destroy();
      engine = own = created;
      engineSize = size;
    }, error => console.warn('Fawn: the effect could not start.', error)).finally(() => { opening = false; });
  }
  function paint(frame, alpha) {
    blendContext.globalAlpha = alpha;
    if (plain) blendContext.drawImage(frame, 0, 0, blend.width, blend.height);
    else blendContext.fillRect(0, 0, blend.width, blend.height);
  }
  const wrap = (image, frame) => new VideoFrame(image, { timestamp: frame.timestamp, duration: frame.duration ?? undefined, alpha: 'discard' });
  // Without a working effect, send the plain camera only if it is allowed; otherwise black.
  function fallback(frame) {
    if (plain) return frame;
    Object.assign(blend, { width: frame.displayWidth, height: frame.displayHeight });
    paint(frame, 1);
    return wrap(blend, frame);
  }
  async function convert(frame) {
    const dt = last === null ? 0 : Math.min(0.1, Math.max(0, (frame.timestamp - last) / 1e6));
    last = frame.timestamp;
    waited += dt;
    if (effect === '' || (effect === null && waited > CALL_POLICY.choiceWaitS)) plain = true;
    if (effect) { chosen = effect; open(frame); } else if (!engine) attempts = 0;
    if (!engine || (!effect && shown === 0)) return fallback(frame);
    const current = engine;
    if (!await current.render(frame, chosen)) return fallback(frame);
    shown = Math.min(1, Math.max(0, shown + (effect ? dt : -dt) / CALL_POLICY.fadeS));
    if (effect && shown === 1) plain = false;
    let image = current.canvas;
    if (shown < 1) {
      if (blend.width !== image.width || blend.height !== image.height) Object.assign(blend, { width: image.width, height: image.height });
      blendContext.globalAlpha = 1;
      blendContext.drawImage(image, 0, 0);
      paint(frame, 1 - shown * shown * (3 - 2 * shown));
      image = blend;
    }
    const result = wrap(image, frame);
    if (!effect && shown === 0) { current.destroy(); engine = null; attempts = 0; }
    return result;
  }
  (async () => {
    try {
      for (;;) {
        const { done, value: frame } = await reader.read();
        if (done) break;
        let result = frame;
        try { result = await convert(frame); } catch (error) {
          console.warn('Fawn: the effect stopped.', error);
          engine?.destroy(); engine = null; shown = 0;
          result = fallback(frame);
        }
        if (result !== frame) frame.close();
        await writer.write(result);
      }
    } catch { /* The call closed the generated track. */ }
    ended = true;
    engine?.destroy();
    engine = null;
    source.stop();
    await writer.close().catch(() => {});
  })();
  return dress(output, source);
}
const native = MediaDevices.prototype.getUserMedia;
const streams = 'MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window;
if (native && streams) {
  MediaDevices.prototype.getUserMedia = async function getUserMedia(constraints) {
    const stream = await native.call(this, constraints);
    const [source] = stream.getVideoTracks(), [microphone] = stream.getAudioTracks();
    const tracks = [];
    if (microphone) {
      await voiceKnown;
      tracks.push(await wrapMicrophone(microphone));
    }
    if (source) try { tracks.push('gpu' in navigator ? transform(source) : source); } catch (error) {
      console.warn('Fawn: the camera is unchanged.', error);
      tracks.push(source);
    }
    return tracks.every(track => stream.getTracks().includes(track)) ? stream : new MediaStream(tracks);
  };
}
