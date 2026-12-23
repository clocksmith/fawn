// Fawn's one menu, under the call controls: Gemini's access to Deco, and picking a movie or a place to eat.
(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`.deco { --at: 0; position: relative; display: grid; grid-template-columns: 76px var(--w, 76px); width: max-content; height: 48px; margin: 12px 0 0; padding: 4px; box-sizing: border-box; border: 1px solid #ffffff26; border-radius: 24px; }
    .deco::before { content: ''; position: absolute; inset: 4px auto 4px 4px; width: calc(76px + var(--at) * (var(--w, 76px) - 76px)); border-radius: 20px; background: #ffffff2e; box-shadow: inset 0 0 0 1px #ffffff4d; transform: translateX(calc(var(--at) * 76px)); transition: transform .6s cubic-bezier(.6, 0, .2, 1), width .6s cubic-bezier(.6, 0, .2, 1); }
    #deco-movies { --w: 124px; }
    .deco button { position: relative; padding: 0; border: 0; border-radius: 20px; background: none; color: #fff; font: inherit; cursor: pointer; }
    .deco button[aria-pressed="false"] { opacity: .72; } .deco :focus-visible { outline: 2px solid #b4c8ff; }
    .deco[data-state="starting"]::before { animation: wait 1.2s ease-in-out infinite alternate; } @keyframes wait { to { background: #ffffff0d; } }
    .deco-why { max-width: 300px; margin: 8px 6px 0; line-height: 1.35; font-weight: 450; color: #ffb4a8; } .deco-why:empty { display: none; }
    @media (prefers-reduced-motion: reduce) { .deco::before { animation: none !important; transition: none; } }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const row = (id, name, label, turn) => {
    const group = Object.assign(document.createElement('div'), { id: `deco-${id}`, className: 'deco' });
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    const [off, on] = ['Off', name].map((textContent) => group.appendChild(Object.assign(document.createElement('button'), { textContent, type: 'button' })));
    const show = (active) => {
      group.style.setProperty('--at', active ? 1 : 0);
      off.setAttribute('aria-pressed', String(!active));
      on.setAttribute('aria-pressed', String(active));
    };
    off.onclick = () => { show(false); turn(false); };
    on.onclick = () => { show(true); turn(true); };
    show(false);
    document.body.append(group);
    return { group, show };
  };

  const tell = async (op) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return chrome.tabs.sendMessage(tab.id, { to: 'deco-page', op }, { frameId: 0 }).catch(() => null); // Null: not a Gemini page.
  };
  const gemini = row('gemini', 'Gemini', 'Gemini’s access to Deco', async (on) => {
    if (await tell(on ? 'on' : 'off') || !on) return;
    await chrome.storage.local.set({ decoStart: Date.now() });
    chrome.tabs.create({ url: 'https://gemini.google.com/app' });
  });
  tell('state').then((answer) => gemini.show(Boolean(answer?.on)));

  const ask = (what) => chrome.runtime.sendMessage({ to: 'movies', what }).catch(() => {});
  const movies = row('movies', 'Dinner and a show', 'Pick a movie or a place to eat together, out loud', (on) => ask(on ? 'on' : 'off'));
  const why = document.body.appendChild(Object.assign(document.createElement('p'), { className: 'deco-why' }));
  why.setAttribute('role', 'status');
  const draw = ({ state = 'off', why: text = '' } = {}) => {
    movies.group.dataset.state = state;
    movies.show(state === 'on' || state === 'starting');
    why.textContent = state === 'bad' ? text : '';
  };
  chrome.storage.onChanged.addListener((changes) => changes.movies && draw(changes.movies.newValue));
  chrome.storage.local.get('movies').then((saved) => {
    draw(saved.movies);
    if (saved.movies?.state !== 'starting') ask('state');
  });
})();
