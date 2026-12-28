// The controls on the call page: the fawn, which opens the two switches. It shows while the call
// holds a camera or microphone, and can be dragged out of the way.
import logo from 'fawn-logo';
import { CONTROL_STYLE, createControls } from './controls.js';
const DOCK_POLICY = Object.freeze({ size: 44, margin: 12, dragPx: 5, place: Object.freeze([0, 0.5]) });
const STYLE = `
:host { all: initial !important; }
:host([hidden]) { display: none !important; }
.dock { position: fixed; z-index: 2147483647; display: flex; gap: 8px; align-items: center; color-scheme: dark; color: #fff; font: 550 14px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.right { flex-direction: row-reverse; }
.fawn { flex: none; width: ${DOCK_POLICY.size}px; height: ${DOCK_POLICY.size}px; padding: 9px; box-sizing: border-box; border: 1px solid #ffffff40; border-radius: 50%; background: #0b0b0be6; color: #fff; cursor: pointer; touch-action: none; }
.fawn svg { display: block; width: 100%; height: 100%; fill: currentColor; pointer-events: none; }
.panel { padding: 12px; border: 1px solid #ffffff26; border-radius: 36px; background: #0b0b0be6; }
.panel[hidden] { display: none; }
`;
export function createDock(listen) {
  const host = document.createElement('div'), root = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STYLE + CONTROL_STYLE);
  root.adoptedStyleSheets = [sheet];
  const dock = document.createElement('div'), fawn = document.createElement('button'), panel = document.createElement('div');
  dock.className = 'dock'; fawn.className = 'fawn'; panel.className = 'panel';
  fawn.type = 'button';
  fawn.setAttribute('aria-label', 'Fawn');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', logo.viewBox);
  svg.setAttribute('aria-hidden', 'true');
  for (const d of logo.paths) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  fawn.append(svg);
  dock.append(fawn, panel);
  root.append(dock);
  host.hidden = true;
  const show = createControls(panel, listen);
  // Where the fawn sits, as a share of the free width and height.
  let place = DOCK_POLICY.place, drag = null, open = true;
  function arrange() {
    const { size, margin } = DOCK_POLICY, right = place[0] > 0.5;
    const x = margin + place[0] * Math.max(0, innerWidth - size - margin * 2);
    const y = margin + place[1] * Math.max(0, innerHeight - size - margin * 2);
    dock.classList.toggle('right', right);
    panel.hidden = !open;
    fawn.setAttribute('aria-expanded', String(open));
    // Open, the row is taller than the fawn: keep all of it on the page.
    const half = Math.max(size, dock.offsetHeight) / 2, middle = Math.min(innerHeight - margin - half, Math.max(margin + half, y + size / 2));
    dock.style.top = `${middle - half}px`;
    dock.style[right ? 'right' : 'left'] = `${right ? innerWidth - x - size : x}px`;
    dock.style[right ? 'left' : 'right'] = '';
  }
  fawn.addEventListener('pointerdown', event => {
    if (event.button) return;
    const box = fawn.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, dx: event.clientX - box.left, dy: event.clientY - box.top, moved: false };
    fawn.setPointerCapture(event.pointerId);
  });
  fawn.addEventListener('pointermove', event => {
    if (!drag) return;
    drag.moved ||= Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > DOCK_POLICY.dragPx;
    if (!drag.moved) return;
    const { size, margin } = DOCK_POLICY, share = (at, room) => Math.min(1, Math.max(0, (at - margin) / Math.max(1, room - size - margin * 2)));
    place = [share(event.clientX - drag.dx, innerWidth), share(event.clientY - drag.dy, innerHeight)];
    arrange();
  });
  let dragged = false;
  fawn.addEventListener('pointerup', () => {
    dragged = Boolean(drag?.moved);
    drag = null;
    if (dragged) chrome.storage.local.set({ dock: { place, open } });
  });
  fawn.addEventListener('pointercancel', () => { drag = null; });
  fawn.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    open = !open;
    arrange();
    chrome.storage.local.set({ dock: { place, open } });
  });
  // The call has its own single-key shortcuts.
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, event => event.stopPropagation());
  addEventListener('resize', () => { if (!host.hidden) arrange(); });
  return {
    show(saved) {
      show(saved);
      if (!drag) ({ place = DOCK_POLICY.place, open = true } = saved.dock ?? {});
      if (!host.hidden) arrange();
    },
    live(on) {
      host.hidden = !on;
      if (!on) return;
      if (!host.isConnected) document.documentElement.append(host);
      arrange();
    },
  };
}
