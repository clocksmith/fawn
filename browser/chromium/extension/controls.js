// The effect and voice switches, the same in the toolbar popup and on the call itself.
const GROUPS = [
  { key: 'effect', label: 'Effect', choices: [['', 'Off'], ['flow', 'Flows'], ['wave', 'Magnets'], ['particles', 'Particles']] },
  { key: 'voice', label: 'Voice', choices: [['', 'Solo'], ['unison', 'Unison']] },
];
export const CONTROL_STYLE = `
[role=group] { --at: 0; position: relative; width: max-content; margin: 0; display: grid; grid-template-columns: repeat(var(--n), 76px); height: 48px; padding: 4px; box-sizing: border-box; border: 1px solid #ffffff26; border-radius: 24px; }
[role=group] + [role=group] { margin-top: 12px; }
[role=group]::before { content: ''; position: absolute; inset: 4px auto 4px 4px; width: 76px; border-radius: 20px; background: #ffffff2e; box-shadow: inset 0 0 0 1px #ffffff4d; transform: translateX(calc(var(--at) * 100%)); transition: transform .6s cubic-bezier(.6, 0, .2, 1); }
[role=group] button { position: relative; padding: 0; border: 0; border-radius: 20px; background: none; color: #fff; font: inherit; cursor: pointer; transition: opacity .4s; }
[role=group] button[aria-pressed="false"] { opacity: .72; }
:focus-visible { outline: 2px solid #b4c8ff; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
`;
export function createControls(root) {
  const shows = GROUPS.map(({ key, label, choices }) => {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', label);
    group.style.setProperty('--n', choices.length);
    const show = value => {
      group.style.setProperty('--at', Math.max(0, choices.findIndex(([each]) => each === value)));
      for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset[key] === value));
    };
    for (const [value, name] of choices) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset[key] = value;
      button.textContent = name;
      button.onclick = () => { show(value); chrome.storage.local.set({ [key]: value }); };
      group.append(button);
    }
    root.append(group);
    return saved => show(saved[key] ?? '');
  });
  return saved => { for (const show of shows) show(saved); };
}
