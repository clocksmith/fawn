(function attachFawnFormation(root) {
  'use strict';
  const POLICY = Object.freeze({ version: 4, delayS: 0.8, settleS: 3,
    interactionQuietS: 1, size: 0.76,
    noiseSeed: 7319, dyeRate: 1.6, diffusionRate: 5, force: 0.7, warp: 0.05 });
  const TRANSITION = Object.freeze({ version: 2, holdS: 0.3, disperseS: 1.6,
    responseRate: 8, epsilon: 0.00001, disperseForce: 0.9 });
  const PALETTE = Object.freeze({ base: Object.freeze([0.52, 0.64, 0.63]),
    span: Object.freeze([0.34, 0.27, 0.32]), phase: 2.1 });

  const WORKLOAD = Object.freeze({ version: 2, counts: [1024, 4096, 16384, 65536, 262144, 1048576, 4194304, 16777216],
    cycleCounts: [1024, 4096, 16384, 32768, 65536, 262144],
    steps: [1, 2, 4, 8], defaultCount: 65536, defaultSteps: 4, mobileCycleCount: 32768, mobileSteps: 2,
    defaultCounts: Object.freeze({ flow: 65536, wave: 65536, particles: 4096, cycle: 65536 }) });

  function configureWorkload(count, steps, kind, mobile = false) {
    if (!(kind in WORKLOAD.defaultCounts)) throw Error(`Unknown Fawn workload: ${kind}`);
    count.replaceChildren(...(kind === 'cycle' ? WORKLOAD.cycleCounts : WORKLOAD.counts).map(value => new Option(value.toLocaleString(), String(value))));
    steps.replaceChildren(...WORKLOAD.steps.map(value => new Option(String(value), String(value))));
    count.value = String(kind === 'cycle' && mobile ? WORKLOAD.mobileCycleCount : WORKLOAD.defaultCounts[kind]); steps.value = String(kind === 'cycle' && mobile ? WORKLOAD.mobileSteps : WORKLOAD.defaultSteps);
  }

  function limitCount(select, maximum) {
    for (const option of select.options) {
      option.disabled = Number(option.value) > maximum;
      if (option.disabled) option.textContent += ' (GPU limit)';
    }
    if (Number(select.value) > maximum) {
      const available = [...select.options].filter(option => !option.disabled);
      if (!available.length) throw Error('GPU storage limit cannot support this workload');
      select.value = available.at(-1).value;
    }
  }

  // Cover a square world: crop extra space instead of stretching its axes.
  function viewport(canvas) {
    const side = Math.max(canvas.clientWidth, canvas.clientHeight, 1);
    return [canvas.clientWidth / side, canvas.clientHeight / side];
  }

  function screenPoint(event, canvas) {
    const rect = canvas.getBoundingClientRect(), side = Math.max(rect.width, rect.height, 1);
    return [0.5 + (event.clientX - rect.left - rect.width / 2) / side,
      0.5 - (event.clientY - rect.top - rect.height / 2) / side];
  }

  function configure(select) {
    const key = 'fawn.formation';
    try {
      const stored = localStorage.getItem(key);
      if (stored === 'free' || stored === 'branded') select.value = stored;
    } catch { /* Storage may be unavailable; the authored default still works. */ }
    select.addEventListener('change', () => {
      try { localStorage.setItem(key, select.value); } catch { /* In-memory setting remains usable. */ }
    });
    return select.value === 'branded';
  }

  function ease(t) {
    return t ** 3 * (t * (t * 6 - 15) + 10);
  }

  function strength(ageS, enabled, schedule = POLICY) {
    if (!enabled) return 0;
    const delay = schedule.delayS, settle = schedule.settleS;
    return ease(Math.min(1, Math.max(0, (ageS - delay) / settle)));
  }

  function transition(schedule = POLICY) {
    const responseRate = schedule.responseRate ?? TRANSITION.responseRate;
    const introHoldS = schedule.introHoldS ?? TRANSITION.holdS;
    let age = 0, idle = 0, opening = false, quiet = 0, value = 0, velocity = 0;
    let releaseStart = null;
    return Object.freeze({
      reset(enabled, intro = false) {
        age = idle = velocity = 0; quiet = 0; releaseStart = null;
        opening = enabled && intro; value = opening ? 1 : 0;
      },
      // A held shape, such as a live portrait, gathers through every scene and blend.
      advance(dt, enabled, active, interacting = active, releaseProgress = 1, held = false) {
        if (dt <= 0) return value;
        const previousQuiet = quiet;
        quiet = interacting ? POLICY.interactionQuietS : Math.max(0, quiet - dt);
        const settlingDt = interacting ? 0 : Math.max(0, dt - previousQuiet);
        if (!active || interacting || !enabled) releaseStart = null;
        else if (releaseStart === null) releaseStart = value;
        if (!enabled) { idle = 0; quiet = 0; }
        if (!enabled || active) opening = false;
        age += dt;
        let target;
        if (opening) {
          const t = Math.min(1, Math.max(0, (age - introHoldS) / TRANSITION.disperseS));
          idle = Math.max(0, age - introHoldS - TRANSITION.disperseS);
          target = Math.max(1 - ease(t), strength(idle, true, schedule));
        } else {
          if (!active && enabled) idle += settlingDt;
          // The cycle's hand already displaces nearby parcels. Hold the global gather
          // during input instead of dissolving the whole mark a second time.
          target = active ? 0 : quiet > 0
            ? (schedule.interaction === 'local' ? value : 0)
            : strength(idle, enabled, schedule);
          // Scheduled release follows the appearance blend; input still releases immediately.
          if (releaseStart !== null) target = releaseStart * (1 - releaseProgress);
        }
        if (held) { target = 1; opening = false; releaseStart = null; }
        // Preserve value and velocity as targets change, including interruptions.
        const offset = value - target, rate = velocity + responseRate * offset;
        const decay = Math.exp(-responseRate * dt);
        value = target + (offset + rate * dt) * decay;
        velocity = (velocity - responseRate * rate * dt) * decay;
        if (Math.abs(value - target) < TRANSITION.epsilon && Math.abs(velocity) < TRANSITION.epsilon) {
          value = target; velocity = 0;
        }
        return Math.max(0, Math.min(1, value));
      },
      disperse() {
        if (!opening) return 0;
        const t = (age - introHoldS) / TRANSITION.disperseS;
        return t > 0 && t < 1 ? Math.sin(t * Math.PI) ** 2 * TRANSITION.disperseForce : 0;
      },
      retarget(immediate = false) {
        opening = false;
        idle = immediate ? schedule.delayS : 0;
        releaseStart = null;
      },
    });
  }

  function distances(mask, grid, inside) {
    const d = new Float32Array(grid * grid);
    for (let i = 0; i < d.length; i++) d[i] = (mask[i] > 0.5) === inside ? grid * 2 : 0;
    const diagonal = Math.SQRT2;
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      const i = y * grid + x;
      if (x) d[i] = Math.min(d[i], d[i - 1] + 1);
      if (y) {
        d[i] = Math.min(d[i], d[i - grid] + 1);
        if (x) d[i] = Math.min(d[i], d[i - grid - 1] + diagonal);
        if (x + 1 < grid) d[i] = Math.min(d[i], d[i - grid + 1] + diagonal);
      }
    }
    for (let y = grid - 1; y >= 0; y--) for (let x = grid - 1; x >= 0; x--) {
      const i = y * grid + x;
      if (x + 1 < grid) d[i] = Math.min(d[i], d[i + 1] + 1);
      if (y + 1 < grid) {
        d[i] = Math.min(d[i], d[i + grid] + 1);
        if (x) d[i] = Math.min(d[i], d[i + grid - 1] + diagonal);
        if (x + 1 < grid) d[i] = Math.min(d[i], d[i + grid + 1] + diagonal);
      }
    }
    return d;
  }

  function field(grid, canvas, logo, verticalInsets = { top: 0, bottom: 0 }) {
    const sketch = typeof logo?.getContext === 'function';
    if (!Number.isInteger(grid) || grid < 2 || (!sketch && !logo?.querySelector('path'))) {
      throw Error('Fawn formation requires a valid grid and logo paths');
    }
    const raster = document.createElement('canvas'); raster.width = raster.height = grid;
    const ctx = raster.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw Error('Fawn formation target requires Canvas 2D');
    if (sketch) {
      // The ink already spans the square world. Preserve its location relative to the pointer.
      ctx.drawImage(logo, 0, 0, grid, grid);
    } else {
      const box = logo.viewBox.baseVal;
      const scale = POLICY.size * Math.min(canvas.clientWidth / box.width,
        canvas.clientHeight / box.height);
      // On very short windows the chrome can meet. Keep a visible target on canvas.
      const available = Math.max(Math.min(96, canvas.clientHeight),
        canvas.clientHeight - verticalInsets.top - verticalInsets.bottom);
      const fit = Math.min(scale, available / box.height);
      const side = Math.max(canvas.clientWidth, canvas.clientHeight, 1);
      const width = box.width * fit / side * grid;
      const height = box.height * fit / side * grid;
      const maxShift = Math.max(0, (canvas.clientHeight - box.height * fit) * 0.5);
      const shift = Math.max(-maxShift, Math.min(maxShift, (verticalInsets.top - verticalInsets.bottom) * 0.5));
      const centerOffset = shift / side * grid;
      ctx.translate((grid - width) / 2, (grid - height) / 2 + centerOffset);
      ctx.scale(width / box.width, height / box.height); ctx.translate(-box.x, -box.y);
      ctx.fillStyle = '#fff';
      for (const path of logo.querySelectorAll('path')) ctx.fill(new Path2D(path.getAttribute('d')));
    }
    const pixels = ctx.getImageData(0, 0, grid, grid).data;
    const mask = new Float32Array(grid * grid);
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      mask[y * grid + x] = pixels[((grid - 1 - y) * grid + x) * 4 + 3] / 255;
    }
    const inner = distances(mask, grid, true), outer = distances(mask, grid, false);
    const signed = inner.map((v, i) => (v - outer[i]) / grid);
    const data = new Float32Array(grid * grid * 4);
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      const i = y * grid + x;
      const dx = signed[y * grid + Math.min(grid - 1, x + 1)] - signed[y * grid + Math.max(0, x - 1)];
      const dy = signed[Math.min(grid - 1, y + 1) * grid + x] - signed[Math.max(0, y - 1) * grid + x];
      const norm = Math.max(Math.hypot(dx, dy), 1e-6);
      data.set([dx / norm, dy / norm, mask[i], signed[i]], i * 4);
    }
    return data;
  }

  function seed(grid, mark = null) {
    const dye = new Float32Array(grid * grid * 4), velocity = new Float32Array(dye.length);
    let random = POLICY.noiseSeed;
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      const i = (y * grid + x) * 4, u = x / grid, v = y / grid;
      random ^= random << 13; random ^= random >>> 17; random ^= random << 5;
      const grain = (random >>> 0) / 4294967296;
      const cloud = 0.35 + 0.3 * Math.sin(u * 21 + Math.sin(v * 13)) * Math.cos(v * 18 - u * 6);
      for (let c = 0; c < 3; c++) {
        if (mark) {
          const palette = PALETTE.base[c] + PALETTE.span[c]
            * Math.cos(c * PALETTE.phase + (u * 0.65 + v * 0.35) * Math.PI * 2);
          dye[i + c] = palette * mark[i + 2] * (0.82 + 0.18 * Math.sin(mark[i + 3] * 110 + v * 8));
        } else dye[i + c] = cloud * (0.55 + 0.45 * Math.cos(u * 9 + v * 7 + c * 2.1)) + grain * 0.055;
      }
      dye[i + 3] = 1;
      velocity[i] = 0.09 * Math.sin(v * Math.PI * 4) * Math.sin(u * Math.PI);
      velocity[i + 1] = -0.09 * Math.sin(u * Math.PI * 4) * Math.sin(v * Math.PI);
    }
    return { dye, velocity };
  }

  // Each particle target stores square-world XY, inward distance, and one reserved float.
  function points(grid, canvas, logo, raster = field(grid, canvas, logo)) {
    const result = [];
    for (let i = 0; i < grid * grid; i++) if (raster[i * 4 + 2] > 0.5) {
      result.push(((i % grid) + 0.5) / grid * 2 - 1,
        (Math.floor(i / grid) + 0.5) / grid * 2 - 1, Math.max(0, raster[i * 4 + 3]) * 2, 0);
    }
    if (!result.length) throw Error('Fawn formation requires visible logo geometry');
    return new Float32Array(result);
  }


  root.FawnFormation = Object.freeze({ POLICY, PALETTE, TRANSITION, WORKLOAD, configureWorkload, limitCount, viewport, screenPoint, configure, strength, transition, field, points, seed });
})(globalThis);
