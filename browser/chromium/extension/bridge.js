// Pass the saved choices from the extension to the page's track wrappers, and show the controls.
import { createDock } from './dock.js';
const KEYS = ['effect', 'voice', 'dock'];
let saved = {}, dock = null;
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
function send() {
  tell('fawn-effect', saved.effect ?? '');
  tell('fawn-voice', JSON.stringify({ on: saved.voice === 'unison', url: chrome.runtime.getURL('voice-worklet.js') }));
  dock?.show(saved);
}
let known = false;
document.addEventListener('fawn-ready', () => { if (known) send(); });
document.addEventListener('fawn-live', event => {
  if (event.detail && !dock) { dock = createDock(); dock.show(saved); }
  dock?.live(Boolean(event.detail));
});
chrome.storage.local.get(KEYS).then(stored => { saved = stored; known = true; send(); });
chrome.storage.onChanged.addListener(changes => {
  const changed = KEYS.filter(key => changes[key]);
  for (const key of changed) saved[key] = changes[key].newValue;
  if (changed.length) send();
});
// An earlier build kept a recorded phrase; nothing uses it now.
chrome.storage.local.remove(['take', 'record', 'recordError']);
