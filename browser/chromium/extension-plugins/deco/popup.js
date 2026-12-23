// Fawn's one menu: a row that turns Gemini's access on or off, under the call controls.
(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`#deco { --at: 0; position: relative; display: grid; grid-template-columns: repeat(2, 76px); width: max-content; height: 48px; margin: 12px 0 0; padding: 4px; box-sizing: border-box; border: 1px solid #ffffff26; border-radius: 24px; }
    #deco::before { content: ''; position: absolute; inset: 4px auto 4px 4px; width: 76px; border-radius: 20px; background: #ffffff2e; box-shadow: inset 0 0 0 1px #ffffff4d; transform: translateX(calc(var(--at) * 100%)); transition: transform .6s cubic-bezier(.6, 0, .2, 1); }
    #deco button { position: relative; padding: 0; border: 0; border-radius: 20px; background: none; color: #fff; font: inherit; cursor: pointer; }
    #deco button[aria-pressed="false"] { opacity: .72; } #deco :focus-visible { outline: 2px solid #b4c8ff; }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const row = Object.assign(document.createElement('div'), { id: 'deco' });
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Gemini’s access to Deco');
  const [off, on] = ['Off', 'Gemini'].map((textContent) => row.appendChild(Object.assign(document.createElement('button'), { textContent })));
  const show = (active) => {
    row.style.setProperty('--at', active ? 1 : 0);
    off.setAttribute('aria-pressed', String(!active));
    on.setAttribute('aria-pressed', String(active));
  };
  const tell = async (op) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.tabs.sendMessage(tab.id, { to: 'deco-page', op }, { frameId: 0 }).catch(() => null); // Null: not a Gemini page.
  };
  off.onclick = () => { show(false); tell('off'); };
  on.onclick = async () => {
    show(true);
    if (await tell('on')) return;
    await chrome.storage.local.set({ decoStart: Date.now() });
    chrome.tabs.create({ url: 'https://gemini.google.com/app' });
  };
  show(false);
  document.body.append(row);
  tell('state').then((answer) => show(Boolean(answer?.on)));
})();
