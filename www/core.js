// Pure document model, no DOM. Pixels are Uint32 0xAABBGGRR, i.e. RGBA bytes on
// little-endian hosts, so a cel's buffer can be handed straight to ImageData.

export const MAX = 1024;

// ---------- palettes ----------

const pal = s => s.trim().split(/\s+/).map(h => '#' + h);
export const PALETTES = {
  'PICO-8': pal('000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa'),
  'Sweetie 16': pal('1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57'),
  'DawnBringer 16': pal('140c1c 442434 30346d 4e4a4e 854c30 346524 d04648 757161 597dce d27d2c 8595a1 6daa2c d2aa99 6dc2ca dad45e deeed6'),
  'DawnBringer 32': pal(`000000 222034 45283c 663931 8f563b df7126 d9a066 eec39a fbf236 99e550 6abe30 37946e 4b692f 524b24 323c39 3f3f74
    306082 5b6ee1 639bff 5fcde4 cbdbfc ffffff 9badb7 847e87 696a6a 595652 76428a ac3232 d95763 d77bba 8f974a 8a6f30`),
  'Endesga 32': pal(`be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e
    124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569`),
  'Bubblegum 16': pal('16171a 7f0622 d62411 ff8426 ffd100 fafdff ff80a4 ff2674 94216a 430067 234975 68aed4 bfff3c 10d275 007899 002859'),
  'SLSO8': pal('0d2b45 203c56 544e68 8d697a d08159 ffaa5e ffd4a3 ffecd6'),
  'Pollen 8': pal('73464c ab5675 ee6a7c ffa7a5 ffe07e ffe7d6 72dcbb 34acba'),
  'Ammo-8': pal('040c06 112318 1e3a29 305d42 4d8061 89a257 bedc7f eeffcc'),
  'Oil 6': pal('fbf5ef f2d3ab c69fa5 8b6d9c 494d7e 272744'),
  'Twilight 5': pal('fbbbad ee8695 4a7a96 333f58 292831'),
  'Hollow': pal('0f0f1b 565a75 c6b7be fafbf6'),
  'Game Boy': pal('0f380f 306230 8bac0f 9bbc0f'),
  'Kirokaze GB': pal('332c50 46878f 94e344 e2f3e4'),
  'Ice Cream GB': pal('7c3f58 eb6b6f f9a875 fff6d3'),
  'Commodore 64': pal('000000 ffffff 880000 aaffee cc44cc 00cc55 0000aa eeee77 dd8855 664400 ff7777 333333 777777 aaff66 0088ff bbbbbb'),
  'CGA': pal('000000 0000aa 00aa00 00aaaa aa0000 aa00aa aa5500 aaaaaa 555555 5555ff 55ff55 55ffff ff5555 ff55ff ffff55 ffffff'),
  '1-bit': pal('000000 ffffff'),
  'Grayscale 8': Array.from({ length: 8 }, (_, i) => '#' + Math.round(i * 255 / 7).toString(16).padStart(2, '0').repeat(3)),
};
export const PALETTE = PALETTES['PICO-8'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const rgba = (r, g, b, a = 255) => ((a << 24) | (b << 16) | (g << 8) | r) >>> 0;
export const withAlpha = (c, a) => a ? ((c & 0xffffff) | (a << 24)) >>> 0 : 0;
export const hexToU32 = h => { const n = parseInt(h.slice(1, 7), 16); return rgba(n >> 16 & 255, n >> 8 & 255, n & 255); };
export const u32ToHex = c => '#' + [c & 255, c >> 8 & 255, c >> 16 & 255].map(v => v.toString(16).padStart(2, '0')).join('');
const rgbOf = c => [c & 255, c >> 8 & 255, c >> 16 & 255];
export const luma = c => 0.299 * (c & 255) + 0.587 * (c >> 8 & 255) + 0.114 * (c >> 16 & 255);

// h in degrees 0..360, s and v 0..1.
export function rgbToHsv(r, g, b) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max / 255 };
}
export function hsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const f = n => { const k = (n + h / 60) % 6; return Math.round(255 * (v - v * s * Math.max(0, Math.min(k, 4 - k, 1)))); };
  return [f(5), f(3), f(1)];
}

// Palette files: GIMP .gpl, JASC .pal, or anything with hex codes in it (.hex, .txt, Lospec downloads).
export function parsePalette(text) {
  let out;
  if (/^\s*(GIMP Palette|JASC-PAL)/.test(text)) {
    const lines = text.split(/\r?\n/).slice(/^\s*JASC/.test(text) ? 3 : 1);
    out = lines.map(l => /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})/.exec(l)).filter(Boolean)
      .map(m => u32ToHex(rgba(...m.slice(1, 4).map(v => clamp(+v, 0, 255)))));
  } else {
    out = [...text.matchAll(/(?:^|[^0-9a-f])#?([0-9a-f]{6})(?![0-9a-f])/gim)].map(m => '#' + m[1].toLowerCase());
  }
  out = [...new Set(out)];
  if (!out.length) throw Error('no colors found in that file');
  return out.slice(0, 256);
}
export const toGpl = (name, p) => `GIMP Palette\nName: ${name}\nColumns: 8\n#\n`
  + p.map(h => rgbOf(hexToU32(h)).map(v => String(v).padStart(3)).join(' ') + '\t' + h.slice(1)).join('\n') + '\n';
export const toHexFile = p => p.map(h => h.slice(1)).join('\n') + '\n';

// Squared distance weighted for the eye, cheap enough to run per pixel.
const dist2 = (r, g, b, q) => 2 * (r - q[0]) ** 2 + 4 * (g - q[1]) ** 2 + 3 * (b - q[2]) ** 2;
export function nearest(rgbs, r, g, b) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < rgbs.length; i++) { const d = dist2(r, g, b, rgbs[i]); if (d < bd) { bd = d; best = i; } }
  return best;
}

// colors: [[r, g, b, count]], cut down to at most k by splitting the widest box at its weighted median.
export function medianCut(colors, k) {
  const boxes = [colors];
  while (boxes.length < k) {
    let bi = -1, best = 0, ch = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let c = 0; c < 3; c++) {
        let lo = 255, hi = 0;
        for (const p of b) { if (p[c] < lo) lo = p[c]; if (p[c] > hi) hi = p[c]; }
        if (hi - lo > best) { best = hi - lo; bi = i; ch = c; }
      }
    });
    if (bi < 0) break;
    const b = boxes[bi].sort((p, q) => p[ch] - q[ch]), total = b.reduce((s, p) => s + p[3], 0);
    let acc = 0, i = 0;
    while (i < b.length - 2 && (acc += b[i][3]) < total / 2) i++;
    boxes.splice(bi, 1, b.slice(0, i + 1), b.slice(i + 1));
  }
  return boxes.map(b => {
    const n = b.reduce((s, p) => s + p[3], 0), avg = c => Math.round(b.reduce((s, p) => s + p[c] * p[3], 0) / n);
    return rgba(avg(0), avg(1), avg(2));
  });
}

// The opaque colors used in some pixel buffers, most used first, reduced to max by median cut.
export function extractPalette(bufs, max = 64) {
  const count = new Map();
  for (const px of bufs) for (const c of px) if (c >>> 24) { const k = c & 0xffffff; count.set(k, (count.get(k) || 0) + 1); }
  let cs = [...count].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k & 255, k >> 8 & 255, k >> 16 & 255, n]);
  if (cs.length > max) return medianCut(cs, max).map(u32ToHex);
  return cs.map(([r, g, b]) => u32ToHex(rgba(r, g, b)));
}

// n colors from a to b, both ends included.
export function ramp(a, b, n) {
  const A = rgbOf(a), B = rgbOf(b);
  return Array.from({ length: n }, (_, i) => rgba(...A.map((v, k) => Math.round(v + (B[k] - v) * i / Math.max(1, n - 1)))));
}

// n shades of c, dark to light, hue-shifted the way pixel artists do it: shadows lean cool, highlights lean warm.
export function shadeRamp(c, n) {
  const { h, s, v } = rgbToHsv(...rgbOf(c));
  const toward = (from, to, amt) => { const d = ((to - from + 540) % 360) - 180; return from + Math.sign(d) * Math.min(Math.abs(d), amt); };
  return Array.from({ length: n }, (_, i) => {
    const t = n < 2 ? 0 : (i / (n - 1)) * 2 - 1; // -1 darkest .. 1 lightest
    const hh = t < 0 ? toward(h, 240, -t * 25) : toward(h, 60, t * 25);
    const ss = clamp(t < 0 ? s + 0.15 * -t : s - 0.35 * t * s, 0, 1);
    const vv = clamp(t < 0 ? v + t * v * 0.7 : v + t * (1 - v) * 0.9, 0, 1);
    return rgba(...hsvToRgb(hh, ss, vv));
  });
}

export function sortPalette(p, by) {
  const key = h => {
    const c = hexToU32(h);
    if (by === 'light') return luma(c);
    const { h: hue, s, v } = rgbToHsv(...rgbOf(c));
    return s < 0.12 ? v * 100 - 1000 : Math.floor(hue / 15) * 1000 + v * 100; // greys first, then hue bands dark to light
  };
  return [...p].sort((a, b) => key(a) - key(b));
}

// ---------- blending ----------

// Straight-alpha "src over dst".
export function over(dst, src) {
  const sa = (src >>> 24) / 255;
  if (sa === 1) return src >>> 0;
  if (sa === 0) return dst >>> 0;
  const da = (dst >>> 24) / 255, oa = sa + da * (1 - sa);
  const ch = s => Math.round((((src >> s) & 255) * sa + ((dst >> s) & 255) * da * (1 - sa)) / oa);
  return rgba(ch(0), ch(8), ch(16), Math.round(oa * 255));
}

export const BLENDS = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'add', 'subtract', 'difference',
  'color burn', 'color dodge', 'reflect', 'glow', 'negation', 'xor'];
const blendFn = {
  multiply: (d, s) => d * s / 255, screen: (d, s) => 255 - (255 - d) * (255 - s) / 255,
  overlay: (d, s) => d < 128 ? 2 * d * s / 255 : 255 - 2 * (255 - d) * (255 - s) / 255,
  darken: Math.min, lighten: Math.max, add: (d, s) => Math.min(255, d + s), subtract: (d, s) => Math.max(0, d - s),
  difference: (d, s) => Math.abs(d - s),
  'color burn': (d, s) => s ? Math.max(0, 255 - (255 - d) * 255 / s) : 0,
  'color dodge': (d, s) => s === 255 ? 255 : Math.min(255, d * 255 / (255 - s)),
  reflect: (d, s) => s === 255 ? 255 : Math.min(255, d * d / (255 - s)),
  glow: (d, s) => d === 255 ? 255 : Math.min(255, s * s / (255 - d)),
  negation: (d, s) => 255 - Math.abs(255 - d - s),
  xor: (d, s) => d ^ s,
};
// A layer pixel onto what's below it. Over a partly transparent backdrop the blend fades back to plain src.
export function blend(dst, src, mode = 'normal', opacity = 255) {
  const sa = Math.round((src >>> 24) * opacity / 255);
  if (!sa) return dst >>> 0;
  const da = (dst >>> 24) / 255, f = blendFn[mode];
  if (f && da) {
    const ch = s => { const a = (src >> s) & 255; return Math.round(a + (f((dst >> s) & 255, a) - a) * da); };
    src = rgba(ch(0), ch(8), ch(16));
  }
  return over(dst, withAlpha(src, sa));
}

// ---------- document ----------

export const newLayer = name => ({ name, visible: true, locked: false, opacity: 255, blend: 'normal' });
// Layer 0 is the bottom. frames[f][l] is one cel.
export const newDoc = (w, h, palette = PALETTE) => ({
  w, h, fps: 8, palette: [...palette], layers: [newLayer('Layer 1')], frames: [[new Uint32Array(w * h)]],
});
export const cloneDoc = d => ({ ...d, palette: [...d.palette], layers: d.layers.map(l => ({ ...l })), frames: d.frames.map(f => f.map(c => c.slice())) });

export function addLayer(d, at) {
  d.layers.splice(at, 0, newLayer('Layer ' + (d.layers.length + 1)));
  d.frames.forEach(f => f.splice(at, 0, new Uint32Array(d.w * d.h)));
}
export function duplicateLayer(d, l) {
  d.layers.splice(l + 1, 0, { ...d.layers[l], name: d.layers[l].name + ' copy' });
  d.frames.forEach(f => f.splice(l + 1, 0, f[l].slice()));
}
export function removeLayer(d, at) {
  if (d.layers.length < 2) return false;
  d.layers.splice(at, 1);
  d.frames.forEach(f => f.splice(at, 1));
}
export function moveLayer(d, from, to) {
  if (to < 0 || to >= d.layers.length) return false;
  const mv = a => a.splice(to, 0, a.splice(from, 1)[0]);
  mv(d.layers);
  d.frames.forEach(mv);
}
// Bake layer l (with its opacity and blend mode) into the one below it.
export function mergeDown(d, l) {
  if (l < 1) return false;
  const L = d.layers[l];
  for (const f of d.frames) {
    const lo = f[l - 1], up = f[l];
    if (L.visible) for (let i = 0; i < lo.length; i++) if (up[i]) lo[i] = blend(lo[i], up[i], L.blend, L.opacity ?? 255);
  }
  removeLayer(d, l);
}
// Everything visible baked into a single layer.
export function flattenDoc(d) {
  if (d.layers.length < 2) return false;
  d.frames = d.frames.map((_, f) => [composite(d, f)]);
  d.layers = [newLayer('Flattened')];
}
// src = index of frame to duplicate, or null for an empty frame.
export function addFrame(d, at, src = null) {
  d.frames.splice(at, 0, src == null ? d.layers.map(() => new Uint32Array(d.w * d.h)) : d.frames[src].map(c => c.slice()));
}
export function moveFrame(d, from, to) {
  if (to < 0 || to >= d.frames.length) return false;
  d.frames.splice(to, 0, d.frames.splice(from, 1)[0]);
}
export function removeFrame(d, at) {
  if (d.frames.length < 2) return false;
  d.frames.splice(at, 1);
}
export function reverseFrames(d, from = 0, to = d.frames.length - 1) {
  const part = d.frames.slice(from, to + 1).reverse();
  d.frames.splice(from, part.length, ...part);
}

// Rebuild every cel at nw x nh; from(x, y) says which old pixel lands at x, y (out of range = transparent).
export function remapDoc(d, nw, nh, from) {
  const { w, h } = d;
  d.frames = d.frames.map(f => f.map(c => {
    const o = new Uint32Array(nw * nh);
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      const [sx, sy] = from(x, y);
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) o[y * nw + x] = c[sy * w + sx];
    }
    return o;
  }));
  d.w = nw; d.h = nh;
}
export const flipDoc = (d, axis) => { const { w, h } = d; remapDoc(d, w, h, (x, y) => axis === 'h' ? [w - 1 - x, y] : [x, h - 1 - y]); };
export const rotateDoc = (d, cw) => { const { w, h } = d; remapDoc(d, h, w, cw ? (x, y) => [y, h - 1 - x] : (x, y) => [w - 1 - y, x]); };
// Old pixel (0, 0) lands at (ox, oy).
export const resizeCanvas = (d, nw, nh, ox, oy) => remapDoc(d, nw, nh, (x, y) => [x - ox, y - oy]);
export const cropDoc = (d, r) => resizeCanvas(d, r.w, r.h, -r.x, -r.y);
export const scaleDoc = (d, nw, nh) => { const { w, h } = d; remapDoc(d, nw, nh, (x, y) => [Math.floor(x * w / nw), Math.floor(y * h / nh)]); };

// Resample to nw x nh with blending: bilinear going up, area average going down. Works in premultiplied alpha.
export function resamplePx(px, w, h, nw, nh) {
  const axis = (n, m) => Array.from({ length: m }, (_, i) => { // [source index, weight] list per output position
    const k = n / m, out = [];
    if (k > 1) { for (let j = Math.floor(i * k); j < Math.min(n, (i + 1) * k); j++) out.push([j, Math.min(j + 1, (i + 1) * k) - Math.max(j, i * k)]); return out; }
    const c = (i + 0.5) * k - 0.5, j = Math.floor(c), t = c - j;
    return [[clamp(j, 0, n - 1), 1 - t], [clamp(j + 1, 0, n - 1), t]];
  });
  const X = axis(w, nw), Y = axis(h, nh), out = new Uint32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (const [sy, wy] of Y[y]) for (const [sx, wx] of X[x]) {
      const c = px[sy * w + sx], q = wx * wy, ca = (c >>> 24) * q;
      n += q; a += ca; r += (c & 255) * ca; g += (c >> 8 & 255) * ca; b += (c >> 16 & 255) * ca;
    }
    if (Math.round(a / n)) out[y * nw + x] = rgba(Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(a / n));
  }
  return out;
}
export function resampleDoc(d, nw, nh) {
  const { w, h } = d;
  d.frames = d.frames.map(f => f.map(c => resamplePx(c, w, h, nw, nh)));
  d.w = nw; d.h = nh;
}

// Bounding box of every non-transparent pixel in the sprite, or null if it's empty.
export function contentBounds(d) {
  const m = new Uint8Array(d.w * d.h);
  for (const f of d.frames) for (const c of f) for (let i = 0; i < c.length; i++) if (c[i]) m[i] = 1;
  return maskSel(m, d.w, d.h);
}

// ---------- shapes ----------

export function line(x0, y0, x1, y1, plot) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  for (let e = dx + dy; ;) {
    plot(x0, y0);
    if (x0 === x1 && y0 === y1) return;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}

// Outline points become filled rows: fine for the convex shapes here.
function spans(outline, plot) {
  const rows = new Map();
  outline((x, y) => { const r = rows.get(y); if (!r) rows.set(y, [x, x]); else { if (x < r[0]) r[0] = x; if (x > r[1]) r[1] = x; } });
  for (const [y, [a, b]] of rows) for (let x = a; x <= b; x++) plot(x, y);
}

export function rect(x0, y0, x1, y1, plot, filled = false) {
  if (filled) return spans(p => rect(x0, y0, x1, y1, p), plot);
  line(x0, y0, x1, y0, plot); line(x1, y0, x1, y1, plot);
  line(x1, y1, x0, y1, plot); line(x0, y1, x0, y0, plot);
}

// Ellipse inside the box x0,y0 - x1,y1 (Zingl's integer algorithm, so small ones look hand-drawn).
export function ellipse(x0, y0, x1, y1, plot, filled = false) {
  if (filled) return spans(p => ellipse(x0, y0, x1, y1, p), plot);
  let a = Math.abs(x1 - x0), b = Math.abs(y1 - y0), b1 = b & 1;
  let dx = 4 * (1 - a) * b * b, dy = 4 * (b1 + 1) * a * a, err = dx + dy + b1 * a * a, e2;
  if (x0 > x1) { x0 = x1; x1 += a; }
  if (y0 > y1) y0 = y1;
  y0 += (b + 1) >> 1; y1 = y0 - b1;
  a *= 8 * a; b1 = 8 * b * b;
  do {
    plot(x1, y0); plot(x0, y0); plot(x0, y1); plot(x1, y1);
    e2 = 2 * err;
    if (e2 <= dy) { y0++; y1--; err += dy += a; }
    if (e2 >= dx || 2 * err > dy) { x0++; x1--; err += dx += b1; }
  } while (x0 <= x1);
  while (y0 - y1 <= b) {
    plot(x0 - 1, y0); plot(x1 + 1, y0++);
    plot(x0 - 1, y1); plot(x1 + 1, y1--);
  }
}

// Even-odd filled or outlined polygon through pts (integer pixel coords). The outline is always drawn.
export function polygon(pts, plot, filled = false) {
  const n = pts.length;
  for (let i = 0; i < n; i++) line(pts[i].x, pts[i].y, pts[(i + 1) % n].x, pts[(i + 1) % n].y, plot);
  if (!filled) return;
  const ys = pts.map(p => p.y);
  for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
    const xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.y > y) !== (b.y > y)) xs.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) for (let x = Math.ceil(xs[k]); x <= Math.floor(xs[k + 1]); x++) plot(x, y);
  }
}

const ngon = (n, turn = -90) => Array.from({ length: n }, (_, i) => { const a = (turn + i * 360 / n) * Math.PI / 180; return [Math.cos(a), Math.sin(a)]; });
const star = (n, inner) => Array.from({ length: n * 2 }, (_, i) => { const a = (-90 + i * 180 / n) * Math.PI / 180, r = i % 2 ? inner : 1; return [Math.cos(a) * r, Math.sin(a) * r]; });
// Stretch any point list to exactly fill the unit square.
const unit = pts => {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
  return pts.map(([x, y]) => [(x - x0) / w, (y - y0) / h]);
};
export const SHAPES = {
  'Rounded rectangle': unit([[1, 0], [0, 1], [2, 2], [3, 3]].flatMap((_, q) => Array.from({ length: 6 }, (_, i) => {
    const a = (q * 90 + i * 18) * Math.PI / 180, cx = q === 0 || q === 3 ? 0.75 : 0.25, cy = q < 2 ? 0.75 : 0.25;
    return [cx + Math.cos(a) * 0.25, cy + Math.sin(a) * 0.25];
  }))),
  'Triangle': [[0.5, 0], [1, 1], [0, 1]],
  'Right triangle': [[0, 0], [1, 1], [0, 1]],
  'Diamond': [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  'Trapezoid': [[0.25, 0], [0.75, 0], [1, 1], [0, 1]],
  'Parallelogram': [[0.25, 0], [1, 0], [0.75, 1], [0, 1]],
  'Pentagon': unit(ngon(5)),
  'Hexagon': unit(ngon(6, 0)),
  'Octagon': unit(ngon(8, 22.5)),
  'Star, 4 points': unit(star(4, 0.4)),
  'Star, 5 points': unit(star(5, 0.42)),
  'Star, 6 points': unit(star(6, 0.58)),
  'Arrow': [[0, 0.3], [0.55, 0.3], [0.55, 0], [1, 0.5], [0.55, 1], [0.55, 0.7], [0, 0.7]],
  'Double arrow': [[0, 0.5], [0.3, 0], [0.3, 0.3], [0.7, 0.3], [0.7, 0], [1, 0.5], [0.7, 1], [0.7, 0.7], [0.3, 0.7], [0.3, 1]],
  'Heart': unit(Array.from({ length: 40 }, (_, i) => { const t = i * Math.PI / 20; return [16 * Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]; })),
  'Speech bubble': [[0.1, 0], [0.9, 0], [1, 0.1], [1, 0.6], [0.9, 0.7], [0.45, 0.7], [0.2, 1], [0.25, 0.7], [0.1, 0.7], [0, 0.6], [0, 0.1]],
  'Lightning': unit([[0.6, 0], [0.1, 0.55], [0.45, 0.55], [0.3, 1], [0.9, 0.4], [0.55, 0.4]]),
  'Cross': [[0.33, 0], [0.67, 0], [0.67, 0.33], [1, 0.33], [1, 0.67], [0.67, 0.67], [0.67, 1], [0.33, 1], [0.33, 0.67], [0, 0.67], [0, 0.33], [0.33, 0.33]],
  'Check mark': unit([[0, 0.55], [0.18, 0.38], [0.38, 0.6], [0.82, 0.05], [1, 0.22], [0.4, 0.95]]),
};
// A named shape stretched over the box x0,y0 - x1,y1. Dragging backwards flips it.
export const shape = (name, x0, y0, x1, y1, plot, filled) =>
  polygon(SHAPES[name].map(([u, v]) => ({ x: Math.round(x0 + (x1 - x0) * u), y: Math.round(y0 + (y1 - y0) * v) })), plot, filled);

// Quadratic curve from a to b that passes through `via` at its middle.
export function curve(a, b, via, plot) {
  const cx = 2 * via.x - (a.x + b.x) / 2, cy = 2 * via.y - (a.y + b.y) / 2;
  const n = Math.max(2, Math.ceil(Math.hypot(via.x - a.x, via.y - a.y) + Math.hypot(b.x - via.x, b.y - via.y)));
  let last = a;
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t, p = { x: Math.round(u * u * a.x + 2 * u * t * cx + t * t * b.x), y: Math.round(u * u * a.y + 2 * u * t * cy + t * t * b.y) };
    line(last.x, last.y, p.x, p.y, plot);
    last = p;
  }
}

// ---------- selections ----------
// A selection is a rect {x, y, w, h} in doc pixels, optionally with m: a Uint8Array(w * h) mask over that rect
// (magic wand, lasso, add/subtract). null means "nothing selected", which tools treat as "everything".

export const inRect = (r, x, y) => !r || (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h && (!r.m || r.m[(y - r.y) * r.w + x - r.x] > 0));
export function clipRect(r, w, h) {
  const x0 = Math.max(r.x, 0), y0 = Math.max(r.y, 0), x1 = Math.min(r.x + r.w, w), y1 = Math.min(r.y + r.h, h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}
export const rectFrom = (x0, y0, x1, y1, w, h) =>
  clipRect({ x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0) + 1, h: Math.abs(y1 - y0) + 1 }, w, h);

// Doc-sized 0/1 mask of a selection (null = all ones).
export function selMask(s, W, H) {
  const m = new Uint8Array(W * H);
  if (!s) return m.fill(1);
  for (let y = Math.max(0, s.y); y < Math.min(H, s.y + s.h); y++)
    for (let x = Math.max(0, s.x); x < Math.min(W, s.x + s.w); x++) if (inRect(s, x, y)) m[y * W + x] = 1;
  return m;
}
// Doc-sized mask back to a selection cropped to its bounds; plain rect when the mask fills them. null if empty.
export function maskSel(m, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) {
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1, sm = new Uint8Array(w * h);
  let full = true;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!(sm[y * w + x] = m[(y + y0) * W + x + x0] ? 1 : 0)) full = false;
  return full ? { x: x0, y: y0, w, h } : { x: x0, y: y0, w, h, m: sm };
}
// mode: replace | add | subtract | intersect. b may be null (an empty selection).
export function combineSel(a, b, mode, W, H) {
  if (mode === 'replace' || (!a && mode === 'add')) return b;
  if (!a || !b) return mode === 'subtract' ? a : null;
  const ma = selMask(a, W, H), mb = selMask(b, W, H);
  for (let i = 0; i < ma.length; i++) ma[i] = mode === 'add' ? ma[i] | mb[i] : mode === 'subtract' ? ma[i] & (mb[i] ^ 1) : ma[i] & mb[i];
  return maskSel(ma, W, H);
}
export function invertSel(s, W, H) {
  if (!s) return null;
  const m = selMask(s, W, H);
  for (let i = 0; i < m.length; i++) m[i] ^= 1;
  return maskSel(m, W, H);
}
export function moveSel(s, dx, dy, W, H) {
  const t = { ...s, x: s.x + dx, y: s.y + dy };
  return t.x >= 0 && t.y >= 0 && t.x + t.w <= W && t.y + t.h <= H ? t : maskSel(selMask(t, W, H), W, H);
}

// Pixels "like" the one at x,y: every channel within tol (0..255). contiguous = flood (4-way), else the whole cel.
export function wand(px, W, H, x, y, tol = 0, contiguous = true, clip = null) {
  const m = new Uint8Array(W * H);
  if (x < 0 || y < 0 || x >= W || y >= H || !inRect(clip, x, y)) return m;
  const t = px[y * W + x], ta = t >>> 24;
  const like = c => {
    if (c === t) return true;
    const a = c >>> 24;
    if (!a || !ta) return !a && !ta;
    return Math.abs(a - ta) <= tol && Math.abs((c & 255) - (t & 255)) <= tol
      && Math.abs((c >> 8 & 255) - (t >> 8 & 255)) <= tol && Math.abs((c >> 16 & 255) - (t >> 16 & 255)) <= tol;
  };
  if (!contiguous) {
    for (let i = 0; i < px.length; i++) if (like(px[i]) && inRect(clip, i % W, (i / W) | 0)) m[i] = 1;
    return m;
  }
  const stack = [y * W + x];
  while (stack.length) {
    const i = stack.pop();
    if (m[i] || !like(px[i]) || !inRect(clip, i % W, (i / W) | 0)) continue;
    m[i] = 1;
    const px_ = i % W;
    if (px_ > 0) stack.push(i - 1);
    if (px_ < W - 1) stack.push(i + 1);
    if (i >= W) stack.push(i - W);
    if (i < W * (H - 1)) stack.push(i + W);
  }
  return m;
}

// Lasso: the polygon through pts (pixel coords) plus its outline, as a doc-sized mask.
export function polygonMask(pts, W, H) {
  const m = new Uint8Array(W * H), n = pts.length;
  for (let y = 0; y < H; y++) {
    const cy = y + 0.5, xs = [];
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const ay = pts[i].y + 0.5, by = pts[j].y + 0.5;
      if ((ay > cy) !== (by > cy)) xs.push(pts[i].x + 0.5 + (cy - ay) * (pts[j].x - pts[i].x) / (by - ay));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2)
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(W - 1, Math.floor(xs[k + 1] - 0.5)); x++) m[y * W + x] = 1;
  }
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    line(a.x, a.y, b.x, b.y, (x, y) => { if (x >= 0 && y >= 0 && x < W && y < H) m[y * W + x] = 1; });
  }
  return m;
}

// Lift the selected pixels out of src and drop them dx,dy away, over whatever is there. Off-canvas pixels are lost.
export function shift(src, w, h, r, dx, dy, out = new Uint32Array(src.length)) {
  out.set(src);
  const y0 = Math.max(0, r.y), y1 = Math.min(h, r.y + r.h), x0 = Math.max(0, r.x), x1 = Math.min(w, r.x + r.w);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (inRect(r, x, y)) out[y * w + x] = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const c = src[y * w + x], tx = x + dx, ty = y + dy;
    if (c && inRect(r, x, y) && tx >= 0 && ty >= 0 && tx < w && ty < h) out[ty * w + tx] = over(out[ty * w + tx], c);
  }
  return out;
}

// Affine matrices [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f.
export const IDENT = [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]]; // n first, then m
export const matAbout = (cx, cy, deg, sx = 1, sy = sx) => {
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return mul([1, 0, 0, 1, cx, cy], mul([c * sx, s * sx, -s * sy, c * sy, 0, 0], [1, 0, 0, 1, -cx, -cy]));
};
// Lift the selected pixels of src, run them through matrix m (nearest neighbour) and drop them back over what's left.
// Returns the transformed selection, or null if it ended up empty.
export function xform(src, W, H, s, m, out) {
  s ??= { x: 0, y: 0, w: W, h: H };
  const det = m[0] * m[3] - m[1] * m[2], mask = new Uint8Array(W * H);
  out.set(src);
  mapPixels(out, W, H, s, () => 0);
  if (Math.abs(det) < 1e-9) return null;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const px = x + 0.5 - m[4], py = y + 0.5 - m[5];
    const sx = Math.floor((m[3] * px - m[2] * py) / det + 1e-7), sy = Math.floor((m[0] * py - m[1] * px) / det + 1e-7);
    if (sx < 0 || sy < 0 || sx >= W || sy >= H || !inRect(s, sx, sy)) continue;
    const k = y * W + x;
    mask[k] = 1;
    out[k] = over(out[k], src[sy * W + sx]);
  }
  return maskSel(mask, W, H);
}

// Move the selected pixels of cel through map(u, v) -> [u', v'] (coords inside the selection box), into a
// nw x nh box with the same centre. For flips and quarter turns. Returns the selection afterwards.
export function transformSel(cel, W, H, s, map, nw, nh) {
  s ??= { x: 0, y: 0, w: W, h: H };
  const nx = s.x + Math.floor((s.w - nw) / 2), ny = s.y + Math.floor((s.h - nh) / 2);
  const src = cel.slice(), m = new Uint8Array(W * H), ok = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  for (let v = 0; v < s.h; v++) for (let u = 0; u < s.w; u++) if (ok(s.x + u, s.y + v) && inRect(s, s.x + u, s.y + v)) cel[(s.y + v) * W + s.x + u] = 0;
  for (let v = 0; v < s.h; v++) for (let u = 0; u < s.w; u++) {
    const x = s.x + u, y = s.y + v;
    if (!ok(x, y) || !inRect(s, x, y)) continue;
    const [u2, v2] = map(u, v), tx = nx + u2, ty = ny + v2;
    if (!ok(tx, ty)) continue;
    cel[ty * W + tx] = over(cel[ty * W + tx], src[y * W + x]);
    m[ty * W + tx] = 1;
  }
  return maskSel(m, W, H);
}
export const flipSel = (cel, W, H, s, axis) => { const r = s ?? { w: W, h: H }; return transformSel(cel, W, H, s, axis === 'h' ? (u, v) => [r.w - 1 - u, v] : (u, v) => [u, r.h - 1 - v], r.w, r.h); };
export const rotateSel = (cel, W, H, s, cw) => { const r = s ?? { w: W, h: H }; return transformSel(cel, W, H, s, cw ? (u, v) => [r.h - 1 - v, u] : (u, v) => [v, r.w - 1 - u], r.h, r.w); };

// The selected pixels as their own little image (unselected ones transparent).
export function copySel(cel, W, H, s) {
  s ??= { x: 0, y: 0, w: W, h: H };
  const px = new Uint32Array(s.w * s.h);
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) if (inRect(s, s.x + x, s.y + y)) px[y * s.w + x] = cel[(s.y + y) * W + s.x + x];
  return { ...s, px };
}

// Flood fill, kept inside clip (a selection) when given. tol and contiguous as for wand.
export function fill(cel, w, h, x, y, c, clip = null, tol = 0, contiguous = true) {
  const m = wand(cel, w, h, x, y, tol, contiguous, clip);
  for (let i = 0; i < m.length; i++) if (m[i]) cel[i] = c;
}

// ---------- dithering & gradients ----------

export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
// level 0..16: how many of each 4x4 block are "on".
export const dithered = (x, y, level) => BAYER[(y & 3) * 4 + (x & 3)] < level;

// How far along the gradient x,y is (0..1) for a drag from (x0, y0) to (x1, y1).
export const GRADIENTS = {
  linear: (x, y, dx, dy, l2) => (x * dx + y * dy) / l2,
  reflected: (x, y, dx, dy, l2) => Math.abs(x * dx + y * dy) / l2,
  diamond: (x, y, dx, dy, l2) => (Math.abs(x * dx + y * dy) + Math.abs(x * dy - y * dx)) / l2,
  radial: (x, y, dx, dy, l2) => Math.sqrt((x * x + y * y) / l2),
  conical: (x, y, dx, dy) => { const a = Math.abs(Math.atan2(y, x) - Math.atan2(dy, dx)) / Math.PI; return a > 1 ? 2 - a : a; },
  spiral: (x, y, dx, dy, l2) => { const t = (Math.atan2(y, x) - Math.atan2(dy, dx)) / (2 * Math.PI) + Math.sqrt((x * x + y * y) / l2); return t - Math.floor(t); },
};
// Fill the selection (or all) of cel with a c0 -> c1 gradient, over the pixels in before.
// dither: ordered 2-color dither (pixel-art style) instead of a smooth blend.
export function gradient(cel, before, W, H, x0, y0, x1, y1, c0, c1, { type = 'linear', dither = true, clip = null } = {}) {
  const dx = x1 - x0, dy = y1 - y0, l2 = dx * dx + dy * dy || 1, at = GRADIENTS[type] ?? GRADIENTS.linear;
  const A = rgbOf(c0), B = rgbOf(c1), a0 = c0 >>> 24, a1 = c1 >>> 24;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!inRect(clip, x, y)) continue;
    const t = clamp(at(x - x0, y - y0, dx, dy, l2), 0, 1);
    const c = dither ? (t * 16 > BAYER[(y & 3) * 4 + (x & 3)] + 0.5 ? c1 : c0)
      : rgba(...A.map((v, k) => Math.round(v + (B[k] - v) * t)), Math.round(a0 + (a1 - a0) * t));
    cel[y * W + x] = over(before[y * W + x], c);
  }
}

// ---------- effects (all keep to the selection) ----------

export function mapPixels(cel, W, H, s, fn) {
  for (let i = 0; i < cel.length; i++) if (inRect(s, i % W, (i / W) | 0)) cel[i] = fn(cel[i], i) >>> 0;
}
export const invertColors = (cel, W, H, s) => mapPixels(cel, W, H, s, c => c ? (c & 0xff000000) | (~c & 0xffffff) : 0);
// dh in degrees, ds and dv -100..100.
export function adjustHsv(cel, W, H, s, dh, ds, dv) {
  mapPixels(cel, W, H, s, c => {
    if (!c) return 0;
    const { h, s: S, v } = rgbToHsv(...rgbOf(c));
    const ns = clamp(ds < 0 ? S * (1 + ds / 100) : S + (1 - S) * ds / 100, 0, 1);
    const nv = clamp(dv < 0 ? v * (1 + dv / 100) : v + (1 - v) * dv / 100, 0, 1);
    return rgba(...hsvToRgb(h + dh, ns, nv), c >>> 24);
  });
}
export function near(c, d, tol) {
  return c === d || (!!(c >>> 24) && !!(d >>> 24) && Math.abs((c >>> 24) - (d >>> 24)) <= tol
    && [0, 8, 16].every(k => Math.abs((c >> k & 255) - (d >> k & 255)) <= tol));
}
export const replaceColor = (cel, W, H, s, from, to, tol = 0) => mapPixels(cel, W, H, s, c => near(c, from, tol) ? to : c);
// A 1px outline of color around everything opaque, drawn on transparent pixels. diag: 8-way instead of 4-way.
export function outline(cel, W, H, s, color, diag = false) {
  const src = cel.slice(), N = diag ? [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]] : [[-1, 0], [1, 0], [0, -1], [0, 1]];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (src[y * W + x] >>> 24 || !inRect(s, x, y)) continue;
    if (N.some(([dx, dy]) => { const nx = x + dx, ny = y + dy; return nx >= 0 && ny >= 0 && nx < W && ny < H && src[ny * W + nx] >>> 24; })) cel[y * W + x] = color;
  }
}
// Snap every pixel to its nearest palette color, optionally with ordered dithering to fake in-between shades.
export function quantize(cel, W, H, s, palette, dither = false) {
  const rgbs = palette.map(h => rgbOf(hexToU32(h)));
  if (!rgbs.length) return;
  mapPixels(cel, W, H, s, (c, i) => {
    if (!(c >>> 24)) return c;
    let [r, g, b] = rgbOf(c);
    if (dither) { const t = (BAYER[(((i / W) | 0) & 3) * 4 + (i % W & 3)] / 16 - 0.5) * 48; r += t; g += t; b += t; }
    return rgba(...rgbs[nearest(rgbs, r, g, b)], c >>> 24);
  });
}

// ---------- strokes ----------

// One brush stroke on one cel. Every dab blends against the pre-stroke pixels and
// a pixel only takes the strongest dab it has seen, so overlapping dabs inside a
// stroke never compound (matters for pressure -> opacity).
export class Stroke {
  constructor(cel, w, h, clip = null) {
    Object.assign(this, { cel, w, h, clip, before: cel.slice(), mask: new Uint8Array(w * h) });
  }
  // color's alpha is the dab strength; erase uses it to cut alpha instead.
  // o.round: circular brush. o.wrap: wrap around the edges (tile mode).
  // o.ink(x, y, before) -> color to paint there, or null to leave it (dither, shading).
  dab(x, y, size, color, erase, o = {}) {
    const off = Math.floor(size / 2), r2 = (size / 2) ** 2 - size * 0.1, { w, h } = this;
    for (let dj = 0; dj < size; dj++) for (let di = 0; di < size; di++) {
      if (o.round && size > 2 && (di + 0.5 - size / 2) ** 2 + (dj + 0.5 - size / 2) ** 2 > r2) continue;
      let i = x - off + di, j = y - off + dj;
      if (o.wrap) { i = ((i % w) + w) % w; j = ((j % h) + h) % h; }
      if (i < 0 || j < 0 || i >= w || j >= h || !inRect(this.clip, i, j)) continue;
      const k = j * w + i, b = this.before[k];
      let c = color;
      if (o.ink) { c = o.ink(i, j, b); if (c == null) continue; }
      const a = c >>> 24;
      if (a <= this.mask[k]) continue;
      this.mask[k] = a;
      this.cel[k] = erase ? withAlpha(b, Math.round((b >>> 24) * (255 - a) / 255)) : over(b, c);
    }
  }
  // Take a single pixel back to how it was before the stroke (pixel-perfect corner removal).
  undab(x, y) {
    const k = y * this.w + x;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    this.cel[k] = this.before[k];
    this.mask[k] = 0;
  }
  reset() { this.cel.set(this.before); this.mask.fill(0); }
}

// ---------- output ----------

export function composite(d, f, out = new Uint32Array(d.w * d.h)) {
  out.fill(0);
  d.layers.forEach((l, li) => {
    if (!l.visible) return;
    const c = d.frames[f][li], op = l.opacity ?? 255, mode = l.blend || 'normal';
    if (!op) return;
    if (op === 255 && mode === 'normal') { for (let i = 0; i < out.length; i++) if (c[i]) out[i] = out[i] ? over(out[i], c[i]) : c[i]; }
    else for (let i = 0; i < out.length; i++) if (c[i]) out[i] = blend(out[i], c[i], mode, op);
  });
  return out;
}

// All frames in a grid, cols across (default: one row).
export function sheet(d, cols = d.frames.length) {
  const n = d.frames.length;
  cols = clamp(cols, 1, n);
  const rows = Math.ceil(n / cols), W = d.w * cols, px = new Uint32Array(W * d.h * rows), tmp = new Uint32Array(d.w * d.h);
  for (let f = 0; f < n; f++) {
    composite(d, f, tmp);
    const ox = (f % cols) * d.w, oy = Math.floor(f / cols) * d.h;
    for (let y = 0; y < d.h; y++) px.set(tmp.subarray(y * d.w, (y + 1) * d.w), (oy + y) * W + ox);
  }
  return { w: W, h: d.h * rows, px };
}

export function scalePx(px, w, h, s) {
  if (s === 1) return px;
  const out = new Uint32Array(w * s * h * s);
  for (let y = 0; y < h * s; y++) for (let x = 0; x < w * s; x++) out[y * w * s + x] = px[Math.floor(y / s) * w + Math.floor(x / s)];
  return out;
}

// Slice a W x H sheet into fw x fh frames, row by row. Empty trailing cells (a part-filled last row) are dropped.
export function fromSheet(px, W, H, fw, fh, palette) {
  const cols = Math.floor(W / fw), rows = Math.floor(H / fh);
  if (!cols || !rows) throw Error('frame size is bigger than the image');
  if (cols * rows > 1000) throw Error(`that makes ${cols * rows} frames; 1000 max`);
  const d = newDoc(fw, fh, palette);
  d.frames = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cel = new Uint32Array(fw * fh);
    for (let y = 0; y < fh; y++) { const o = (r * fh + y) * W + c * fw; cel.set(px.subarray(o, o + fw), y * fw); }
    d.frames.push([cel]);
  }
  while (d.frames.length > 1 && !d.frames.at(-1)[0].some(v => v)) d.frames.pop();
  return d;
}

// LZW for GIF: variable-width codes, clear code when the table fills.
function lzw(idx, minSize) {
  const out = [], clear = 1 << minSize, eoi = clear + 1;
  let size = minSize + 1, next = eoi + 1, cur = 0, nbits = 0, dict = new Map();
  const emit = code => { cur |= code << nbits; nbits += size; while (nbits >= 8) { out.push(cur & 255); cur >>>= 8; nbits -= 8; } };
  emit(clear);
  let prefix = idx[0];
  for (let i = 1; i < idx.length; i++) {
    const k = idx[i], key = prefix << 8 | k, hit = dict.get(key);
    if (hit !== undefined) { prefix = hit; continue; }
    emit(prefix);
    if (next === 4096) { emit(clear); dict = new Map(); size = minSize + 1; next = eoi + 1; }
    else { if (next >= 1 << size) size++; dict.set(key, next++); }
    prefix = k;
  }
  emit(prefix); emit(eoi);
  if (nbits) out.push(cur & 255);
  return out;
}

// Animated GIF of w x h frames (Uint32Array pixels). delays in ms (one number for all). Alpha < 128 is transparent;
// more than 255 colors get median-cut. loop 0 = forever.
export function encodeGif(frames, w, h, delays, loop = 0) {
  const count = new Map();
  for (const px of frames) for (const c of px) if (c >>> 24 >= 128) { const k = c & 0xffffff; count.set(k, (count.get(k) || 0) + 1); }
  let colors = [...count.keys()], index = new Map();
  if (colors.length > 255) {
    const cut = medianCut([...count].map(([k, n]) => [k & 255, k >> 8 & 255, k >> 16 & 255, n]), 255), rgbs = cut.map(rgbOf);
    colors = cut.map(c => c & 0xffffff);
    for (const k of count.keys()) index.set(k, 1 + nearest(rgbs, k & 255, k >> 8 & 255, k >> 16 & 255));
  } else colors.forEach((k, i) => index.set(k, i + 1));
  let bits = 1;
  while (1 << bits < colors.length + 1) bits++;
  const b = [], word = v => b.push(v & 255, v >> 8 & 255), str = s => { for (const ch of s) b.push(ch.charCodeAt(0)); };
  str('GIF89a'); word(w); word(h); b.push(0xf0 | (bits - 1), 0, 0);
  for (let i = 0; i < 1 << bits; i++) { const k = i ? colors[i - 1] ?? 0 : 0; b.push(k & 255, k >> 8 & 255, k >> 16 & 255); }
  b.push(0x21, 0xff, 11); str('NETSCAPE2.0'); b.push(3, 1); word(loop); b.push(0);
  frames.forEach((px, f) => {
    const delay = Array.isArray(delays) ? delays[f] : delays;
    b.push(0x21, 0xf9, 4, (2 << 2) | 1); word(Math.max(2, Math.round(delay / 10))); b.push(0, 0); // dispose to bg, transparent index 0
    b.push(0x2c); word(0); word(0); word(w); word(h); b.push(0);
    const min = Math.max(2, bits), idx = new Uint8Array(w * h);
    for (let i = 0; i < idx.length; i++) idx[i] = px[i] >>> 24 >= 128 ? index.get(px[i] & 0xffffff) : 0;
    const data = lzw(idx, min);
    b.push(min);
    for (let i = 0; i < data.length; i += 255) { const n = Math.min(255, data.length - i); b.push(n); for (let j = 0; j < n; j++) b.push(data[i + j]); }
    b.push(0);
  });
  b.push(0x3b);
  return Uint8Array.from(b);
}

// ---------- history ----------

// Entries are either a cel edit {f, l, before, after} or a whole-doc snapshot {before, after}.
// ponytail: structural edits snapshot the whole doc; store diffs if big animations eat memory.
export class History {
  undos = []; redos = [];
  push(e) { this.undos.push(e); if (this.undos.length > 100) this.undos.shift(); this.redos.length = 0; }
  undo(d) { return this.#step(d, this.undos, this.redos, 'before'); }
  redo(d) { return this.#step(d, this.redos, this.undos, 'after'); }
  #step(d, from, to, k) {
    const e = from.pop();
    if (!e) return false;
    if ('f' in e) d.frames[e.f][e.l].set(e[k]); else Object.assign(d, cloneDoc(e[k]));
    to.push(e);
    return e;
  }
}

// ---------- files ----------

const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
export const toJSON = d => JSON.stringify({ ...d, frames: d.frames.map(f => f.map(c => b64(new Uint8Array(c.buffer, c.byteOffset, c.byteLength)))) });

// Fills in layer fields that older projects don't have.
export const normLayer = (l, i) => ({
  name: String(l?.name ?? 'Layer ' + (i + 1)).slice(0, 64), visible: l?.visible !== false, locked: l?.locked === true,
  opacity: clamp(Math.round(+(l?.opacity ?? 255)) || 0, 0, 255), blend: BLENDS.includes(l?.blend) ? l.blend : 'normal',
});

// Project files come from users: validate everything before it touches the editor.
export function fromJSON(s) {
  const d = JSON.parse(s), int = v => Number.isInteger(v) && v > 0 && v <= MAX;
  if (!int(d?.w) || !int(d.h) || !Array.isArray(d.layers) || !d.layers.length || !Array.isArray(d.frames) || !d.frames.length)
    throw Error('not a respite project');
  const layers = d.layers.map(normLayer);
  const frames = d.frames.map(f => {
    if (!Array.isArray(f) || f.length !== layers.length) throw Error('frame/layer count mismatch');
    return f.map(b => {
      const u = Uint8Array.from(atob(String(b)), ch => ch.charCodeAt(0));
      if (u.length !== d.w * d.h * 4) throw Error('cel size mismatch');
      return new Uint32Array(u.buffer);
    });
  });
  const palette = Array.isArray(d.palette) ? d.palette.filter(c => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 256) : [...PALETTE];
  return { w: d.w, h: d.h, fps: clamp(Math.round(+d.fps) || 8, 1, 60), palette, layers, frames };
}
