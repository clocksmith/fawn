import { CONTROL_STYLE, createControls } from './controls.js';
const sheet = new CSSStyleSheet();
sheet.replaceSync(CONTROL_STYLE);
document.adoptedStyleSheets = [sheet];
const root = document.getElementById('settings');
let local = {};
const show = createControls(root, on => queryCall(on));
const refresh = async () => show({ ...await chrome.storage.local.get(['voice', 'effect', 'lead']), ...local });
async function queryCall(on) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  local = tab ? await chrome.tabs.sendMessage(tab.id, { type: 'fawn-monitor', on }, { frameId: 0 }).catch(() => ({})) : {};
  refresh();
}
chrome.storage.onChanged.addListener(changes => {
  if (changes.voice && !changes.voice.newValue) local.monitor = false;
  refresh();
});
refresh();
queryCall();
document.getElementById('studio').onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL('jinxycat/index.html') });
