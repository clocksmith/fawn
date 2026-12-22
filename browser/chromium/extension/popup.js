function switcher(id, key) {
  const group = document.querySelector(id), buttons = [...group.children];
  const show = value => {
    group.style.setProperty('--at', buttons.findIndex(button => button.dataset[key] === value));
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset[key] === value));
  };
  for (const button of buttons) button.onclick = () => {
    show(button.dataset[key]);
    chrome.storage.local.set({ [key]: button.dataset[key] });
  };
  return show;
}
const showEffect = switcher('#effects', 'effect'), showVoice = switcher('#voices', 'voice');
const refresh = () => chrome.storage.local.get().then(({ effect = '', voice = '' }) => { showEffect(effect); showVoice(voice); });
chrome.storage.onChanged.addListener(refresh);
refresh();
