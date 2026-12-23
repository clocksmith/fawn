// Give the call a camera track made of Fawn's material. Every frame stays on this device until
// the call itself sends it.
import { createEngine } from './engine.js';
import { dress } from './track.js';
import { setVoice, wrapMicrophone } from './voice.js';
const CALL_POLICY = Object.freeze({ fadeS: 1.2, engineAttempts: 3, choiceWaitS: 1, fps: 60, stillMs: 50, keepS: 10 });
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
// null until the extension has reported the saved choice.
let effect = null;
document.addEventListener('fawn-effect', event => {
  effect = ['flow', 'wave', 'particles'].includes(event.detail) ? event.detail : '';
});
let settle;
const voiceKnown = new Promise(resolve => { settle = resolve; setTimeout(resolve, CALL_POLICY.choiceWaitS * 1000); });
document.addEventListener('fawn-voice', event => { setVoice(JSON.parse(event.detail)); settle(); });
tell('fawn-ready');
// The controls show while the call holds a camera or microphone.
let held = 0;
function hold(change) { held += change; tell('fawn-live', held > 0); }

// One body of material per camera. The lobby and the call, or two sizes of one camera, share it, so
// the picture carries on from one to the next. It draws at the screen's pace while the page is
// showing; in a hidden tab, where the screen's clock stops, the camera's own frames set the pace.
const stages = new Map();
function createStage(key) {
  const outputs = new Set();
  let engine = null, opening = false, attempts = 0, shown = 0, chosen = '', parked = 0, looping = false;
  // Whether the call may see the plain camera: only while Off, or while fading from it.
  let plain = false, waited = 0, last = null, screenAt = -Infinity, stamp = 0;
  let lead = null, latest = null;
  const blend = document.createElement('canvas'), blendContext = blend.getContext('2d');

  function open(frame) {
    if (engine || opening || attempts >= CALL_POLICY.engineAttempts) return;
    opening = true;
    let own;
    attempts++;
    createEngine(frame.displayWidth, frame.displayHeight, chosen, () => { if (engine === own) drop(); }).then(created => {
      if (stages.get(key) !== stage) { created.destroy(); return; }
      engine = own = created;
      shown = 0;
      if (latest) engine.resize(latest.displayWidth, latest.displayHeight);
    }, error => console.warn('Fawn: the effect could not start.', error)).finally(() => { opening = false; });
  }
  function drop() {
    const old = engine;
    engine = null;
    shown = 0;
    old?.destroy();
  }
  function keep(frame) {
    latest?.close();
    latest = frame;
  }
  function paint(frame, alpha) {
    blendContext.globalAlpha = alpha;
    if (plain && frame) blendContext.drawImage(frame, 0, 0, blend.width, blend.height);
    else blendContext.fillRect(0, 0, blend.width, blend.height);
  }
  function size(width, height) {
    if (blend.width !== width || blend.height !== height) Object.assign(blend, { width, height });
  }
  function send(image, only = null) {
    // Plain and drawn frames share one clock, which never goes back.
    stamp = Math.max(stamp + 1, Math.round(performance.now() * 1000));
    for (const output of only ? [only] : outputs) output.write(image, stamp);
  }
  // Without a working effect, send the plain camera only if it is allowed; otherwise black.
  function fallback(frame, output) {
    if (plain) { send(frame, output); return; }
    size(frame.displayWidth, frame.displayHeight);
    paint(null, 1);
    send(blend, output);
  }
  function draw(now) {
    const gap = last === null ? 0 : Math.min(0.1, Math.max(0, (now - last) / 1000));
    try {
      if (!engine.draw(gap, chosen)) return;
      last = now;
      shown = Math.min(1, Math.max(0, shown + (effect ? gap : -gap) / CALL_POLICY.fadeS));
      if (effect && shown === 1) plain = false;
      if (shown === 1) { send(engine.canvas); return; }
      size(engine.canvas.width, engine.canvas.height);
      blendContext.globalAlpha = 1;
      blendContext.drawImage(engine.canvas, 0, 0);
      paint(latest, 1 - shown * shown * (3 - 2 * shown));
      send(blend);
      if (!effect && shown === 0) { drop(); attempts = 0; }
    } catch (error) {
      console.warn('Fawn: the effect stopped.', error);
      drop();
    }
  }
  function screen(now) {
    if (!engine || !outputs.size) { looping = false; return; }
    requestAnimationFrame(screen);
    screenAt = performance.now();
    // Screens faster than this gain nothing in a call. Allow a few milliseconds of jitter.
    if (last === null || now - last >= 1000 / CALL_POLICY.fps - 4) draw(now);
  }
  const stage = {
    // A camera frame for one output. Takes ownership of it.
    receive(frame, output) {
      const now = performance.now();
      if (output !== lead) {
        // An older copy of the same camera: it needs its own frames only while nothing is drawn.
        if (!engine || (!effect && shown === 0)) fallback(frame, output);
        frame.close();
        return;
      }
      waited += Math.min(0.1, lead.seenAt === null ? 0 : (now - lead.seenAt) / 1000);
      lead.seenAt = now;
      if (effect === '' || (effect === null && waited > CALL_POLICY.choiceWaitS)) plain = true;
      if (effect) { chosen = effect; open(frame); } else if (!engine) attempts = 0;
      if (!engine || (!effect && shown === 0)) { fallback(frame, output); keep(frame); return; }
      keep(frame);
      engine.resize(frame.displayWidth, frame.displayHeight);
      const showing = now - screenAt < CALL_POLICY.stillMs;
      engine.see(frame, showing);
      if (!looping) { looping = true; requestAnimationFrame(screen); }
      if (!showing) draw(now);
    },
    join(output) {
      clearTimeout(parked);
      // Nobody was watching, so nothing has been allowed yet.
      if (!outputs.size) { plain = false; waited = 0; last = null; }
      outputs.add(output);
      lead = output;
    },
    leave(output) {
      outputs.delete(output);
      if (lead === output) lead = [...outputs].at(-1) ?? null;
      if (outputs.size) return;
      latest?.close();
      latest = null;
      // Joining from a lobby closes one camera and opens another. Keep the material in between.
      parked = setTimeout(() => { stages.delete(key); drop(); }, CALL_POLICY.keepS * 1000);
    },
  };
  return stage;
}

function transform(source) {
  const processor = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 1 });
  const generated = new MediaStreamTrackGenerator({ kind: 'video' });
  const reader = processor.readable.getReader(), writer = generated.writable.getWriter();
  const key = source.getSettings().deviceId ?? source.id;
  if (!stages.has(key)) stages.set(key, createStage(key));
  const stage = stages.get(key);
  let ended = false, stop;
  const closed = new Promise(resolve => { stop = resolve; });
  const output = {
    seenAt: null,
    write(image, timestamp) {
      if (ended || writer.desiredSize <= 0) return;
      const frame = new VideoFrame(image, { timestamp, alpha: 'discard' });
      writer.write(frame).catch(() => { frame.close(); stop({ done: true }); });
    },
  };
  stage.join(output);
  hold(1);
  (async () => {
    try {
      for (;;) {
        const { done, value: frame } = await Promise.race([reader.read(), closed]);
        if (done) break;
        stage.receive(frame, output);
      }
    } catch (error) { console.warn('Fawn: the camera stopped.', error); }
    ended = true;
    stage.leave(output);
    hold(-1);
    source.stop();
    reader.cancel().catch(() => {});
    await writer.close().catch(() => {});
  })();
  return dress(generated, source);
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
      tracks.push(await wrapMicrophone(microphone, hold));
    }
    if (source) try { tracks.push('gpu' in navigator ? transform(source) : source); } catch (error) {
      console.warn('Fawn: the camera is unchanged.', error);
      tracks.push(source);
    }
    return tracks.every(track => stream.getTracks().includes(track)) ? stream : new MediaStream(tracks);
  };
}
