// The popup and the in-call panel share voice modes and prediction lead.
// Monitoring is local to the active call. It is never saved as a preference.
const GROUPS = [
  { key: 'effect', label: 'Effect', choices: [['', 'Off'], ['flow', 'Flows'], ['wave', 'Magnets'], ['particles', 'Particles']] },
  { key: 'voice', label: 'Voice', choices: [['', 'Solo'], ['unison', 'Follow'], ['predict', 'Predict']] },
];
export const CONTROL_STYLE = `
.fawn-controls { width: min(312px, calc(100vw - 110px)); font: 500 14px/1.3 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #fff; }
.fawn-controls [hidden] { display: none !important; }
.fawn-controls .heading { display: flex; align-items: center; justify-content: space-between; margin: 0 5px 7px; color: #bdbdbe; font-size: 12px; font-weight: 600; }
.fawn-controls .heading:not(:first-child) { margin-top: 16px; }
.fawn-controls [role=group] { --at: 0; position: relative; display: grid; grid-template-columns: repeat(var(--n), 1fr); height: 42px; padding: 3px; box-sizing: border-box; border: 1px solid #ffffff26; border-radius: 23px; background: #ffffff07; }
.fawn-controls [role=group]::before { content: ''; position: absolute; inset: 3px auto 3px 3px; width: calc((100% - 6px) / var(--n)); border-radius: 20px; background: #ffffff26; box-shadow: inset 0 0 0 1px #ffffff38; transform: translateX(calc(var(--at) * 100%)); transition: transform .28s ease; }
.fawn-controls button { position: relative; min-width: 0; padding: 0; border: 0; border-radius: 20px; background: none; color: #fff; font: inherit; cursor: pointer; }
.fawn-controls [role=group] button[aria-pressed=false] { color: #b6b6b6; }
.fawn-controls button:hover { background: #ffffff12; }
.fawn-controls .lead { display: flex; align-items: center; gap: 10px; margin: 10px 5px; font-size: 13px; }
.fawn-controls input { flex: 1; min-width: 0; accent-color: #a3e5c6; }
.fawn-controls output { min-width: 46px; text-align: right; font-variant-numeric: tabular-nums; }
.fawn-controls .listen { width: 100%; padding: 8px; border: 1px solid #ffffff38; margin-top: 10px; font-size: 13px; }
.fawn-controls .listen[aria-pressed=true] { color: #a3e5c6; border-color: currentColor; }
.fawn-controls .hint { margin: 8px 5px 0; color: #bdbdbe; font-size: 12px; line-height: 1.4; }
.fawn-controls :focus-visible { outline: 2px solid #a3e5c6; }
@media (prefers-reduced-motion: reduce) { .fawn-controls [role=group]::before { transition: none; } }
`;
export function createControls(root, listen) {
  const controls = document.createElement('div');
  controls.className = 'fawn-controls';
  root.append(controls);
  const shows = GROUPS.map(({ key, label, choices }) => {
    const heading = document.createElement('div');
    heading.className = 'heading';
    heading.textContent = key === 'effect' ? 'Camera effect' : 'Jinxycat voice';
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.style.setProperty('--n', choices.length);
    for (const [value, name] of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset[key] = value;
      button.textContent = name;
      button.onclick = () => chrome.storage.local.set({ [key]: value });
      group.append(button);
    }
    controls.append(heading, group);
    return saved => {
      const value = saved[key] ?? '';
      group.style.setProperty('--at', Math.max(0, choices.findIndex(([each]) => each === value)));
      for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset[key] === value));
    };
  });
  const lead = document.createElement('label');
  lead.className = 'lead';
  const slider = Object.assign(document.createElement('input'), { type: 'range', min: 0, max: 80, step: 5 });
  slider.setAttribute('aria-label', 'Prediction lead');
  const value = document.createElement('output');
  slider.oninput = () => {
    value.textContent = slider.value + ' ms';
    chrome.storage.local.set({ lead: Number(slider.value) });
  };
  lead.append('Lead', slider, value);
  const hint = document.createElement('p');
  hint.className = 'hint';
  const hear = document.createElement('button');
  hear.type = 'button';
  hear.className = 'listen';
  hear.onclick = () => listen(hear.getAttribute('aria-pressed') !== 'true');
  controls.append(lead, hint, hear);
  return saved => {
    for (const show of shows) show(saved);
    lead.hidden = saved.voice !== 'predict';
    slider.value = saved.lead ?? 20;
    value.textContent = slider.value + ' ms';
    hint.textContent = saved.voice === 'predict' ? 'The call hears a second voice that anticipates pitch and volume on steady vowels.'
      : saved.voice === 'unison' ? 'The call hears a second voice that follows your speech.' : 'Only your microphone goes to the call.';
    hear.hidden = !saved.active || !saved.voice;
    hear.setAttribute('aria-pressed', String(Boolean(saved.monitor)));
    hear.textContent = saved.monitor ? 'Mute local playback' : 'Hear partner in headphones';
  };
}
