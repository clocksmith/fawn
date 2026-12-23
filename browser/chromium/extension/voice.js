// Unison: a second speaker made from the live microphone the call has already opened.
import { mixVoice } from '../resources/fawn-voice.js';
import { dress } from './track.js';
let settings = { on: false, url: '' };
const mixes = new Set();

export function setVoice(next) {
  settings = next;
  for (const mix of mixes) mix.set(settings.on);
}
// Solo passes the microphone through sample for sample, so Unison can start and stop during a call.
export async function wrapMicrophone(source, hold) {
  if (!settings.url) return source;
  try {
    // The microphone's own rate, so nothing is resampled on the way in.
    const { sampleRate } = source.getSettings();
    const context = new AudioContext({ latencyHint: 'interactive', ...(sampleRate ? { sampleRate } : {}) });
    const mix = await mixVoice(context, source, settings.url, settings.on);
    // The choice may have changed while the audio was starting.
    mix.set(settings.on);
    mixes.add(mix);
    // A suspended context would silence the person, for example after the computer sleeps.
    context.addEventListener('statechange', () => {
      if (mixes.has(mix) && context.state !== 'running' && context.state !== 'closed') context.resume().catch(() => {});
    });
    hold(1);
    return dress(mix.track, source, () => {
      mixes.delete(mix);
      mix.close();
      hold(-1);
    });
  } catch (error) {
    console.warn('Fawn: the microphone is unchanged.', error);
    return source;
  }
}
