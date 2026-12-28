// Pass the saved choices from the extension to the page's track wrappers, and show the controls.
import { createDock } from './dock.js';
const KEYS = ['effect', 'voice', 'lead', 'dock'];
let saved = {}, dock = null, active = false, monitor = false;
const state = () => ({ ...saved, active, monitor });
function listen(value) {
  monitor = active && Boolean(saved.voice) && value === true;
  send();
}
document.addEventListener('fawn-microphone', event => {
  active = event.detail === true;
  if (!active) monitor = false;
  dock?.show(state());
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== 'fawn-monitor' || sender.id !== chrome.runtime.id) return;
  if (typeof message.on === 'boolean') listen(message.on);
  reply({ active, monitor });
});
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
function send() {
  tell('fawn-effect', saved.effect ?? '');
  const on = ['unison', 'predict'].includes(saved.voice);
  if (!on) monitor = false;
  const leadMs = saved.voice === 'predict' ? saved.lead ?? 20 : 0;
  tell('fawn-voice', JSON.stringify({ on, leadMs, monitor, url: chrome.runtime.getURL('voice-worklet.js') }));
  dock?.show(state());
}
let known = false;
document.addEventListener('fawn-ready', () => { if (known) send(); });
document.addEventListener('fawn-live', event => {
  if (event.detail && !dock) { dock = createDock(listen); dock.show(state()); }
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
