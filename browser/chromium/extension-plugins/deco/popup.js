// Use the same two-position control as Fawn's call settings.
(() => {
  const group = document.createElement('div');
  group.id = 'deco-gemini';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Gemini’s access to Deco');
  group.style.setProperty('--n', 2);
  group.style.marginTop = '12px';
  const [off, on] = ['Off', 'Gemini'].map((textContent) =>
    group.appendChild(Object.assign(document.createElement('button'), { textContent, type: 'button' })));
  const show = (active) => {
    group.style.setProperty('--at', active ? 1 : 0);
    off.setAttribute('aria-pressed', String(!active));
    on.setAttribute('aria-pressed', String(active));
  };
  const tell = async (op) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.tabs.sendMessage(tab.id, { to: 'deco-page', op }, { frameId: 0 }).catch(() => null);
  };
  off.onclick = () => { show(false); tell('off'); };
  on.onclick = async () => {
    show(true);
    if (await tell('on')) return;
    await chrome.storage.local.set({ decoStart: Date.now() });
    chrome.tabs.create({ url: 'https://gemini.google.com/app' });
  };
  show(false);
  document.body.append(group);
  tell('state').then((answer) => show(Boolean(answer?.on)));
})();
