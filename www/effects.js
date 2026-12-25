// Adjustments and effects: pure pixel filters, no DOM. Each entry is
//   { id, group, name, fields?, fn(src, W, H, v, env) -> new Uint32Array }
// v holds the values of `fields` (see form() in app.js), env = { fg, bg }. The caller keeps results inside the selection.
// Anything random is seeded from v.seed, so the live preview and the final result match.
import { rgba, over, rgbToHsv, hsvToRgb, luma } from './core.js';

const clamp = (v, lo = 0, hi = 255) => v < lo ? lo : v > hi ? hi : v;
const R = c => c & 255, G = c => c >> 8 & 255, B = c => c >> 16 & 255, A = c => c >>> 24;
const mk = (r, g, b, a) => { a = Math.round(clamp(a)); return a ? rgba(Math.round(clamp(r)), Math.round(clamp(g)), Math.round(clamp(b)), a) : 0; };
const range = (k, label, min, max, value, step) => ({ k, label, type: 'range', min, max, value, step });
const seed = { k: 'seed', label: 'Variation', type: 'range', min: 1, max: 100, value: 1 };

// Cheap repeatable noise in 0..1 from integer coordinates.
function hash(x, y, s) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1442695041);
  h = Math.imul(h ^ h >>> 13, 1274126177);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
}
function smoothNoise(x, y, s) {
  const xi = Math.floor(x), yi = Math.floor(y), f = t => t * t * (3 - 2 * t), u = f(x - xi), v = f(y - yi);
  const a = hash(xi, yi, s), b = hash(xi + 1, yi, s), c = hash(xi, yi + 1, s), d = hash(xi + 1, yi + 1, s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fractal(x, y, s, octaves, ridged) {
  let sum = 0, amp = 1, tot = 0;
  for (let i = 0; i < octaves; i++, amp /= 2, x *= 2, y *= 2) { const n = smoothNoise(x, y, s + i); sum += amp * (ridged ? Math.abs(n * 2 - 1) : n); tot += amp; }
  return sum / tot;
}

// ---------- building blocks ----------

const each = (src, fn) => { const o = new Uint32Array(src.length); for (let i = 0; i < o.length; i++) if (src[i] >>> 24) o[i] = fn(src[i], i); return o; };
const tone = (src, f) => { const t = Array.from({ length: 256 }, (_, i) => f(i)); return each(src, c => mk(t[R(c)], t[G(c)], t[B(c)], A(c))); };
const mix = (c, d, t) => mk(R(c) + (R(d) - R(c)) * t, G(c) + (G(d) - G(c)) * t, B(c) + (B(d) - B(c)) * t, A(c));
const lerpFull = (c, d, t) => { // blends alpha too, premultiplied
  const p = A(c) * (1 - t), q = A(d) * t, a = p + q;
  return a ? mk((R(c) * p + R(d) * q) / a, (G(c) * p + G(d) * q) / a, (B(c) * p + B(d) * q) / a, a) : 0;
};

// Weighted average (premultiplied) of the samples pts(x, y) hands to add(x, y, weight). Off-canvas samples are skipped.
function gather(src, W, H, pts) {
  const o = new Uint32Array(src.length);
  let r, g, b, a, n;
  const add = (x, y, w) => {
    x = Math.round(x); y = Math.round(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const c = src[y * W + x], q = (c >>> 24) * w;
    n += w; a += q; r += R(c) * q; g += G(c) * q; b += B(c) * q;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    r = g = b = a = n = 0;
    pts(x, y, add);
    if (a && n) o[y * W + x] = mk(r / a, g / a, b / a, a / n);
  }
  return o;
}
function gaussian(src, W, H, rad) {
  if (!rad) return src.slice();
  const k = Array.from({ length: rad * 2 + 1 }, (_, i) => Math.exp(-((i - rad) ** 2) / (2 * (rad / 2) ** 2)));
  const h = gather(src, W, H, (x, y, add) => { for (let i = -rad; i <= rad; i++) add(x + i, y, k[i + rad]); });
  return gather(h, W, H, (x, y, add) => { for (let i = -rad; i <= rad; i++) add(x, y + i, k[i + rad]); });
}
// Every pixel fetched from somewhere else: from(x, y) -> [x, y], nearest neighbour so edges stay crisp.
function warp(src, W, H, from, edge = 'clamp') {
  const o = new Uint32Array(src.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let [sx, sy] = from(x, y);
    sx = Math.round(sx); sy = Math.round(sy);
    if (edge === 'wrap') { sx = ((sx % W) + W) % W; sy = ((sy % H) + H) % H; } else { sx = clamp(sx, 0, W - 1); sy = clamp(sy, 0, H - 1); }
    o[y * W + x] = src[sy * W + sx];
  }
  return o;
}
// The opaque neighbours of each pixel within a round radius, handed to pick() to choose the result.
function window_(src, W, H, rad, pick) {
  const offs = [];
  for (let j = -rad; j <= rad; j++) for (let i = -rad; i <= rad; i++) if (i * i + j * j <= rad * rad + rad * 0.5) offs.push([i, j]);
  return each(src, (c, k) => {
    const x = k % W, y = (k / W) | 0, near = [];
    for (const [i, j] of offs) { const nx = x + i, ny = y + j; if (nx >= 0 && ny >= 0 && nx < W && ny < H) { const n = src[ny * W + nx]; if (n >>> 24) near.push(n); } }
    return pick(near, c);
  });
}
// Per-channel percentile (0.5 = median) by counting, so big radii stay quick.
const bins = new Uint16Array(256);
function pct(list, get, p) {
  bins.fill(0);
  for (const c of list) bins[get(c)]++;
  let left = Math.min(list.length - 1, Math.floor(list.length * p)), v = 0;
  while ((left -= bins[v]) >= 0) v++;
  return v;
}
const median = (src, W, H, rad, p = 0.5) => window_(src, W, H, rad, (n, c) => mk(pct(n, R, p), pct(n, G, p), pct(n, B, p), A(c)));
// Lightness gradient in direction deg; transparent counts as black so silhouettes have edges.
function slope(src, W, H, deg) {
  const dx = Math.cos(deg * Math.PI / 180), dy = Math.sin(deg * Math.PI / 180), L = c => luma(c) * A(c) / 255;
  const at = (x, y) => L(src[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)]);
  return (x, y) => {
    let s = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) if (i || j) s += at(x + i, y + j) * (i * dx + j * dy);
    return s / 3;
  };
}
const polar = (W, H, fn) => {
  const cx = (W - 1) / 2, cy = (H - 1) / 2, max = Math.min(W, H) / 2;
  return (x, y) => { const dx = x - cx, dy = y - cy, [a, r] = fn(Math.atan2(dy, dx), Math.hypot(dx, dy) / max); return [cx + Math.cos(a) * r * max, cy + Math.sin(a) * r * max]; };
};

// A smooth monotone curve through points [[x, y]...] (0..255), as a 256-entry table.
export function curveTable(points) {
  const p = [...points].sort((a, b) => a[0] - b[0]), n = p.length;
  if (n < 2) return Array.from({ length: 256 }, () => p[0]?.[1] ?? 0);
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0] || 1));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : 2 * d[i - 1] * d[i] / (d[i - 1] + d[i]));
  return Array.from({ length: 256 }, (_, x) => {
    if (x <= p[0][0]) return p[0][1];
    if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0;
    while (x > p[i + 1][0]) i++;
    const h = p[i + 1][0] - p[i][0] || 1, t = (x - p[i][0]) / h, u = 1 - t;
    return Math.round(clamp(p[i][1] * (1 + 2 * t) * u * u + m[i] * h * t * u * u + p[i + 1][1] * t * t * (3 - 2 * t) + m[i + 1] * h * t * t * (t - 1)));
  });
}

function escape(W, H, v, env, start) {
  const o = new Uint32Array(W * H), s = 3 / Math.min(W, H) / v.zoom;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let [zx, zy, cx, cy] = start((x - W / 2) * s, (y - H / 2) * s), i = 0;
    for (; i < 64 && zx * zx + zy * zy < 16; i++) [zx, zy] = [zx * zx - zy * zy + cx, 2 * zx * zy + cy];
    o[y * W + x] = i === 64 ? env.fg : lerpFull(env.bg, env.fg, Math.sqrt(i / 64));
  }
  return o;
}

// ---------- the list ----------

const angle = value => range('ang', 'Angle', 0, 359, value);

export const EFFECTS = [
  { id: 'autoLevel', group: 'Adjust', name: 'Auto-level', fn: src => {
    const lo = [255, 255, 255], hi = [0, 0, 0];
    for (const c of src) if (A(c)) [R(c), G(c), B(c)].forEach((v, k) => { lo[k] = Math.min(lo[k], v); hi[k] = Math.max(hi[k], v); });
    const f = (v, k) => hi[k] > lo[k] ? (v - lo[k]) * 255 / (hi[k] - lo[k]) : v;
    return each(src, c => mk(f(R(c), 0), f(G(c), 1), f(B(c), 2), A(c)));
  } },
  { id: 'blackWhite', group: 'Adjust', name: 'Black and white', fn: src => each(src, c => { const l = luma(c); return mk(l, l, l, A(c)); }) },
  { id: 'brightness', group: 'Adjust', name: 'Brightness / contrast', fields: [range('b', 'Brightness', -100, 100, 0), range('c', 'Contrast', -100, 100, 0)],
    fn: (src, W, H, v) => { const k = Math.tan((v.c + 100) * Math.PI / 400.0001); return tone(src, i => (i - 127.5) * k + 127.5 + v.b * 1.28); } },
  { id: 'curves', group: 'Adjust', name: 'Curves', fields: [{ k: 'ch', label: 'Channel', type: 'select', value: 'rgb', options: [['rgb', 'RGB'], ['r', 'Red'], ['g', 'Green'], ['b', 'Blue'], ['a', 'Alpha']] },
    { k: 'pts', label: 'Curve', type: 'curve', value: [[0, 0], [255, 255]] }],
  fn: (src, W, H, v) => { const t = curveTable(v.pts), on = k => v.ch === 'rgb' ? k !== 'a' : v.ch === k; return each(src, c => mk(on('r') ? t[R(c)] : R(c), on('g') ? t[G(c)] : G(c), on('b') ? t[B(c)] : B(c), on('a') ? t[A(c)] : A(c))); } },
  { id: 'exposure', group: 'Adjust', name: 'Exposure', fields: [range('e', 'Stops', -3, 3, 0, 0.1)], fn: (src, W, H, v) => tone(src, i => 255 * Math.pow(Math.pow(i / 255, 2.2) * 2 ** v.e, 1 / 2.2)) },
  { id: 'hueSat', group: 'Adjust', name: 'Hue / saturation / value', fields: [range('h', 'Hue', -180, 180, 0), range('s', 'Saturation', -100, 100, 0), range('v', 'Value', -100, 100, 0)],
    fn: (src, W, H, v) => {
      const push = (x, d) => d < 0 ? x * (1 + d / 100) : x + (1 - x) * d / 100;
      return each(src, c => { const q = rgbToHsv(R(c), G(c), B(c)); return rgba(...hsvToRgb(q.h + v.h, q.s ? push(q.s, v.s) : 0, push(q.v, v.v)), A(c)); }); // greys have no hue to boost
    } },
  { id: 'invert', group: 'Adjust', name: 'Invert colors', fn: src => tone(src, i => 255 - i) },
  { id: 'invertAlpha', group: 'Adjust', name: 'Invert alpha', fn: src => src.map(c => mk(R(c), G(c), B(c), 255 - A(c))) },
  { id: 'levels', group: 'Adjust', name: 'Levels', fields: [range('i0', 'Input black', 0, 254, 0), range('i1', 'Input white', 1, 255, 255), range('g', 'Gamma', 0.2, 4, 1, 0.05), range('o0', 'Output black', 0, 255, 0), range('o1', 'Output white', 0, 255, 255)],
    fn: (src, W, H, v) => tone(src, i => v.o0 + (v.o1 - v.o0) * Math.pow(clamp((i - v.i0) / Math.max(1, v.i1 - v.i0), 0, 1), 1 / v.g)) },
  { id: 'posterize', group: 'Adjust', name: 'Posterize', fields: [range('n', 'Levels', 2, 32, 5)], fn: (src, W, H, v) => tone(src, i => Math.round(i * (v.n - 1) / 255) * 255 / (v.n - 1)) },
  { id: 'sepia', group: 'Adjust', name: 'Sepia', fields: [range('t', 'Strength', 0, 100, 100)],
    fn: (src, W, H, v) => each(src, c => { const l = luma(c); return mix(c, rgba(Math.round(clamp(l * 1.2)), Math.round(l), Math.round(l * 0.75)), v.t / 100); }) },
  { id: 'temperature', group: 'Adjust', name: 'Temperature / tint', fields: [range('t', 'Warmth', -100, 100, 0), range('m', 'Tint', -100, 100, 0)],
    fn: (src, W, H, v) => each(src, c => mk(R(c) + v.t * 0.5 + v.m * 0.2, G(c) - v.m * 0.4, B(c) - v.t * 0.5 + v.m * 0.2, A(c))) },
  { id: 'threshold', group: 'Adjust', name: 'Threshold', fields: [range('t', 'Cutoff', 1, 255, 128)], fn: (src, W, H, v) => each(src, c => { const l = Math.round(luma(c)) >= v.t ? 255 : 0; return mk(l, l, l, A(c)); }) },

  { id: 'ink', group: 'Artistic', name: 'Ink sketch', fields: [range('o', 'Ink outline', 0, 100, 60), range('c', 'Coloring', 0, 100, 50)], fn: (src, W, H, v) => {
    const sx = slope(src, W, H, 0), sy = slope(src, W, H, 90);
    return each(src, (c, i) => {
      const x = i % W, y = (i / W) | 0, e = Math.hypot(sx(x, y), sy(x, y));
      return e > 160 - v.o * 1.5 ? mk(0, 0, 0, A(c)) : mix(rgba(255, 255, 255, A(c)), c, v.c / 100);
    });
  } },
  { id: 'oil', group: 'Artistic', name: 'Oil painting', fields: [range('r', 'Brush size', 1, 6, 2), range('n', 'Coarseness', 3, 32, 8)], fn: (src, W, H, v) => window_(src, W, H, v.r, (near, c) => {
    const bins = new Map();
    for (const n of near) { const k = Math.floor(luma(n) * v.n / 256), b = bins.get(k) ?? [0, 0, 0, 0]; b[0]++; b[1] += R(n); b[2] += G(n); b[3] += B(n); bins.set(k, b); }
    const [n, r, g, b] = [...bins.values()].reduce((p, q) => q[0] > p[0] ? q : p);
    return mk(r / n, g / n, b / n, A(c));
  }) },
  { id: 'pencilSketch', group: 'Artistic', name: 'Pencil sketch', fields: [range('r', 'Pencil tip', 1, 10, 2), range('t', 'Range', -20, 20, 0)], fn: (src, W, H, v) => {
    const inv = gaussian(each(src, c => { const l = 255 - luma(c); return mk(l, l, l, A(c)); }), W, H, v.r);
    return each(src, (c, i) => { const l = luma(c), d = R(inv[i]), q = d >= 255 ? 255 : clamp(l * 255 / (255 - d)) + v.t * 3; return mk(q, q, q, A(c)); }); // dodge
  } },

  { id: 'blur', group: 'Blurs', name: 'Gaussian blur', fields: [range('r', 'Radius', 1, 30, 2)], fn: (src, W, H, v) => gaussian(src, W, H, v.r) },
  { id: 'motion', group: 'Blurs', name: 'Motion blur', fields: [angle(0), range('d', 'Distance', 1, 64, 6)], fn: (src, W, H, v) => {
    const a = v.ang * Math.PI / 180, dx = Math.cos(a), dy = Math.sin(a);
    return gather(src, W, H, (x, y, add) => { for (let i = 0; i <= v.d; i++) { const t = i - v.d / 2; add(x + dx * t, y + dy * t, 1); } });
  } },
  { id: 'radial', group: 'Blurs', name: 'Radial blur', fields: [range('a', 'Angle', 1, 90, 12)], fn: (src, W, H, v) => {
    const cx = (W - 1) / 2, cy = (H - 1) / 2;
    return gather(src, W, H, (x, y, add) => { const dx = x - cx, dy = y - cy; for (let i = -8; i <= 8; i++) { const t = i / 16 * v.a * Math.PI / 180, c = Math.cos(t), s = Math.sin(t); add(cx + dx * c - dy * s, cy + dx * s + dy * c, 1); } });
  } },
  { id: 'zoomBlur', group: 'Blurs', name: 'Zoom blur', fields: [range('d', 'Amount', 1, 100, 25)], fn: (src, W, H, v) => {
    const cx = (W - 1) / 2, cy = (H - 1) / 2;
    return gather(src, W, H, (x, y, add) => { for (let i = 0; i <= 16; i++) { const k = 1 - i / 16 * v.d / 100; add(cx + (x - cx) * k, cy + (y - cy) * k, 1); } });
  } },
  { id: 'median', group: 'Blurs', name: 'Median', fields: [range('r', 'Radius', 1, 6, 1), range('p', 'Percentile', 0, 100, 50)], fn: (src, W, H, v) => median(src, W, H, v.r, v.p / 100) },
  { id: 'surface', group: 'Blurs', name: 'Surface blur', fields: [range('r', 'Radius', 1, 8, 3), range('t', 'Threshold', 1, 100, 25)], fn: (src, W, H, v) => window_(src, W, H, v.r, (near, c) => {
    let r = 0, g = 0, b = 0, n = 0;
    for (const q of near) { const w = 1 - Math.max(Math.abs(R(q) - R(c)), Math.abs(G(q) - G(c)), Math.abs(B(q) - B(c))) / (2.5 * v.t); if (w > 0) { n += w; r += R(q) * w; g += G(q) * w; b += B(q) * w; } }
    return mk(r / n, g / n, b / n, A(c));
  }) },
  { id: 'unfocus', group: 'Blurs', name: 'Unfocus', fields: [range('r', 'Radius', 1, 12, 3)], fn: (src, W, H, v) =>
    gather(src, W, H, (x, y, add) => { for (let j = -v.r; j <= v.r; j++) for (let i = -v.r; i <= v.r; i++) if (i * i + j * j <= v.r * v.r) add(x + i, y + j, 1); }) },
  { id: 'fragment', group: 'Blurs', name: 'Fragment', fields: [range('n', 'Fragments', 2, 8, 4), range('d', 'Distance', 1, 32, 3), angle(0)], fn: (src, W, H, v) =>
    gather(src, W, H, (x, y, add) => { for (let i = 0; i < v.n; i++) { const a = v.ang * Math.PI / 180 + i * 2 * Math.PI / v.n; add(x + Math.cos(a) * v.d, y + Math.sin(a) * v.d, 1); } }) },

  { id: 'bulge', group: 'Distort', name: 'Bulge / pinch', fields: [range('n', 'Bulge', -100, 100, 45)], fn: (src, W, H, v) =>
    warp(src, W, H, polar(W, H, (a, r) => [a, r < 1 ? r * (v.n >= 0 ? 1 - v.n / 100 * (1 - r) ** 2 : 1 - v.n / 100 * (1 - r)) : r])) },
  { id: 'crystalize', group: 'Distort', name: 'Crystalize', fields: [range('s', 'Cell size', 2, 40, 5), seed], fn: (src, W, H, v) => warp(src, W, H, (x, y) => {
    const gx = Math.floor(x / v.s), gy = Math.floor(y / v.s);
    let best = [x, y], bd = Infinity;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const px = (gx + i + hash(gx + i, gy + j, v.seed)) * v.s, py = (gy + j + hash(gx + i, gy + j, v.seed + 999)) * v.s, d = (px - x) ** 2 + (py - y) ** 2;
      if (d < bd) { bd = d; best = [px, py]; }
    }
    return best;
  }) },
  { id: 'dents', group: 'Distort', name: 'Dents', fields: [range('s', 'Scale', 2, 64, 12), range('d', 'Refraction', 1, 32, 5), seed], fn: (src, W, H, v) =>
    warp(src, W, H, (x, y) => { const a = fractal(x / v.s, y / v.s, v.seed, 2) * Math.PI * 4; return [x + Math.cos(a) * v.d, y + Math.sin(a) * v.d]; }) },
  { id: 'frosted', group: 'Distort', name: 'Frosted glass', fields: [range('r', 'Scatter', 1, 20, 2), seed], fn: (src, W, H, v) =>
    warp(src, W, H, (x, y) => { const a = hash(x, y, v.seed) * Math.PI * 2, r = hash(x, y, v.seed + 7) * v.r; return [x + Math.cos(a) * r, y + Math.sin(a) * r]; }) },
  { id: 'pixelate', group: 'Distort', name: 'Pixelate', fields: [range('s', 'Cell size', 2, 64, 4)], fn: (src, W, H, v) => {
    const o = new Uint32Array(src.length);
    for (let y = 0; y < H; y += v.s) for (let x = 0; x < W; x += v.s) {
      let r = 0, g = 0, b = 0, a = 0, n = 0;
      const cell = fn => { for (let j = y; j < Math.min(H, y + v.s); j++) for (let i = x; i < Math.min(W, x + v.s); i++) fn(j * W + i); };
      cell(k => { const c = src[k], q = A(c); n++; a += q; r += R(c) * q; g += G(c) * q; b += B(c) * q; });
      const c = a ? mk(r / a, g / a, b / a, a / n) : 0;
      cell(k => { o[k] = c; });
    }
    return o;
  } },
  { id: 'polar', group: 'Distort', name: 'Polar inversion', fields: [range('n', 'Amount', 0, 100, 100)], fn: (src, W, H, v) =>
    warp(src, W, H, polar(W, H, (a, r) => [a, r + (1 / Math.max(r, 0.05) - r) * v.n / 100]), 'wrap') },
  { id: 'tileReflect', group: 'Distort', name: 'Tile reflection', fields: [range('s', 'Tile size', 2, 128, 16), range('c', 'Curvature', -20, 20, 8), angle(30)], fn: (src, W, H, v) => {
    const a = v.ang * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), f = Math.PI / v.s, bend = t => t + v.c * v.s / 80 * Math.tan(clamp(((t * f + Math.PI / 2) % Math.PI + Math.PI) % Math.PI - Math.PI / 2, -1.4, 1.4));
    return warp(src, W, H, (x, y) => { const dx = x - W / 2, dy = y - H / 2, u = bend(dx * c + dy * s), w = bend(dy * c - dx * s); return [W / 2 + u * c - w * s, H / 2 + u * s + w * c]; }, 'wrap');
  } },
  { id: 'twist', group: 'Distort', name: 'Twist', fields: [range('n', 'Amount', -360, 360, 90)], fn: (src, W, H, v) => warp(src, W, H, polar(W, H, (a, r) => [r < 1 ? a - (1 - r) ** 2 * v.n * Math.PI / 180 : a, r])) },

  { id: 'addNoise', group: 'Noise', name: 'Add noise', fields: [range('i', 'Intensity', 1, 100, 25), range('s', 'Color saturation', 0, 100, 0), range('c', 'Coverage', 1, 100, 100), seed], fn: (src, W, H, v) => each(src, (c, k) => {
    const x = k % W, y = (k / W) | 0, n = q => (hash(x, y, v.seed + q) - 0.5) * 2.55 * v.i, g = n(1), t = v.s / 100;
    return hash(x, y, v.seed + 9) * 100 < v.c ? mk(R(c) + g + (n(2) - g) * t, G(c) + g + (n(3) - g) * t, B(c) + g + (n(4) - g) * t, A(c)) : c;
  }) },
  { id: 'reduceNoise', group: 'Noise', name: 'Reduce noise', fields: [range('r', 'Radius', 1, 6, 1), range('s', 'Strength', 0, 100, 60)], fn: (src, W, H, v) => { const m = median(src, W, H, v.r); return each(src, (c, i) => mix(c, m[i], v.s / 100)); } },

  { id: 'shadow', group: 'Object', name: 'Drop shadow', fields: [range('x', 'Offset X', -32, 32, 1), range('y', 'Offset Y', -32, 32, 1), range('r', 'Blur', 0, 20, 0), range('o', 'Opacity', 0, 100, 100), { k: 'c', label: 'Color', type: 'color', value: '#000000' }], fn: (src, W, H, v) => {
    const c = parseInt(v.c.slice(1), 16), s = new Uint32Array(src.length);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const sx = x - v.x, sy = y - v.y; if (sx >= 0 && sy >= 0 && sx < W && sy < H) s[y * W + x] = mk(c >> 16 & 255, c >> 8 & 255, c & 255, A(src[sy * W + sx]) * v.o / 100); }
    return gaussian(s, W, H, v.r).map((q, i) => over(q, src[i]));
  } },

  { id: 'glow', group: 'Photo', name: 'Glow', fields: [range('r', 'Radius', 1, 20, 4), range('b', 'Brightness', -100, 100, 10), range('s', 'Strength', 0, 100, 60)], fn: (src, W, H, v) => {
    const g = gaussian(src, W, H, v.r), sc = (a, b) => 255 - (255 - a) * (255 - clamp(b + v.b)) / 255;
    return each(src, (c, i) => mix(c, mk(sc(R(c), R(g[i])), sc(G(c), G(g[i])), sc(B(c), B(g[i])), 255), v.s / 100));
  } },
  { id: 'redEye', group: 'Photo', name: 'Red eye removal', fields: [range('t', 'Tolerance', 0, 100, 70)], fn: (src, W, H, v) => each(src, c => { const m = Math.max(G(c), B(c)); return R(c) > 60 && R(c) > m * (2.6 - v.t / 70) ? mk((G(c) + B(c)) / 2, G(c), B(c), A(c)) : c; }) },
  { id: 'sharpen', group: 'Photo', name: 'Sharpen', fields: [range('n', 'Amount', 1, 100, 30)], fn: (src, W, H, v) => { const g = gaussian(src, W, H, 2), k = v.n / 25; return each(src, (c, i) => mk(R(c) + (R(c) - R(g[i])) * k, G(c) + (G(c) - G(g[i])) * k, B(c) + (B(c) - B(g[i])) * k, A(c))); } },
  { id: 'soften', group: 'Photo', name: 'Soften portrait', fields: [range('s', 'Softness', 1, 10, 3), range('l', 'Lighting', -20, 20, 0), range('w', 'Warmth', 0, 20, 8)], fn: (src, W, H, v) => {
    const g = gaussian(src, W, H, v.s);
    return each(src, (c, i) => mk((R(c) + R(g[i])) / 2 + v.l * 2 + v.w * 1.5, (G(c) + G(g[i])) / 2 + v.l * 2 + v.w * 0.5, (B(c) + B(g[i])) / 2 + v.l * 2 - v.w, A(c)));
  } },
  { id: 'vignette', group: 'Photo', name: 'Vignette', fields: [range('r', 'Radius', 10, 200, 90), range('d', 'Density', 0, 100, 60)], fn: (src, W, H, v) => {
    const cx = (W - 1) / 2, cy = (H - 1) / 2, m = Math.hypot(cx, cy) || 1;
    return each(src, (c, i) => { const d = Math.hypot(i % W - cx, ((i / W) | 0) - cy) / m / (v.r / 100), k = 1 - clamp(d * d - 0.25, 0, 1) * v.d / 100; return mk(R(c) * k, G(c) * k, B(c) * k, A(c)); });
  } },

  { id: 'clouds', group: 'Render', name: 'Clouds', fields: [range('s', 'Scale', 2, 128, 16), range('o', 'Roughness', 1, 7, 4), seed], fn: (src, W, H, v, env) =>
    src.map((_, i) => lerpFull(env.bg, env.fg, clamp((fractal((i % W) / v.s, ((i / W) | 0) / v.s, v.seed, v.o) - 0.2) / 0.6, 0, 1))) },
  { id: 'turbulence', group: 'Render', name: 'Turbulence', fields: [range('s', 'Scale', 2, 128, 16), range('o', 'Roughness', 1, 7, 4), seed], fn: (src, W, H, v, env) =>
    src.map((_, i) => lerpFull(env.bg, env.fg, clamp(fractal((i % W) / v.s, ((i / W) | 0) / v.s, v.seed, v.o, true) * 1.6, 0, 1))) },
  { id: 'julia', group: 'Render', name: 'Julia fractal', fields: [range('zoom', 'Zoom', 0.5, 20, 1, 0.1), range('a', 'Shape', 0, 359, 130)], fn: (src, W, H, v, env) => { const t = v.a * Math.PI / 180; return escape(W, H, v, env, (x, y) => [x, y, 0.7885 * Math.cos(t), 0.7885 * Math.sin(t)]); } },
  { id: 'mandelbrot', group: 'Render', name: 'Mandelbrot fractal', fields: [range('zoom', 'Zoom', 0.5, 50, 1, 0.1), range('x', 'Center X', -2, 1, -0.6, 0.01), range('y', 'Center Y', -1.3, 1.3, 0, 0.01)], fn: (src, W, H, v, env) => escape(W, H, v, env, (x, y) => [0, 0, x + v.x, y + v.y]) },

  { id: 'edges', group: 'Stylize', name: 'Edge detect', fields: [angle(45)], fn: (src, W, H, v) => { const s = slope(src, W, H, v.ang); return each(src, (c, i) => { const e = Math.abs(s(i % W, (i / W) | 0)); return mk(e, e, e, A(c)); }); } },
  { id: 'emboss', group: 'Stylize', name: 'Emboss', fields: [angle(45)], fn: (src, W, H, v) => { const s = slope(src, W, H, v.ang); return each(src, (c, i) => { const e = 128 + s(i % W, (i / W) | 0); return mk(e, e, e, A(c)); }); } },
  { id: 'relief', group: 'Stylize', name: 'Relief', fields: [angle(45), range('n', 'Depth', 1, 100, 50)], fn: (src, W, H, v) => { const s = slope(src, W, H, v.ang); return each(src, (c, i) => { const e = s(i % W, (i / W) | 0) * v.n / 100; return mk(R(c) + e, G(c) + e, B(c) + e, A(c)); }); } },
];
