// Pass the saved choices from the extension to the page's track wrappers.
const KEYS = ['effect', 'voice'];
let saved = {};
const tell = (name, detail) => document.dispatchEvent(new CustomEvent(name, { detail }));
function send() {
  tell('fawn-effect', saved.effect ?? '');
  tell('fawn-voice', JSON.stringify({ on: saved.voice === 'unison', url: chrome.runtime.getURL('voice-worklet.js') }));
}
document.addEventListener('fawn-ready', send);
chrome.storage.local.get(KEYS).then(stored => { saved = stored; send(); });
chrome.storage.onChanged.addListener(changes => {
  const changed = KEYS.filter(key => changes[key]);
  for (const key of changed) saved[key] = changes[key].newValue;
  if (changed.length) send();
});
// An earlier build kept a recorded phrase; nothing uses it now.
chrome.storage.local.remove(['take', 'record', 'recordError']);
