// Turn a mirrored camera frame and its person mask into particle sites and a colour field.
// Sites persist between frames: only material whose ground moved has to travel.
const PORTRAIT_POLICY = Object.freeze({
  version: 1,
  sites: 32768,
  coarseGrid: 96,
  threshold: 128,
  minimumCoverage: 0.012,
  surplus: 1.35,
  siteDepth: 0.012,
  cameraColor: 0.3,
  shadow: 0.07,
  contrast: 1.3,
  gain: 0.92,
});
// Boundary z holds a mask value of at most 1 for artwork, or 2 plus a packed colour here.
const packColor = (r, g, b) => 2 + ((r >> 1) << 14) + ((g >> 1) << 7) + (b >> 1);

function createPortrait(grid, frame, random = Math.random) {
  const policy = PORTRAIT_POLICY, count = policy.sites, coarse = policy.coarseGrid, step = grid / coarse;
  const sites = new Float32Array(count * 4), raster = new Float32Array(grid * grid * 4);
  const inside = new Uint8Array(grid * grid), area = new Uint16Array(coarse * coarse);
  const held = new Uint16Array(coarse * coarse), coverage = new Float32Array(coarse * coarse);
  const inner = new Float32Array(coarse * coarse), outer = new Float32Array(coarse * coarse);
  const x = new Float32Array(count).fill(-1), y = new Float32Array(count).fill(-1);
  const loose = new Uint32Array(count);
  const levels = new Uint32Array(256);
  let low = 0, high = 1, started = false;

  // Two-pass chamfer distance to the nearest cell on the other side of the outline.
  function distance(target, wanted) {
    for (let i = 0; i < target.length; i++) target[i] = (coverage[i] > 0.5) === wanted ? coarse * 2 : 0;
    for (const order of [1, -1]) {
      const first = order > 0 ? 0 : coarse - 1;
      for (let row = first; row >= 0 && row < coarse; row += order) {
        for (let column = first; column >= 0 && column < coarse; column += order) {
          const i = row * coarse + column, back = column - order, up = row - order;
          let d = target[i];
          if (back >= 0 && back < coarse) d = Math.min(d, target[i - order] + 1);
          if (up >= 0 && up < coarse) {
            const above = up * coarse + column;
            d = Math.min(d, target[above] + 1);
            if (column > 0) d = Math.min(d, target[above - 1] + Math.SQRT2);
            if (column + 1 < coarse) d = Math.min(d, target[above + 1] + Math.SQRT2);
          }
          target[i] = d;
        }
      }
    }
  }
  function expose(rgba, mask) {
    levels.fill(0);
    let total = 0;
    for (let i = 0; i < mask.length; i += 3) if (mask[i] >= policy.threshold) {
      levels[(rgba[i * 4] * 54 + rgba[i * 4 + 1] * 183 + rgba[i * 4 + 2] * 19) >> 8]++;
      total++;
    }
    if (!total) return;
    const at = share => { let sum = 0, level = 0; while (level < 255 && (sum += levels[level]) < total * share) level++; return level / 255; };
    const bottom = at(0.03), top = Math.max(at(0.97), bottom + 0.15), rate = started ? 0.15 : 1;
    low += (bottom - low) * rate;
    high += (top - high) * rate;
  }
  // The camera gives the light and part of the hue; the artwork's prism gives the rest.
  function color(rgba, at, u, v) {
    const r = rgba[at] / 255, g = rgba[at + 1] / 255, b = rgba[at + 2] / 255;
    const light = r * 0.2126 + g * 0.7152 + b * 0.0722;
    const level = Math.min(1, Math.max(0, (light - low) / (high - low))) ** policy.contrast;
    const tone = policy.shadow + (1 - policy.shadow) * level;
    const phase = (u * 0.65 + v * 0.35) * 5 + level * 1.6;
    const camera = 1 / Math.max(light, 0.04);
    const channel = (value, offset) => {
      const prism = 0.56 + 0.44 * Math.cos(phase + offset);
      const hue = prism + (Math.min(1.5, value * camera) - prism) * policy.cameraColor;
      return Math.round(255 * Math.min(1, Math.max(0, tone * hue * policy.gain)));
    };
    return packColor(channel(r, 0), channel(g, 2.1), channel(b, 4.2));
  }
  // extent is the visible half-width and half-height of the square particle world.
  // arrival eases from 0 to 1 while the portrait first gathers.
  function update(rgba, mask, extent, arrival = 1) {
    const left = (1 - extent[0]) * 0.5 * grid, width = extent[0] * grid;
    const top = (1 - extent[1]) * 0.5 * grid, height = extent[1] * grid;
    expose(rgba, mask);
    inside.fill(0); area.fill(0); held.fill(0); coverage.fill(0);
    let total = 0;
    for (let row = 0; row < grid; row++) {
      const v = (row + 0.5 - top) / height;
      if (v < 0 || v >= 1) continue;
      const out = grid - 1 - row, source = Math.floor(v * frame);
      for (let column = 0; column < grid; column++) {
        const u = (column + 0.5 - left) / width;
        if (u < 0 || u >= 1) continue;
        const pixel = source * frame + Math.floor(u * frame), i = out * grid + column;
        const cell = Math.floor(out / step) * coarse + Math.floor(column / step);
        if (mask[pixel] >= policy.threshold) {
          inside[i] = 1;
          area[cell]++;
          total++;
        }
        raster[i * 4 + 2] = inside[i] ? color(rgba, pixel * 4, u, v) : 0;
      }
    }
    if (total < grid * grid * policy.minimumCoverage * extent[0] * extent[1]) return null;
    for (let i = 0; i < area.length; i++) coverage[i] = area[i] / (step * step);
    distance(inner, true);
    distance(outer, false);
    const signed = (column, row) => {
      const i = Math.min(coarse - 1, Math.max(0, row)) * coarse + Math.min(coarse - 1, Math.max(0, column));
      return (inner[i] - outer[i]) / coarse;
    };
    for (let row = 0; row < grid; row++) {
      const gy = (row + 0.5) / step - 0.5, cy = Math.floor(gy), fy = gy - cy;
      for (let column = 0; column < grid; column++) {
        const gx = (column + 0.5) / step - 0.5, cx = Math.floor(gx), fx = gx - cx, i = (row * grid + column) * 4;
        const a = signed(cx, cy), b = signed(cx + 1, cy), c = signed(cx, cy + 1), d = signed(cx + 1, cy + 1);
        const dx = (b - a) * (1 - fy) + (d - c) * fy, dy = (c - a) * (1 - fx) + (d - b) * fx;
        const norm = Math.max(Math.sqrt(dx * dx + dy * dy), 1e-6);
        raster[i] = dx / norm;
        raster[i + 1] = dy / norm;
        raster[i + 3] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
        if (!inside[i / 4]) raster[i + 2] = 0;
      }
    }
    // Keep every site that is still on the person, unless its neighbourhood is overfull.
    const share = count / total;
    let free = 0;
    for (let i = 0; i < count; i++) {
      const cell = x[i] < 0 ? -1 : Math.floor(y[i] / step) * coarse + Math.floor(x[i] / step);
      if (cell >= 0 && inside[Math.floor(y[i]) * grid + Math.floor(x[i])]
        && held[cell] < area[cell] * share * policy.surplus + 1) held[cell]++;
      else loose[free++] = i;
    }
    let wanted = 0;
    for (let cell = 0; cell < area.length; cell++) wanted += Math.max(0, area[cell] * share - held[cell]);
    // Fill new ground from the released sites, both in row order, so material moves a short way.
    const pool = loose.subarray(0, free).sort((a, b) => y[a] - y[b]);
    const scale = wanted > 0 ? free / wanted : 0;
    let next = 0, carry = 0, last = -1;
    for (let cell = 0; cell < area.length && next < free; cell++) {
      if (!area[cell]) continue;
      last = cell;
      carry += Math.max(0, area[cell] * share - held[cell]) * scale;
      while (carry >= 1 && next < free) { place(pool[next++], cell); carry--; }
    }
    while (next < free) place(pool[next++], last);
    let lowest = Infinity, highest = -Infinity;
    for (let i = 0; i < count; i++) {
      const at = i * 4, px = x[i] / grid * 2 - 1, py = y[i] / grid * 2 - 1;
      sites[at] = px;
      sites[at + 1] = py;
      sites[at + 2] = policy.siteDepth;
      sites[at + 3] = Math.max(0.001, arrival);
      lowest = Math.min(lowest, py);
      highest = Math.max(highest, py);
    }
    // The shader reads the height of the shape from the first and last sites.
    sites[1] = lowest;
    sites[(count - 1) * 4 + 1] = highest;
    started = true;
    return { targets: sites, raster, area: total / (grid * grid) };
  }
  function place(site, cell) {
    const column = (cell % coarse) * step, row = Math.floor(cell / coarse) * step;
    for (let attempt = 0; attempt < 12; attempt++) {
      x[site] = column + random() * step;
      y[site] = row + random() * step;
      if (inside[Math.floor(y[site]) * grid + Math.floor(x[site])]) return;
    }
  }
  return { update };
}
export { PORTRAIT_POLICY, packColor, createPortrait };
