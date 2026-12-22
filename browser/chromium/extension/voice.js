// Unison: a second speaker made from the live microphone the call has already opened.
import { mixVoice } from '../resources/fawn-voice.js';
import { dress } from './track.js';
let settings = { on: false, url: '' };
const mixes = new Set();

export function setVoice(next) {
  settings = next;
  for (const mix of mixes) mix.set(settings.on);
}
export async function wrapMicrophone(source) {
  // With Voice on Solo as the call opens its microphone, the call gets the real track itself.
  if (!settings.on || !settings.url) return source;
  try {
    const mix = await mixVoice(new AudioContext({ latencyHint: 'interactive' }), source, settings.url, true);
    mix.set(settings.on);
    mixes.add(mix);
    return dress(mix.track, source, () => {
      mixes.delete(mix);
      mix.close();
    });
  } catch (error) {
    console.warn('Fawn: the microphone is unchanged.', error);
    return source;
  }
}
