// Carries calls from Gemini's page to the helper on this Mac, and nothing from anywhere else.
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
