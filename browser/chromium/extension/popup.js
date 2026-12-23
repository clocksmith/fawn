import { CONTROL_STYLE, createControls } from './controls.js';
const sheet = new CSSStyleSheet();
sheet.replaceSync(CONTROL_STYLE);
document.adoptedStyleSheets = [sheet];
const show = createControls(document.body);
const refresh = () => chrome.storage.local.get().then(show);
chrome.storage.onChanged.addListener(refresh);
refresh();
