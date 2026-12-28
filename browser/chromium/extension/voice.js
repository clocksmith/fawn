// Jinxycat: a second speaker made from the live microphone the call has already opened.
import { mixVoice } from '../jinxycat/mic.mjs';
import { dress } from './track.js';
let settings = { on: false, url: '' };
const mixes = new Set();

export function setVoice(next) {
  settings = next;
  route();
}
function route() {
  let listen = settings.on && settings.monitor;
  for (const mix of mixes) {
    mix.set(settings.on, settings.leadMs);
    // A lobby and a call can hold the same microphone at once.
    mix.listen(Boolean(listen));
    listen = false;
  }
}
function changed() {
  if (!mixes.size) settings.monitor = false;
  document.dispatchEvent(new CustomEvent('fawn-microphone', { detail: mixes.size > 0 }));
  route();
}
// Solo passes the microphone through sample for sample, so the partner can start and stop during a call.
export async function wrapMicrophone(source, hold) {
  if (!settings.url) return source;
  try {
    // The microphone's own rate, so nothing is resampled on the way in.
    const { sampleRate } = source.getSettings();
    const context = new AudioContext({ latencyHint: 'interactive', ...(sampleRate ? { sampleRate } : {}) });
    const mix = await mixVoice(context, source, settings.url, settings.on, { monitor: true });
    // The choice may have changed while the audio was starting.
    mixes.add(mix);
    changed();
    // A suspended context would silence the person, for example after the computer sleeps.
    context.addEventListener('statechange', () => {
      if (mixes.has(mix) && context.state !== 'running' && context.state !== 'closed') context.resume().catch(() => {});
    });
    hold(1);
    return dress(mix.track, source, () => {
      mixes.delete(mix);
      mix.close();
      changed();
      hold(-1);
    });
  } catch (error) {
    console.warn('Fawn: the microphone is unchanged.', error);
    return source;
  }
}
