// Carries calls from Gemini's page, and Fawn's own menu, to the helper on this Mac. Nothing else may ask.
const HELPER = 'one.fawn.deco';
let port = null;
let next = 0;
const waiting = new Map();
function connect() {
  if (port) return port;
  const mine = (port = chrome.runtime.connectNative(HELPER));
  mine.onMessage.addListener(({ id, value, error }) => {
    waiting.get(id)?.({ value, error });
    waiting.delete(id);
  });
  mine.onDisconnect.addListener(() => {
    const why = chrome.runtime.lastError?.message ?? 'The Deco helper stopped';
    if (port === mine) port = null;
    for (const [id, item] of waiting) if (item.port === mine) { item({ error: why }); waiting.delete(id); }
  });
  return mine;
}
// The Movies switch. Starting takes a while and the menu may close, so this waits and then opens the page.
const helper = (input) => new Promise((done, fail) => {
  const id = ++next;
  const to = connect();
  waiting.set(id, Object.assign(({ value, error }) => (error ? fail(new Error(error)) : done(value)), { port: to }));
  to.postMessage({ id, op: 'movies', input });
});
const note = (movies) => {
  chrome.action.setBadgeText({ text: movies.state === 'starting' ? '…' : movies.state === 'bad' ? '!' : '' });
  return chrome.storage.local.set({ movies });
};
async function wall(server) {
  const url = chrome.runtime.getURL(`movies/index.html?port=${new URL(server).port}`);
  const open = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] })).find(({ documentUrl }) => documentUrl?.startsWith(url));
  if (!open) return chrome.tabs.create({ url });
  await chrome.tabs.update(open.tabId, { active: true });
  return chrome.windows.update(open.windowId, { focused: true });
}
async function movies(what) {
  try {
    if (what === 'on') await note({ state: 'starting' });
    const { on, url } = await helper(what);
    if (what === 'on') await wall(url);
    await note({ state: on ? 'on' : 'off' });
  } catch (error) {
    await note({ state: 'bad', why: error.message });
  }
}
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.to !== 'movies' || sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('popup.html'))) return;
  if (['on', 'off', 'state'].includes(message.what)) movies(message.what);
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.to !== 'deco') return;
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || new URL(sender.url).origin !== 'https://gemini.google.com') return;
  const { op, tool, input, approved } = message;
  const id = ++next;
  try {
    const to = connect();
    waiting.set(id, Object.assign(reply, { port: to }));
    to.postMessage({ id, op, tool, input, approved: approved === true });
  } catch (error) {
    waiting.delete(id);
    reply({ error: error.message });
  }
  return true;
});
