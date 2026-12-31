import * as C from './core.js';
import { EFFECTS, curveTable } from './effects.js';

const $ = s => document.querySelector(s);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const mod = (v, n) => ((v % n) + n) % n;
const esc = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = name => `<svg class="i"><use href="icons.svg#${name}"/></svg>`;
const view = $('#view'), ctx = view.getContext('2d');
const off = document.createElement('canvas'), offCtx = off.getContext('2d');

const doc = C.newDoc(32, 32); // mutated in place, never reassigned
const hist = new C.History();
let frame = 0, layer = 0, tool = 'pencil', playing = null, playDir = 1;
let zoom = 8, panX = 0, panY = 0;
let sel = null; // selection (see core.js), null = nothing selected
let clipboard = null;
// color = foreground (what tools paint with), bg = background; the picker edits whichever is `editing`.
// hsv mirrors the edited color but is kept as its own state so hue survives greys and black.
let color = C.rgba(0, 0, 0), bg = C.rgba(255, 255, 255), editing = 'fg', hsv = { h: 0, s: 0, v: 0 }, sliderMode = 'rgb';

// Tool options and view settings, remembered between sessions. Inputs bind to these with data-opt / data-flag.
const opt = {
  size: 1, shape: 'square', pp: true, fillMode: 'outline', shapeName: 'Star, 5 points', keepAspect: false, contiguous: true, tol: 0, dither: 8, ditherBg: false, gradType: 'dither', gradShape: 'linear',
  density: 8, shadeDir: '1', selMode: 'replace', dyn: 'size', gamma: 1, fingers: true,
  grid: true, tileGrid: 0, tile: false, mirrorX: false, mirrorY: false, onion: false, onionN: 1, onionTint: true, loop: 'loop',
  previewTile: false, newPal: 'PICO-8', recent: [], groupPick: {}, folds: {}, rulers: false,
  preset: 'Default', layouts: {}, snap: true, layLock: false, uiScale: 100, panelOpacity: 100, dock: 45,
  dockOrder: ['tools', 'brush', 'color', 'layers', 'frames', 'preview', 'history'],
};
try { Object.assign(opt, JSON.parse(localStorage.getItem('respite.prefs'))); } catch { /* defaults */ }
if (opt.filled) opt.fillMode = 'fill'; // older versions stored these as checkboxes
if (opt.radial) opt.gradShape = 'radial';
delete opt.filled; delete opt.radial;
const saveOpt = () => { try { localStorage.setItem('respite.prefs', JSON.stringify(opt)); } catch { /* not persisted, fine */ } };

// [id, key, name]. Sized tools use the brush; the rest work on single pixels or regions.
const TOOLS = [
  ['pencil', 'B', 'Pencil'], ['eraser', 'E', 'Eraser'], ['fill', 'G', 'Fill bucket'], ['gradient', 'N', 'Gradient'],
  ['line', 'L', 'Line'], ['rect', 'U', 'Rectangle'], ['ellipse', 'O', 'Ellipse'], ['picker', 'I', 'Eyedropper'],
  ['spray', 'A', 'Spray'], ['dither', 'D', 'Dither brush'], ['shade', 'S', 'Shade along palette'], ['move', 'V', 'Move'],
  ['select', 'M', 'Rectangle select'], ['selellipse', 'K', 'Ellipse select'], ['lasso', 'Q', 'Lasso select'], ['wand', 'W', 'Magic wand'],
  ['movesel', 'J', 'Move selection outline'], ['curve', 'P', 'Curve'], ['shape', 'Z', 'Shapes'], ['text', 'Y', 'Text'],
  ['clone', 'C', 'Clone stamp'], ['recolor', 'F', 'Recolor'], ['hand', 'H', 'Pan'],
];
// What the Tools panel shows: one button per group, holding the tool last picked from it. The rest are a tap away.
const TOOL_GROUPS = [['pencil'], ['eraser'], ['fill', 'gradient'], ['picker'], ['line', 'curve'], ['rect', 'ellipse', 'shape'],
  ['select', 'selellipse', 'lasso', 'wand', 'movesel'], ['move'], ['spray', 'dither', 'shade', 'recolor', 'clone'], ['text'], ['hand']];
const BRUSHY = ['pencil', 'eraser', 'line', 'curve', 'rect', 'ellipse', 'shape', 'dither', 'shade', 'clone', 'recolor'];
const SELECTY = ['select', 'selellipse', 'lasso', 'wand'];

// ---------- canvas rendering ----------

const checker = (() => {
  const c = document.createElement('canvas'), x = c.getContext('2d');
  c.width = c.height = 16;
  x.fillStyle = '#9a9aa2'; x.fillRect(0, 0, 16, 16);
  x.fillStyle = '#c4c4ca'; x.fillRect(0, 0, 8, 8); x.fillRect(8, 8, 8, 8);
  return ctx.createPattern(c, 'repeat');
})();

const tintC = document.createElement('canvas'), tintX = tintC.getContext('2d');
// Frame f composited into an offscreen canvas at 1:1, optionally washed in a tint (onion skins).
function frameImage(f, tint) {
  if (off.width !== doc.w || off.height !== doc.h) { off.width = doc.w; off.height = doc.h; }
  offCtx.putImageData(new ImageData(new Uint8ClampedArray(C.composite(doc, f).buffer), doc.w, doc.h), 0, 0);
  if (!tint) return off;
  tintC.width = doc.w; tintC.height = doc.h;
  tintX.drawImage(off, 0, 0);
  tintX.globalCompositeOperation = 'source-atop';
  tintX.fillStyle = tint; tintX.fillRect(0, 0, doc.w, doc.h);
  tintX.globalCompositeOperation = 'source-over';
  return tintC;
}

// Outline of a selection (or brush footprint) as a path in doc pixels, cached per object.
const paths = new WeakMap();
function selPath(s) {
  let p = paths.get(s);
  if (p) return p;
  p = new Path2D();
  if (!s.m) p.rect(s.x, s.y, s.w, s.h);
  else for (let y = s.y; y < s.y + s.h; y++) for (let x = s.x; x < s.x + s.w; x++) {
    if (!C.inRect(s, x, y)) continue;
    if (!C.inRect(s, x, y - 1)) { p.moveTo(x, y); p.lineTo(x + 1, y); }
    if (!C.inRect(s, x, y + 1)) { p.moveTo(x, y + 1); p.lineTo(x + 1, y + 1); }
    if (!C.inRect(s, x - 1, y)) { p.moveTo(x, y); p.lineTo(x, y + 1); }
    if (!C.inRect(s, x + 1, y)) { p.moveTo(x + 1, y); p.lineTo(x + 1, y + 1); }
  }
  paths.set(s, p);
  return p;
}
const brushes = new Map();
function brushSel(size, round) {
  const k = size + (round ? 'r' : 's');
  if (!brushes.has(k)) {
    const s = new C.Stroke(new Uint32Array(size * size), size, size);
    s.dab(size >> 1, size >> 1, size, 0xff000000, false, { round });
    brushes.set(k, { x: -(size >> 1), y: -(size >> 1), w: size, h: size, m: s.cel.map(v => v ? 1 : 0) });
  }
  return brushes.get(k);
}
// Two-tone so it shows on any color.
function antsPath(p, ox, oy) {
  ctx.save();
  ctx.translate(ox, oy); ctx.scale(zoom, zoom);
  ctx.lineWidth = 2 / zoom; ctx.strokeStyle = '#fff'; ctx.stroke(p);
  ctx.lineWidth = 1 / zoom; ctx.setLineDash([4 / zoom, 4 / zoom]); ctx.strokeStyle = '#000'; ctx.stroke(p);
  ctx.restore();
}

function render() {
  const dpr = devicePixelRatio || 1, cw = view.clientWidth, ch = view.clientHeight;
  if (view.width !== Math.round(cw * dpr) || view.height !== Math.round(ch * dpr)) {
    view.width = Math.round(cw * dpr); view.height = Math.round(ch * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, cw, ch);
  const W = doc.w * zoom, H = doc.h * zoom, t = opt.tile ? 1 : 0;
  ctx.fillStyle = '#0d0b12'; ctx.fillRect(panX - t * W + 6, panY - t * H + 6, W * (1 + 2 * t), H * (1 + 2 * t)); // hard drop shadow
  ctx.save(); ctx.translate(panX - t * W, panY - t * H); ctx.fillStyle = checker; ctx.fillRect(0, 0, W * (1 + 2 * t), H * (1 + 2 * t)); ctx.restore();
  if (opt.onion && !playing) for (let k = opt.onionN; k >= 1; k--) {
    const a = 0.4 / k;
    if (frame - k >= 0) { ctx.globalAlpha = a; ctx.drawImage(frameImage(frame - k, opt.onionTint && 'rgba(255,60,110,.55)'), panX, panY, W, H); }
    if (frame + k < doc.frames.length) { ctx.globalAlpha = a * 0.7; ctx.drawImage(frameImage(frame + k, opt.onionTint && 'rgba(60,200,255,.55)'), panX, panY, W, H); }
    ctx.globalAlpha = 1;
  }
  const img = frameImage(frame);
  for (let ty = -t; ty <= t; ty++) for (let tx = -t; tx <= t; tx++) ctx.drawImage(img, panX + tx * W, panY + ty * H, W, H);
  if (t) { // dim the neighbours so the real canvas stands out
    ctx.fillStyle = 'rgba(13,11,18,.28)';
    ctx.fillRect(panX - W, panY - H, W * 3, H); ctx.fillRect(panX - W, panY + H, W * 3, H);
    ctx.fillRect(panX - W, panY, W, H); ctx.fillRect(panX + W, panY, W, H);
  }
  if (opt.grid && zoom >= 6) {
    ctx.beginPath();
    for (let x = 1; x < doc.w; x++) { ctx.moveTo(panX + x * zoom, panY); ctx.lineTo(panX + x * zoom, panY + H); }
    for (let y = 1; y < doc.h; y++) { ctx.moveTo(panX, panY + y * zoom); ctx.lineTo(panX + W, panY + y * zoom); }
    ctx.strokeStyle = 'rgba(40,40,50,.25)'; ctx.lineWidth = 1 / dpr; ctx.stroke();
  }
  if (opt.tileGrid && zoom * opt.tileGrid >= 8) {
    const g = opt.tileGrid;
    ctx.beginPath();
    for (let x = g; x < doc.w; x += g) { ctx.moveTo(panX + x * zoom, panY); ctx.lineTo(panX + x * zoom, panY + H); }
    for (let y = g; y < doc.h; y += g) { ctx.moveTo(panX, panY + y * zoom); ctx.lineTo(panX + W, panY + y * zoom); }
    ctx.strokeStyle = 'rgba(91,227,243,.6)'; ctx.lineWidth = 1; ctx.stroke();
  }
  ctx.strokeStyle = '#0d0b12'; ctx.lineWidth = 3; ctx.strokeRect(panX - 1.5, panY - 1.5, W + 3, H + 3);
  if (opt.mirrorX || opt.mirrorY) {
    ctx.save(); ctx.setLineDash([6, 4]); ctx.strokeStyle = '#ff5fa2'; ctx.lineWidth = 2; ctx.beginPath();
    if (opt.mirrorX) { ctx.moveTo(panX + W / 2, panY - 10); ctx.lineTo(panX + W / 2, panY + H + 10); }
    if (opt.mirrorY) { ctx.moveTo(panX - 10, panY + H / 2); ctx.lineTo(panX + W + 10, panY + H / 2); }
    ctx.stroke(); ctx.restore();
  }
  ctx.lineWidth = 1;
  if (sel) antsPath(selPath(sel), panX, panY);
  // selection being dragged out
  if ((stroke?.select === 'select' || stroke?.select === 'selellipse') && stroke.cur) { const r = draggedSel(stroke); if (r) antsPath(selPath(r), panX, panY); }
  if (tool === 'move' && sel) drawHandles();
  if (opt.rulers) drawRulers(cw, ch);
  if (tool === 'clone' && cloneSrc) {
    const p = hover && cloneOff ? { x: hover.x - cloneOff.x, y: hover.y - cloneOff.y } : cloneSrc, x = panX + (p.x + 0.5) * zoom, y = panY + (p.y + 0.5) * zoom;
    ctx.beginPath(); ctx.moveTo(x - 9, y); ctx.lineTo(x + 9, y); ctx.moveTo(x, y - 9); ctx.lineTo(x, y + 9);
    ctx.strokeStyle = '#000'; ctx.lineWidth = 4; ctx.stroke(); ctx.strokeStyle = '#5be3f3'; ctx.lineWidth = 2; ctx.stroke(); ctx.lineWidth = 1;
  }
  if (stroke?.select === 'lasso' && stroke.pts.length > 1) {
    ctx.beginPath();
    stroke.pts.forEach((q, i) => ctx[i ? 'lineTo' : 'moveTo'](panX + (q.x + 0.5) * zoom, panY + (q.y + 0.5) * zoom));
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
  }
  // brush outline under a hovering pen / mouse
  if (hover && tool !== 'hand' && !stroke) {
    if (tool === 'spray') {
      ctx.beginPath(); ctx.arc(panX + (hover.x + 0.5) * zoom, panY + (hover.y + 0.5) * zoom, sprayR() * zoom, 0, 7);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
    } else {
      const b = BRUSHY.includes(tool) ? brushSel(opt.size, opt.shape === 'round') : brushSel(1, false);
      antsPath(selPath(b), panX + hover.x * zoom, panY + hover.y * zoom);
    }
  }
  $('#selbar').hidden = !sel || !!stroke;
  drawPreview(img);
  status();
}

// Pixel rulers along the top and left of the sprite, sticking to the screen edge when it's scrolled off.
function drawRulers(cw, ch) {
  const step = [1, 2, 4, 5, 8, 10, 16, 32, 50, 64, 100, 128, 256].find(s => s * zoom >= 34) ?? 256, T = 18, rx = Math.max(0, panX - T - 3), ry = Math.max(0, panY - T - 3);
  ctx.save();
  ctx.font = '10px Silkscreen, monospace'; ctx.textBaseline = 'top'; ctx.lineWidth = 1; ctx.strokeStyle = '#a99bbd';
  for (const v of [false, true]) {
    const n = v ? doc.h : doc.w, o = v ? panY : panX, a = Math.max(0, o), b = Math.min(v ? ch : cw, o + n * zoom);
    if (b <= a) continue;
    ctx.fillStyle = '#211b2c'; v ? ctx.fillRect(rx, a, T, b - a) : ctx.fillRect(a, ry, b - a, T);
    if (hover) { const h = o + (v ? hover.y : hover.x) * zoom; if (h >= a && h < b) { ctx.fillStyle = '#ff5fa2'; v ? ctx.fillRect(rx, h, T, zoom) : ctx.fillRect(h, ry, zoom, T); } }
    ctx.fillStyle = '#efe9f7'; ctx.beginPath();
    for (let i = 0; i < n; i += step) {
      const q = Math.round(o + i * zoom) + 0.5;
      if (q < a || q > b) continue;
      if (v) { ctx.moveTo(rx, q); ctx.lineTo(rx + T, q); ctx.save(); ctx.translate(rx + 4, q + 3); ctx.rotate(Math.PI / 2); ctx.textBaseline = 'bottom'; ctx.fillText(i, 0, 0); ctx.restore(); }
      else { ctx.moveTo(q, ry); ctx.lineTo(q, ry + T); ctx.fillText(i, q + 3, ry + 3); }
    }
    ctx.stroke();
  }
  ctx.restore();
}

function status() {
  const a = color >>> 24, T = TOOLS.find(x => x[0] === tool);
  $('#stTool').textContent = T[2];
  $('#stColor').textContent = C.u32ToHex(color) + (a < 255 ? ` ${Math.round(a / 2.55)}%` : '');
  $('#stBrush').textContent = BRUSHY.includes(tool) || tool === 'spray' ? `brush ${opt.size}px` : '';
  $('#stLayer').textContent = doc.layers[layer].name;
  $('#stSel').textContent = sel ? `sel ${sel.w}x${sel.h} @${sel.x},${sel.y}` : '';
  $('#stFrame').textContent = `frame ${frame + 1}/${doc.frames.length}`;
  $('#stSize').textContent = `${doc.w}x${doc.h}`;
  $('#stPos').textContent = hover ? `${hover.x},${hover.y}` : '';
  $('#zoom').value = Math.round(zoom);
  $('#zoomOut').textContent = Math.round(zoom * 100) + '%';
}

// The Preview panel: the current frame at the biggest whole-pixel scale that fits.
function drawPreview(img) {
  const pv = $('#pv');
  if (!pv.clientWidth) return; // hidden or collapsed
  const [x, w, h] = fitCanvas(pv), n = opt.previewTile ? 3 : 1;
  const s = Math.max(1, Math.floor(Math.min(w / (doc.w * n), h / (doc.h * n)))) || 1, dw = doc.w * s, dh = doc.h * s;
  const ox = Math.floor((w - dw * n) / 2), oy = Math.floor((h - dh * n) / 2);
  x.imageSmoothingEnabled = false;
  x.fillStyle = '#211b2c'; x.fillRect(0, 0, w, h);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) x.drawImage(img, ox + i * dw, oy + j * dh, dw, dh);
}

let queued = false;
const draw = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); }); } };

// The part of the canvas not covered by floating panels, so fit() doesn't tuck the sprite under one.
function freeRect() {
  const W = view.clientWidth, H = view.clientHeight;
  const rule = opt.rulers ? 24 : 0;
  let l = rule, t = 56 + rule, r = W, b = H; // t: room for the zoom bar
  if (!narrow.matches && !document.body.classList.contains('focus')) for (const p of document.querySelectorAll('.panel:not(.hidden)')) {
    const x = p.offsetLeft, y = p.offsetTop, w = p.offsetWidth, h = p.offsetHeight;
    if (x + w / 2 < W * 0.35) l = Math.max(l, x + w);
    else if (x + w / 2 > W * 0.65) r = Math.min(r, x);
    else if (y + h / 2 > H / 2) b = Math.min(b, y);
  }
  return r - l < 120 || b - t < 120 ? { l: 0, t: 0, r: W, b: H } : { l, t, r, b };
}

function fit() {
  let { l, t, r, b } = freeRect();
  if (b - t > 240) b -= 58; // room for the selection bar
  zoom = clamp(Math.floor(Math.min((r - l) / doc.w, (b - t) / doc.h) * 0.9), 1, 64);
  panX = Math.round(l + (r - l - doc.w * zoom) / 2);
  panY = Math.round(t + (b - t - doc.h * zoom) / 2);
  draw();
}

// Point zoom at p (screen coords), default the canvas centre.
function zoomTo(z, p = { x: view.clientWidth / 2, y: view.clientHeight / 2 }) {
  z = clamp(z, 1, 64);
  panX = p.x - (p.x - panX) * z / zoom; panY = p.y - (p.y - panY) * z / zoom; zoom = z;
  draw();
}

// ---------- toasts & small dialogs ----------

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 1700);
}

// In-app replacement for prompt()/confirm(), which are unreliable inside the Android WebView.
// value === null makes it a yes/no question: resolves '' for OK, null for Cancel.
function ask(label, value) {
  const d = $('#ask'), input = $('#askInput');
  $('#askLabel').textContent = label;
  input.hidden = value === null;
  input.value = value ?? '';
  d.returnValue = '';
  d.showModal();
  if (!input.hidden) { input.focus(); input.select(); }
  return new Promise(res => { d.onclose = () => res(d.returnValue === 'ok' ? input.value : null); });
}
const parseSize = v => { const m = /^\s*(\d+)\s*(?:[x× ,]\s*(\d+))?\s*$/i.exec(v || ''); return m && [+m[1], +(m[2] ?? m[1])]; };

// A small settings form. fields: [{k, label, type: number|range|check|select|color|text|curve, value, min, max, step, options: [[v, label]]}].
// preview(values, changed field, set(field, value)) runs on open and on every change. Resolves the values on OK, null on Cancel.
function form(title, fields, preview) {
  const d = $('#form'), body = $('#formBody');
  $('#formTitle').textContent = title;
  body.innerHTML = fields.map(f => {
    const a = `name="${f.k}"` + ['min', 'max', 'step'].map(x => f[x] != null ? ` ${x}="${f[x]}"` : '').join('');
    if (f.type === 'text') return `<label>${f.label} <textarea ${a} rows="2" spellcheck="false">${esc(f.value)}</textarea></label>`;
    if (f.type === 'curve') return `<label>${f.label} <canvas class="curve" data-curve="${f.k}"></canvas></label><div class="hint">Tap to add a point, drag to bend, drag off the edge to remove.</div>`;
    if (f.type === 'check') return `<label><input type="checkbox" ${a} ${f.value ? 'checked' : ''}> ${f.label}</label>`;
    if (f.type === 'select') return `<label>${f.label} <select ${a}>${f.options.map(([v, l]) => `<option value="${v}" ${v === f.value ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
    if (f.type === 'range') return `<label>${f.label} <input type="range" ${a} value="${f.value}"> <span class="out" data-for-k="${f.k}">${f.value}</span></label>`;
    return `<label>${f.label} <input type="${f.type || 'number'}" ${a} value="${f.value}"></label>`;
  }).join('');
  const curves = {}, set = (k, v) => { body.querySelector(`[name="${k}"]`).value = v; };
  const read = () => Object.fromEntries(fields.map(f => {
    if (f.type === 'curve') return [f.k, curves[f.k].map(p => [...p])];
    const el = body.querySelector(`[name="${f.k}"]`);
    return [f.k, f.type === 'check' ? el.checked : ['select', 'color', 'text'].includes(f.type) ? el.value : +el.value];
  }));
  d.oninput = e => {
    const out = body.querySelector(`[data-for-k="${e.target.name}"]`);
    if (out) out.textContent = e.target.value;
    preview?.(read(), e.target.name, set);
  };
  d.returnValue = '';
  d.showModal();
  for (const f of fields) if (f.type === 'curve') curveWidget(body.querySelector(`[data-curve="${f.k}"]`), curves[f.k] = f.value.map(p => [...p]), () => preview?.(read()));
  if (fields[0]?.type === 'text') { const t = body.querySelector('textarea'); t.focus(); t.select(); }
  preview?.(read(), null, set);
  return new Promise(res => { d.onclose = () => res(d.returnValue === 'ok' ? read() : null); });
}

// Tone curve editor. pts is edited in place: [[in, out]...] in 0..255, the first and last points can only move up and down.
function curveWidget(cv, pts, onchange) {
  const paint = () => {
    const [x, w, h, d] = fitCanvas(cv), X = v => v / 255 * w, Y = v => h - v / 255 * h;
    x.fillStyle = '#211b2c'; x.fillRect(0, 0, w, h);
    x.strokeStyle = '#ffffff22'; x.lineWidth = d; x.beginPath();
    for (let i = 1; i < 4; i++) { x.moveTo(w * i / 4, 0); x.lineTo(w * i / 4, h); x.moveTo(0, h * i / 4); x.lineTo(w, h * i / 4); }
    x.stroke();
    x.strokeStyle = '#b8f35b'; x.lineWidth = 2 * d; x.beginPath();
    curveTable(pts).forEach((v, i) => x[i ? 'lineTo' : 'moveTo'](X(i), Y(v)));
    x.stroke();
    for (const [px, py] of pts) marker(x, X(px), Y(py), 10 * d, 10 * d);
  };
  let held = null;
  const at = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / r.width * 255, 255 - (e.clientY - r.top) / r.height * 255]; };
  cv.onpointerdown = e => {
    e.preventDefault(); cv.setPointerCapture(e.pointerId);
    const [x, y] = at(e);
    held = pts.find(p => Math.hypot(p[0] - x, p[1] - y) < 24);
    if (!held) { pts.push(held = [clamp(Math.round(x), 1, 254), clamp(Math.round(y), 0, 255)]); pts.sort((a, b) => a[0] - b[0]); }
    paint(); onchange();
  };
  cv.onpointermove = e => {
    if (!held) return;
    const [x, y] = at(e), i = pts.indexOf(held), end = i === 0 || i === pts.length - 1;
    if (!end && (x < -20 || x > 275 || y < -20 || y > 275)) { pts.splice(i, 1); held = null; }
    else { if (!end) held[0] = clamp(Math.round(x), pts[i - 1][0] + 1, pts[i + 1][0] - 1); held[1] = clamp(Math.round(y), 0, 255); }
    paint(); onchange();
  };
  cv.onpointerup = cv.onpointercancel = () => { held = null; };
  paint();
}

// ---------- panels: layers, timeline, palette, history ----------

// Top layer first. Tapping the selected layer's name (or the rename button) edits it in place.
function renderLayers() {
  $('#layers').innerHTML = doc.layers.map((L, l) => {
    const badge = [L.opacity < 255 ? Math.round(L.opacity / 2.55) + '%' : '', L.blend !== 'normal' ? L.blend.slice(0, 4) : ''].filter(Boolean).join(' ');
    return `<div class="layer ${l === layer ? 'on' : ''} ${L.locked ? 'locked' : ''}" data-l="${l}"><span class="name">${esc(L.name)}</span>`
      + (badge ? `<span class="badge">${badge}</span>` : '')
      + `<button data-lock="${l}" title="Lock layer">${icon(L.locked ? 'lock' : 'unlock')}</button>`
      + `<button data-eye="${l}" title="Toggle visibility">${icon(L.visible ? 'eye' : 'eye-off')}</button></div>`;
  }).reverse().join('');
  const L = doc.layers[layer];
  $('#layerOpacity').value = L.opacity;
  $('#layerOpacityOut').textContent = Math.round(L.opacity / 2.55) + '%';
  $('#layerBlend').value = L.blend;
}

function startRename(l = layer) {
  const name = $(`.layer[data-l="${l}"] .name`);
  if (!name) return;
  const input = document.createElement('input');
  input.value = doc.layers[l].name;
  input.maxLength = 64;
  name.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = ok => {
    if (done) return;
    done = true;
    const v = input.value.trim();
    if (ok && v && v !== doc.layers[l].name) structural(() => { doc.layers[l].name = v; }, 'Rename layer');
    else renderLayers();
  };
  input.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); else if (e.key === 'Escape') finish(false); };
  input.onblur = () => finish(true);
}

// ponytail: redraws every thumbnail on each change; redraw only the edited frame if long animations lag.
function renderFrames() {
  $('#frames').replaceChildren(...doc.frames.map((_, f) => {
    const el = document.createElement('div'), c = document.createElement('canvas');
    el.className = 'frame'; el.dataset.f = f;
    c.width = doc.w; c.height = doc.h;
    c.className = 'checker';
    c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(C.composite(doc, f).buffer), doc.w, doc.h), 0, 0);
    el.append(c, String(f + 1));
    return el;
  }));
  markFrame();
}
// Keeps the current frame in view by scrolling only the strip (scrollIntoView would also scroll docked panels).
function markFrame() {
  const box = $('#frames'), b = box.getBoundingClientRect();
  for (const el of box.children) {
    el.classList.toggle('on', +el.dataset.f === frame);
    if (+el.dataset.f !== frame) continue;
    const r = el.getBoundingClientRect();
    if (r.left < b.left || r.right > b.right) box.scrollLeft += r.left - b.left - (b.width - r.width) / 2;
  }
}

function renderPalette() {
  const hex = C.u32ToHex(active());
  $('#palette').innerHTML = doc.palette.map((c, i) => `<button data-i="${i}" class="${c === hex ? 'on' : ''}" style="background:${c}" title="${c}"></button>`).join('')
    + `<button id="addColor" title="Add current color">${icon('plus')}</button>`;
  $('#palName').textContent = `Palette · ${doc.palette.length}`;
  $('#recent').innerHTML = opt.recent.map(c => `<button data-c="${c}" style="background:${c}" title="${c}"></button>`).join('');
}
function pushRecent(c) {
  const h = C.u32ToHex(c);
  opt.recent = [h, ...opt.recent.filter(x => x !== h)].slice(0, 14);
  saveOpt();
}

// Every undoable step, newest at the bottom. Tap one to go back (or forward) to it.
function renderHistory() {
  const box = $('#history');
  if (!box.clientWidth) return; // not showing
  const n = hist.undos.length, steps = [...hist.undos, ...hist.redos.toReversed()];
  box.innerHTML = ['Start', ...steps.map(e => e.label)].map((l, i) => `<button data-i="${i}" class="${i === n ? 'on' : i > n ? 'undone' : ''}">${esc(l)}</button>`).join('');
  const pb = box.parentElement, on = box.children[n]; // scroll only this list
  const b = pb.getBoundingClientRect(), r = on.getBoundingClientRect();
  if (r.top < b.top || r.bottom > b.bottom) pb.scrollTop += r.top - b.top - b.height / 2;
}
$('#history').addEventListener('click', e => { const i = e.target.closest('[data-i]')?.dataset.i; if (i != null) travel(+i - hist.undos.length); });

function renderPanels() {
  renderLayers(); renderFrames(); renderPalette(); renderHistory();
  $('#fps').value = doc.fps; $('#fpsOut').textContent = doc.fps;
}

function setTool(t) {
  if (t !== tool) bend = null;
  tool = t;
  opt.groupPick[TOOL_GROUPS.findIndex(g => g.includes(t))] = t; saveOpt();
  renderTools();
  document.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(t); });
  capOptions();
  const T = TOOLS.find(x => x[0] === t);
  $('#toolName').textContent = `${T[2]} (${T[1]})`;
  draw();
}
const toolIcon = id => icon(id === 'clone' ? 'stamp' : id), toolInfo = id => TOOLS.find(t => t[0] === id);
function renderTools() {
  $('#tools').innerHTML = TOOL_GROUPS.map((g, i) => {
    const id = g.includes(opt.groupPick[i]) ? opt.groupPick[i] : g[0], [, key, name] = toolInfo(id);
    return `<button data-tool="${id}" data-g="${i}" class="${id === tool ? 'on' : ''} ${g[1] ? 'more' : ''}" title="${name} (${key})${g[1] ? ': tap again or hold for more' : ''}">${toolIcon(id)}</button>`;
  }).join('');
}
function openTools(b) {
  const g = TOOL_GROUPS[b.dataset.g];
  if (!g[1]) return;
  $('#pop-tools').innerHTML = g.map(id => { const [, key, name] = toolInfo(id); return `<button data-tool="${id}" class="${id === tool ? 'on' : ''}">${toolIcon(id)}${name}<small>${key}</small></button>`; }).join('');
  openPop('pop-tools', b);
}

// ---------- small popup menus ----------

let popBtn = null; // the button whose menu is open
function closePop() {
  document.querySelectorAll('.pop').forEach(p => { p.hidden = true; });
  popBtn?.classList.remove('open');
  popBtn = null;
}
// Next to its button, wherever there's room.
function openPop(id, b) {
  closePop();
  const p = $('#' + id), r = b.getBoundingClientRect();
  p.hidden = false; popBtn = b;
  b.classList.add('open');
  const w = p.offsetWidth, h = p.offsetHeight, X = innerWidth - w - 8, Y = innerHeight - h - 8;
  let x = r.left, y = r.bottom + 6;
  if (y > Y && r.top - 6 - h >= 6) y = r.top - 6 - h;
  else if (y > Y) { y = Y; x = r.right + 6 <= X ? r.right + 6 : r.left - 6 - w; } // no room above or below: beside it
  p.style.left = clamp(x, 6, Math.max(6, X)) + 'px';
  p.style.top = Math.max(6, y) + 'px';
}
// Capture phase: a tap outside only closes the menu when it's not on the button that toggles it (that's handled on click).
document.addEventListener('pointerdown', e => { if (popBtn && !e.target.closest('.pop') && !popBtn.contains(e.target)) closePop(); }, true);
document.addEventListener('click', e => {
  const b = e.target.closest('[data-pop]');
  if (b) return popBtn === b ? closePop() : openPop(b.dataset.pop, b);
  if (e.target.closest('.pop [data-do]')) closePop();
});
$('#pop-tools').addEventListener('click', e => { const t = e.target.closest('[data-tool]')?.dataset.tool; if (t) { closePop(); setTool(t); } });
addEventListener('resize', closePop);

$('#shapeName').innerHTML = Object.keys(C.SHAPES).map(n => `<option>${n}</option>`).join('');
// First tap picks the tool, a second tap, a long press or a right click shows the others in its group.
$('#tools').addEventListener('click', e => {
  const b = e.target.closest('[data-tool]');
  if (!b) return;
  if (b.dataset.tool !== tool) return setTool(b.dataset.tool);
  if (popBtn === b) closePop(); else openTools(b);
});
$('#tools').addEventListener('contextmenu', e => { const b = e.target.closest('[data-tool]'); e.preventDefault(); if (b) openTools(b); });

// Folded-away sections remember whether they were open.
for (const d of document.querySelectorAll('[data-fold]')) {
  d.open = !!opt.folds[d.dataset.fold];
  d.addEventListener('toggle', () => {
    opt.folds[d.dataset.fold] = d.open; saveOpt();
    if (!ready) return;
    const el = d.closest('.panel');
    fixMinHeight(el); clampPanel(el); capOptions();
  });
}

// ---------- option bindings ----------

function syncOpts() {
  for (const el of document.querySelectorAll('[data-opt]')) {
    const v = opt[el.dataset.opt];
    if (el.type === 'checkbox') el.checked = !!v; else if (document.activeElement !== el || el.type === 'range') el.value = v;
  }
  for (const el of document.querySelectorAll('[data-out]')) el.textContent = opt[el.dataset.out];
  for (const el of document.querySelectorAll('[data-flag]')) el.classList.toggle('on', !!opt[el.dataset.flag]);
  $('#viewMore').classList.toggle('on', !!(opt.mirrorX || opt.mirrorY || opt.tile)); // these change how drawing works, so show when one is on
  drawDitherSwatch();
}
function setOpt(k, v) {
  const old = opt[k];
  opt[k] = v;
  syncOpts(); saveOpt();
  if (k === 'loop' && playing) { stopPlay(); startPlay(); }
  syncLayoutOpts();
  if (k === 'uiScale') rescale(old);
  draw();
}
document.addEventListener('input', e => {
  const el = e.target, k = el.dataset?.opt;
  if (k) setOpt(k, el.type === 'checkbox' ? el.checked : typeof opt[k] === 'number' ? +el.value : el.value);
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-flag]');
  if (b) setOpt(b.dataset.flag, !opt[b.dataset.flag]);
});
function drawDitherSwatch() {
  const x = $('#ditherSw').getContext('2d');
  x.fillStyle = C.u32ToHex(bg); x.fillRect(0, 0, 8, 8);
  x.fillStyle = C.u32ToHex(color);
  for (let j = 0; j < 8; j++) for (let i = 0; i < 8; i++) if (C.dithered(i, j, opt.dither)) x.fillRect(i, j, 1, 1);
}

// ---------- color picker (Aseprite-style: FG/BG, SV square, hue + alpha strips, RGB/HSV sliders) ----------

const active = () => (editing === 'fg' ? color : bg);
const rgbOf = c => [c & 255, c >> 8 & 255, c >> 16 & 255];
const css = c => `rgba(${rgbOf(c)},${(c >>> 24) / 255})`;
const CHECK = 'repeating-conic-gradient(#9a9aa2 0 25%, #c4c4ca 0 50%) 0 0 / 10px 10px';

function setColor(c, keepHsv) {
  c >>>= 0;
  if (editing === 'fg') color = c; else bg = c;
  if (!keepHsv) {
    const n = C.rgbToHsv(...rgbOf(c));
    if (!n.v) n.s = hsv.s;
    if (!n.s || !n.v) n.h = hsv.h;
    hsv = n;
  }
  syncColor();
}
function fromHsv(a = active() >>> 24) { setColor(C.rgba(...C.hsvToRgb(hsv.h, hsv.s, hsv.v), a), true); }

function syncColor() {
  $('#fgSw').style.background = `linear-gradient(${css(color)},${css(color)}), ${CHECK}`;
  $('#bgSw').style.background = `linear-gradient(${css(bg)},${css(bg)}), ${CHECK}`;
  $('#fgSw').classList.toggle('edit', editing === 'fg');
  $('#bgSw').classList.toggle('edit', editing === 'bg');
  if (document.activeElement !== $('#hex')) $('#hex').value = C.u32ToHex(active()).slice(1);
  drawPicker(); syncSliders(); renderPalette(); drawDitherSwatch(); draw();
}

function fitCanvas(cv) {
  const dpr = devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
  return [cv.getContext('2d'), w, h, dpr];
}
function marker(x, px, py, w, h) {
  x.lineWidth = 2; x.strokeStyle = '#000'; x.strokeRect(px - w / 2, py - h / 2, w, h);
  x.strokeStyle = '#fff'; x.strokeRect(px - w / 2 + 2, py - h / 2 + 2, w - 4, h - 4);
}
function drawPicker() {
  let [x, w, h, d] = fitCanvas($('#sv'));
  x.fillStyle = `rgb(${C.hsvToRgb(hsv.h, 1, 1)})`; x.fillRect(0, 0, w, h);
  let g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#fff'); g.addColorStop(1, '#fff0'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  g = x.createLinearGradient(0, 0, 0, h); g.addColorStop(0, '#0000'); g.addColorStop(1, '#000'); x.fillStyle = g; x.fillRect(0, 0, w, h);
  marker(x, hsv.s * w, (1 - hsv.v) * h, 12 * d, 12 * d);

  [x, w, h, d] = fitCanvas($('#hue'));
  g = x.createLinearGradient(0, 0, 0, h);
  for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `hsl(${i * 60},100%,50%)`);
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  marker(x, w / 2, hsv.h / 360 * h, w, 8 * d);

  [x, w, h, d] = fitCanvas($('#alphaStrip'));
  const sq = 5 * d;
  for (let i = 0; i * sq < w; i++) for (let j = 0; j * sq < h; j++) { x.fillStyle = (i + j) % 2 ? '#9a9aa2' : '#c4c4ca'; x.fillRect(i * sq, j * sq, sq, sq); }
  const rgb = rgbOf(active());
  g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, `rgba(${rgb},0)`); g.addColorStop(1, `rgb(${rgb})`);
  x.fillStyle = g; x.fillRect(0, 0, w, h);
  marker(x, (active() >>> 24) / 255 * w, h / 2, 8 * d, h);
}

const SLIDERS = { rgb: [['R', 'r', 255], ['G', 'g', 255], ['B', 'b', 255], ['A', 'a', 255]], hsv: [['H', 'h', 360], ['S', 's', 100], ['V', 'v', 100], ['A', 'a', 255]] };
function buildSliders() {
  $('#sliders').innerHTML = SLIDERS[sliderMode].map(([label, k, max]) =>
    `<div class="slider"><span>${label}</span><input type="range" data-k="${k}" min="0" max="${max}"><input type="number" data-k="${k}" min="0" max="${max}"></div>`).join('');
  syncSliders();
}
function syncSliders() {
  const c = active(), [r, g, b] = rgbOf(c), a = c >>> 24, { h, s, v } = hsv;
  const vals = { r, g, b, a, h: Math.round(h), s: Math.round(s * 100), v: Math.round(v * 100) };
  const rgb = (...c) => `rgb(${c})`, hs = (...c) => rgb(...C.hsvToRgb(...c));
  const grads = {
    r: [rgb(0, g, b), rgb(255, g, b)], g: [rgb(r, 0, b), rgb(r, 255, b)], b: [rgb(r, g, 0), rgb(r, g, 255)],
    h: [0, 60, 120, 180, 240, 300, 360].map(d => hs(d, 1, 1)), s: [hs(h, 0, v), hs(h, 1, v)], v: [hs(h, s, 0), hs(h, s, 1)],
    a: [`rgba(${r},${g},${b},0)`, rgb(r, g, b)],
  };
  for (const el of $('#sliders').querySelectorAll('input')) {
    const k = el.dataset.k;
    if (el !== document.activeElement || el.type === 'range') el.value = vals[k];
    if (el.type === 'range') el.style.background = `linear-gradient(90deg, ${grads[k]})` + (k === 'a' ? `, ${CHECK}` : '');
  }
}

// Drag handler for the picker canvases: fn gets the pointer position as 0..1 fractions.
function dragArea(el, fn) {
  const at = e => { const r = el.getBoundingClientRect(); fn(clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)); };
  el.addEventListener('pointerdown', e => { el.setPointerCapture(e.pointerId); at(e); });
  el.addEventListener('pointermove', e => { if (el.hasPointerCapture(e.pointerId)) at(e); });
}
dragArea($('#sv'), (x, y) => { hsv.s = x; hsv.v = 1 - y; fromHsv(); });
dragArea($('#hue'), (x, y) => { hsv.h = y * 360; fromHsv(); });
dragArea($('#alphaStrip'), x => fromHsv(Math.round(x * 255)));
new ResizeObserver(() => drawPicker()).observe($('#spectrum'));

$('#sliders').addEventListener('input', e => {
  const k = e.target.dataset.k, v = clamp(Math.round(+e.target.value) || 0, 0, +e.target.max), c = active();
  if (k === 'a') return fromHsv(v);
  if (k === 'h' || k === 's' || k === 'v') { hsv[k] = k === 'h' ? v : v / 100; return fromHsv(); }
  const ch = { r: c & 255, g: c >> 8 & 255, b: c >> 16 & 255 };
  ch[k] = v;
  setColor(C.rgba(ch.r, ch.g, ch.b, c >>> 24));
});
document.querySelector('.tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-mode]');
  if (!b) return;
  sliderMode = b.dataset.mode;
  document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
  buildSliders();
});
$('#hex').onchange = e => {
  const v = e.target.value.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(v)) setColor(C.rgba(...rgbOf(C.hexToU32('#' + v)), active() >>> 24));
  e.target.value = C.u32ToHex(active()).slice(1);
};
const editSwatch = which => { editing = which; setColor(active()); };
$('#fgSw').onclick = () => editSwatch('fg');
$('#bgSw').onclick = () => editSwatch('bg');
const swap = () => { [color, bg] = [bg, color]; setColor(active()); };
$('#swap').onclick = swap;

$('#palette').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'addColor') {
    const h = C.u32ToHex(active());
    if (doc.palette.includes(h)) return toast('Already in the palette');
    if (doc.palette.length >= 256) return toast('256 colors max');
    structural(() => { doc.palette.push(h); }, 'Add swatch');
  } else setColor(C.hexToU32(doc.palette[b.dataset.i]));
});
$('#palette').addEventListener('contextmenu', e => {
  const i = e.target.closest('[data-i]')?.dataset.i;
  e.preventDefault();
  if (i != null) structural(() => { doc.palette.splice(i, 1); }, 'Remove swatch');
});
$('#recent').addEventListener('click', e => { const c = e.target.closest('[data-c]')?.dataset.c; if (c) setColor(C.hexToU32(c)); });

// ---------- floating panels (drag, resize, snap, collapse, close) and layouts, all remembered ----------

const PANELS = ['tools', 'brush', 'color', 'layers', 'frames', 'preview', 'history'];
const PANEL_NAMES = { tools: 'Tools', brush: 'Options', color: 'Color', layers: 'Layers', frames: 'Timeline', preview: 'Preview', history: 'History' };
const narrow = matchMedia('(max-width: 759px), (orientation: portrait) and (max-width: 1099px)'); // docked, see CSS
const panelsEl = $('#panels'), GAP = 12;
const panel = id => $('#p-' + id);
const shown = el => !el.classList.contains('hidden');
// layout[id] = { x, y, w, h?, collapsed, hidden, W, H } for panels the user has touched; the rest follow the preset.
// W, H = workspace size when it was stored, so it can be re-anchored on another screen size.
let layout = {}, topZ = 1, ready = false;
try { layout = JSON.parse(localStorage.getItem('respite.panels')) || {}; } catch { /* private mode etc: defaults */ }
const saveLayout = () => { try { localStorage.setItem('respite.panels', JSON.stringify(layout)); } catch { /* not persisted, fine */ } };

// Preset layouts. y and h may be functions of the panel, evaluated in PANELS order once widths are set, so they use real heights.
const below = id => () => { const p = panel(id); return shown(p) ? p.offsetTop + p.offsetHeight + GAP : p.offsetTop; };
const toBottom = (H, min) => el => Math.max(min, H - el.offsetTop - GAP);
const shortTools = (H, k) => el => { const room = H - 320 * k; return el.offsetHeight > room ? Math.max(150, room) : undefined; }; // leave room for layers
const atBottom = H => el => H - el.offsetHeight - GAP;
const PRESETS = {
  Default: (W, H, k) => {
    const L = 248 * k, R = 290 * k; // left and right column widths
    return {
      tools: { x: GAP, y: GAP, w: L, h: shortTools(H, k) },
      brush: { x: GAP, y: below('tools'), w: L, collapsed: H < 700 * k && !narrow.matches }, // short screens: make room for layers
      color: { x: W - R - GAP, y: GAP, w: R },
      layers: { x: GAP, y: below('brush'), w: L, h: toBottom(H, 170) },
      frames: { x: L + 2 * GAP, y: atBottom(H), w: Math.max(300, W - L - R - 4 * GAP) },
      preview: { x: W - R - 2 * GAP - 170, y: GAP, w: 170, h: 190, hidden: W < 1440 && !narrow.matches }, // clear of the zoom bar
      history: { x: W - R - 2 * GAP - 200, y: 220, w: 200, h: 240, hidden: true },
    };
  },
  Drawing: (W, H, k) => ({
    ...PRESETS.Default(W, H, k),
    tools: { x: GAP, y: GAP, w: 248 * k }, brush: { x: GAP, y: below('tools'), w: 248 * k },
    layers: { x: GAP, y: GAP, w: 248 * k, h: 300, hidden: true }, frames: { x: 272 * k, y: atBottom(H), w: 500, hidden: true },
    preview: { x: W - 182, y: GAP, w: 170, h: 190, hidden: true },
  }),
  Animation: (W, H, k) => {
    const L = 248 * k, R = 290 * k, top = H - 210 * k - GAP;
    return {
      tools: { x: GAP, y: GAP, w: L, h: shortTools(H, k) }, brush: { x: GAP, y: below('tools'), w: L, collapsed: true },
      color: { x: W - R - GAP, y: GAP, w: R, h: Math.max(200, top - 230 - 2 * GAP), collapsed: top < 830 * k },
      layers: { x: GAP, y: below('brush'), w: L, h: toBottom(H, 170) },
      frames: { x: L + 2 * GAP, y: top, w: W - L - 3 * GAP, h: 210 * k },
      preview: { x: W - R - GAP, y: below('color'), w: R, h: el => clamp(top - el.offsetTop - GAP, 150, 320) },
      history: { x: W - R - 2 * GAP - 200, y: GAP, w: 200, h: 240, hidden: true },
    };
  },
  'Left-handed': (W, H, k) => Object.fromEntries(Object.entries(PRESETS.Default(W, H, k)).map(([id, p]) => [id, { ...p, x: W - p.x - p.w }])),
  Minimal: (W, H, k) => {
    const d = PRESETS.Default(W, H, k);
    for (const id of PANELS) d[id].hidden = id !== 'tools' && id !== 'color';
    return { ...d, tools: { x: GAP, y: GAP, w: 160 * k }, color: { ...d.color, collapsed: true } };
  },
  Everything: (W, H, k) => {
    const d = PRESETS.Default(W, H, k), R = 290 * k, x = W - R - 2 * GAP - 200 * k;
    return { ...d, brush: { ...d.brush, collapsed: true }, frames: { ...d.frames, w: Math.max(200, x - 248 * k - 3 * GAP) },
      preview: { x, y: GAP, w: 200 * k, h: 200, hidden: false }, history: { x, y: below('preview'), w: 200 * k, h: toBottom(H, 120), hidden: false } };
  },
};
const MINIS = { // thumbnails: [panel, x, y, w, h] on a 100x50 screen
  Default: [['tools', 2, 2, 18, 14], ['brush', 2, 18, 18, 4], ['layers', 2, 24, 18, 24], ['color', 78, 2, 20, 40], ['frames', 22, 37, 54, 11]],
  Drawing: [['tools', 2, 2, 18, 14], ['brush', 2, 18, 18, 18], ['color', 78, 2, 20, 40]],
  Animation: [['tools', 2, 2, 18, 12], ['layers', 2, 16, 18, 32], ['color', 78, 2, 20, 14], ['preview', 78, 18, 20, 16], ['frames', 22, 36, 76, 12]],
  'Left-handed': [['color', 2, 2, 20, 40], ['frames', 24, 37, 54, 11], ['tools', 80, 2, 18, 14], ['brush', 80, 18, 18, 4], ['layers', 80, 24, 18, 24]],
  Minimal: [['tools', 2, 2, 11, 20], ['color', 78, 2, 20, 4]],
  Everything: [['tools', 2, 2, 18, 14], ['brush', 2, 18, 18, 4], ['layers', 2, 24, 18, 24], ['color', 78, 2, 20, 40], ['preview', 63, 2, 13, 14], ['history', 63, 18, 13, 30], ['frames', 22, 37, 39, 11]],
};
const defaultLayout = () => (PRESETS[opt.preset] ?? PRESETS.Default)(panelsEl.clientWidth, panelsEl.clientHeight, opt.uiScale / 100);

function clampPanel(el) {
  if (narrow.matches) return;
  el.style.left = clamp(el.offsetLeft, 0, Math.max(0, panelsEl.clientWidth - el.offsetWidth)) + 'px';
  el.style.top = clamp(el.offsetTop, 0, Math.max(0, panelsEl.clientHeight - el.offsetHeight)) + 'px';
}

// Move a stored span to a workspace of another size: keep to the nearer edge, stretch what ran from edge to edge.
function anchor(pos, size, S0, S, stretch) {
  if (!S0 || S0 === S) return [pos, size];
  const d = S - S0, end = S0 - pos - size, middle = pos + size / 2;
  if (stretch && (size > S0 * 0.5 || (end <= 24 && size > S0 * 0.3))) return [pos, Math.max(150, size + d)];
  if (Math.abs(middle - S0 / 2) < S0 * 0.1) return [Math.round(S / 2 - size / 2), size];
  return [middle > S0 / 2 ? pos + d : pos, size];
}

function applyLayout() {
  const d = defaultLayout(), W = panelsEl.clientWidth, H = panelsEl.clientHeight;
  document.documentElement.style.setProperty('--dock', clamp(opt.dock, 15, 85) + '%');
  for (const id of PANELS) {
    const el = panel(id), s = { ...d[id], ...layout[id] };
    if (layout[id]?.x != null) {
      [s.x, s.w] = anchor(s.x, s.w, s.W, W, true);
      [s.y, s.h] = anchor(s.y, s.h ?? el.offsetHeight, s.H, H, layout[id].h != null).map((v, i) => i && layout[id].h == null ? undefined : v);
    }
    el.classList.toggle('collapsed', !!s.collapsed);
    el.classList.toggle('hidden', !!s.hidden);
    el.style.order = opt.dockOrder.indexOf(id);
    Object.assign(el.style, { left: s.x + 'px', width: s.w + 'px', height: typeof s.h === 'number' ? s.h + 'px' : '' });
    el.style.top = (typeof s.y === 'function' ? s.y(el) : s.y) + 'px';
    if (typeof s.h === 'function') { const h = s.h(el); el.style.height = h ? h + 'px' : ''; }
    fixMinHeight(el);
    if (id !== 'brush') clampPanel(el);
  }
  capOptions(); // may shrink it, so clamp after
  clampPanel(panel('brush'));
  syncToggles();
  placeZoombar();
}

// Docked panels have no meaningful position, so only their collapsed/hidden state is kept then.
function capture(el) {
  const state = { collapsed: el.classList.contains('collapsed'), hidden: !shown(el) }, old = layout[el.id.slice(2)];
  if (narrow.matches || !el.offsetWidth) return { ...old, ...state }; // not on screen: nothing to measure
  return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: parseFloat(el.style.height) || undefined, W: panelsEl.clientWidth, H: panelsEl.clientHeight, ...state };
}
function remember(...els) {
  for (const el of els) { layout[el.id.slice(2)] = capture(el); fixMinHeight(el); }
  saveLayout();
  syncToggles();
  placeZoombar();
  draw();
}

// Layers and Color keep their controls visible and scroll only the list, so they can't get shorter than the controls.
function fixMinHeight(el) {
  const list = el.querySelector('#layers, #palette');
  if (!list || el.classList.contains('collapsed') || !shown(el)) return;
  const pb = el.querySelector('.pb'), cs = getComputedStyle(pb), kids = [...pb.children], k = opt.uiScale / 100;
  const fixed = kids.reduce((sum, c) => sum + (c === list ? 44 * k : c.getBoundingClientRect().height), 0);
  el.style.minHeight = Math.ceil(el.querySelector('.ph').getBoundingClientRect().height + fixed
    + k * (parseFloat(cs.rowGap) * (kids.length - 1) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)) + 6) + 'px';
}

// Panels directly under el: same column, no big gaps in between.
const sameColumn = (p, el) => Math.min(p.offsetLeft + p.offsetWidth, el.offsetLeft + el.offsetWidth) - Math.max(p.offsetLeft, el.offsetLeft) >= Math.min(p.offsetWidth, el.offsetWidth) / 2;
const bottom = p => p.offsetTop + p.offsetHeight;
// Options changes height with the tool: let it use the room down to the next panel, then scroll.
function capOptions() {
  const el = panel('brush');
  el.style.maxHeight = '';
  if (!ready || narrow.matches || !shown(el)) return;
  const next = PANELS.map(panel).filter(p => p !== el && shown(p) && p.offsetTop > el.offsetTop + 60 && sameColumn(p, el)).map(p => p.offsetTop - GAP);
  el.style.maxHeight = Math.max(150, Math.min(panelsEl.clientHeight - GAP, ...next) - el.offsetTop) + 'px';
}

// Run fn, which may change el's height, then move the panels stacked under el so they neither overlap nor leave a hole.
// The last one of the stack gives or takes the height, and if that's not enough el itself has to scroll. Returns the panels that moved.
function reflow(el, fn) {
  if (!ready || narrow.matches || !shown(el)) { fn(); return []; }
  const end = bottom(el), stack = [], room = panelsEl.clientHeight - GAP;
  let edge = end;
  for (const p of PANELS.map(panel).filter(p => p !== el && shown(p) && p.offsetTop >= end - 4).sort((a, b) => a.offsetTop - b.offsetTop)) {
    if (!sameColumn(p, el) || p.offsetTop - edge > 30) continue;
    stack.push(p); edge = bottom(p);
  }
  el.style.maxHeight = '';
  fn();
  const d = bottom(el) - end, last = stack.at(-1);
  if (!last || !d) return [];
  const sized = last.style.height && !last.classList.contains('collapsed'), lastEnd = bottom(last);
  for (const p of stack) p.style.top = p.offsetTop + d + 'px';
  if (sized) last.style.height = Math.max(parseFloat(last.style.minHeight) || 90, (d > 0 ? Math.min(bottom(last), room) : lastEnd) - last.offsetTop) + 'px';
  const over = Math.min(bottom(last) - room, el.offsetHeight - 150);
  if (over > 0) {
    el.style.maxHeight = el.offsetHeight - over + 'px';
    for (const p of stack) p.style.top = p.offsetTop - over + 'px';
  }
  stack.forEach(clampPanel);
  return stack;
}

// Centre the zoom bar in the open space rather than on the screen, so side panels don't cover it.
function placeZoombar() {
  const { l, r, b } = freeRect(), bar = $('#selbar').style;
  bar.left = (l + r) / 2 + 'px'; bar.top = b - 14 + 'px';
  $('#zoombar').style.left = narrow.matches ? '' : (l + r) / 2 + 'px';
}

const syncToggles = () => document.querySelectorAll('[data-toggle]').forEach(b => b.classList.toggle('on', shown(panel(b.dataset.toggle))));

// Snapping: where the start / end of a dragged span wants to land, against the workspace and every other panel.
function snapLines(el, axis) {
  const [pos, size] = axis === 'x' ? ['offsetLeft', 'offsetWidth'] : ['offsetTop', 'offsetHeight'], S = axis === 'x' ? panelsEl.clientWidth : panelsEl.clientHeight;
  const starts = [0, GAP], ends = [S, S - GAP];
  for (const p of PANELS.map(panel)) if (p !== el && shown(p)) {
    const a = p[pos], b = a + p[size];
    starts.push(a, b + GAP); ends.push(b, a - GAP);
  }
  return { starts, ends };
}
const nearest = (v, lines) => lines.reduce((best, l) => Math.abs(l - v) < Math.abs(best) ? l - v : best, 11);
function snapMove(v, size, { starts, ends }) {
  const a = nearest(v, starts), b = nearest(v + size, ends), d = Math.abs(a) <= Math.abs(b) ? a : b;
  return opt.snap && Math.abs(d) <= 10 ? v + d : v;
}
const snapEnd = (v, { ends }) => { const d = nearest(v, ends); return opt.snap && Math.abs(d) <= 10 ? v + d : v; };

function setPanel(id, on) {
  const el = panel(id);
  if (on && !narrow.matches && layout[id]?.x == null && !shown(el)) { // first time out: use the preset's spot
    const s = defaultLayout()[id];
    layout[id] = { hidden: false, collapsed: !!s.collapsed };
    applyLayout();
  }
  el.classList.toggle('hidden', !on);
  el.style.zIndex = ++topZ;
  fixMinHeight(el);
  clampPanel(el);
  remember(el);
  capOptions();
  if (on && id === 'history') renderHistory();
}

for (const id of PANELS) {
  const el = panel(id), ph = el.querySelector('.ph'), grip = el.querySelector('.grip');
  let drag = null, resize = null;
  el.addEventListener('pointerdown', () => { el.style.zIndex = ++topZ; }, true);

  ph.addEventListener('pointerdown', e => {
    if (narrow.matches || opt.layLock || e.target.closest('button')) return;
    ph.setPointerCapture(e.pointerId);
    drag = { dx: e.clientX - el.offsetLeft, dy: e.clientY - el.offsetTop, x: snapLines(el, 'x'), y: snapLines(el, 'y'), moved: false };
  });
  ph.addEventListener('pointermove', e => {
    if (!drag) return;
    drag.moved = true;
    el.style.left = snapMove(e.clientX - drag.dx, el.offsetWidth, drag.x) + 'px';
    el.style.top = snapMove(e.clientY - drag.dy, el.offsetHeight, drag.y) + 'px';
    clampPanel(el);
  });
  const endDrag = () => { if (drag?.moved) { remember(el); capOptions(); } drag = null; };
  ph.addEventListener('pointerup', endDrag);
  ph.addEventListener('pointercancel', endDrag);
  ph.addEventListener('dblclick', e => { if (!e.target.closest('button')) toggleCollapse(); });

  grip.addEventListener('pointerdown', e => {
    grip.setPointerCapture(e.pointerId);
    resize = { x: e.clientX, y: e.clientY, w: el.offsetWidth, h: el.offsetHeight, sx: snapLines(el, 'x'), sy: snapLines(el, 'y') };
  });
  grip.addEventListener('pointermove', e => {
    if (!resize) return;
    const x = el.offsetLeft, y = el.offsetTop;
    el.style.width = clamp(snapEnd(x + resize.w + e.clientX - resize.x, resize.sx) - x, 150, panelsEl.clientWidth - x) + 'px';
    el.style.height = clamp(snapEnd(y + resize.h + e.clientY - resize.y, resize.sy) - y, 90, panelsEl.clientHeight - y) + 'px';
    if (id === 'preview') draw();
  });
  const endResize = () => { if (resize) { resize = null; remember(el); capOptions(); } };
  grip.addEventListener('pointerup', endResize);
  grip.addEventListener('pointercancel', endResize);

  const toggleCollapse = () => {
    const moved = reflow(el, () => { el.classList.toggle('collapsed'); fixMinHeight(el); });
    clampPanel(el);
    remember(el, ...moved);
    capOptions();
  };
  el.querySelector('.min').onclick = toggleCollapse;
  el.querySelector('.close').onclick = () => { setPanel(id, false); if (narrow.matches) toast('Bring it back from the Panels menu'); };
}

$('#toggles').addEventListener('click', e => {
  const id = e.target.closest('[data-toggle]')?.dataset.toggle;
  if (!id) return;
  if (document.body.classList.contains('focus')) { setFocus(false); return setPanel(id, true); }
  setPanel(id, !shown(panel(id)));
});

function setFocus(on) {
  document.body.classList.toggle('focus', on);
  $('#focusBtn').classList.toggle('on', on);
  if (on) toast('Focus mode: tap the button again to bring panels back');
  requestAnimationFrame(() => { placeZoombar(); if (narrow.matches) fit(); else draw(); });
}

// Docked: drag the divider to share the screen between canvas and panels.
$('#dockGrip').addEventListener('pointerdown', e => e.currentTarget.setPointerCapture(e.pointerId));
$('#dockGrip').addEventListener('pointermove', e => {
  if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
  const r = $('#work').getBoundingClientRect();
  opt.dock = Math.round(clamp((r.bottom - e.clientY) / r.height * 100, 15, 85));
  document.documentElement.style.setProperty('--dock', opt.dock + '%');
});
$('#dockGrip').addEventListener('lostpointercapture', () => { saveOpt(); fit(); });

// Panel look and behavior options that aren't just read when needed.
function syncLayoutOpts() {
  const st = document.documentElement.style;
  st.setProperty('--ui', opt.uiScale / 100); st.setProperty('--po', opt.panelOpacity / 100);
  document.body.classList.toggle('locked', opt.layLock);
}
function rescale(from) {
  const k = opt.uiScale / from;
  for (const s of Object.values(layout)) { if (s.w) s.w = Math.round(s.w * k); if (s.h) s.h = Math.round(s.h * k); }
  saveLayout(); applyLayout();
}

const COLORS = { tools: '--pink', brush: '--lime', color: '--cyan', layers: '--yellow', frames: '--orange', preview: '--violet', history: '--cream' };
const mini = rects => `<svg class="mini" viewBox="0 0 100 50" preserveAspectRatio="none">${rects.map(([id, x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.5" fill="var(${COLORS[id]})"/>`).join('')}</svg>`;
const miniOf = L => mini(PANELS.filter(id => L[id]?.W && !L[id].hidden).map(id => { const s = L[id]; return [id, s.x / s.W * 100, s.y / s.H * 50, s.w / s.W * 100, s.collapsed ? 4 : (s.h || 200) / s.H * 50].map(v => typeof v === 'number' ? +v.toFixed(1) : v); }));

function renderLayouts() {
  $('#layPresets').innerHTML = Object.keys(PRESETS).map(n => `<button data-preset="${n}" class="${n === opt.preset && !Object.keys(layout).length ? 'on' : ''}">${mini(MINIS[n])}${n}</button>`).join('');
  const names = Object.keys(opt.layouts);
  $('#laySaved').innerHTML = names.length ? names.map(n => `<div class="laySlot" data-lay="${esc(n)}"><button data-act="load">${miniOf(opt.layouts[n].panels)}${esc(n)}</button>
    <div class="row"><button data-act="update" title="Overwrite with the current layout">${icon('save')}</button><button data-act="del" title="Delete">${icon('trash')}</button></div></div>`).join('')
    : '<div class="hint" style="grid-column: 1 / -1">Arrange the panels how you like, then save them here.</div>';
  const order = narrow.matches ? opt.dockOrder : PANELS;
  $('#layPanels').innerHTML = order.map(id => `<div data-p="${id}"><label><input type="checkbox" ${shown(panel(id)) ? 'checked' : ''}> ${PANEL_NAMES[id]}</label>`
    + (narrow.matches ? `<button data-move="-1" title="Move up">${icon('up')}</button><button data-move="1" title="Move down">${icon('down')}</button>` : '') + '</div>').join('');
}
function loadLayout(preset, panels = {}) {
  opt.preset = preset;
  layout = structuredClone(panels);
  saveOpt(); saveLayout();
  if (document.body.classList.contains('focus')) setFocus(false);
  applyLayout(); fit(); renderHistory(); renderLayouts();
}
const storeLayout = name => {
  opt.layouts[name] = { preset: opt.preset, panels: Object.fromEntries(PANELS.map(id => [id, capture(panel(id))])) };
  saveOpt(); renderLayouts();
};
$('#layPresets').addEventListener('click', e => { const n = e.target.closest('[data-preset]')?.dataset.preset; if (n) loadLayout(n); });
$('#laySaved').addEventListener('click', async e => {
  const act = e.target.closest('[data-act]')?.dataset.act, n = e.target.closest('[data-lay]')?.dataset.lay;
  if (!act) return;
  if (act === 'load') loadLayout(opt.layouts[n].preset, opt.layouts[n].panels);
  else if (act === 'update') { storeLayout(n); toast(`Updated ${n}`); }
  else if (await ask(`Delete the layout "${n}"?`, null) !== null) { delete opt.layouts[n]; saveOpt(); renderLayouts(); }
});
$('#layPanels').addEventListener('click', e => {
  const id = e.target.closest('[data-p]')?.dataset.p, d = +e.target.closest('[data-move]')?.dataset.move;
  if (!id || !d) return;
  const o = opt.dockOrder, i = o.indexOf(id);
  if (!o[i + d]) return;
  [o[i], o[i + d]] = [o[i + d], o[i]];
  saveOpt(); applyLayout(); renderLayouts();
});
$('#layPanels').addEventListener('change', e => setPanel(e.target.closest('[data-p]').dataset.p, e.target.checked));

// Rotating between docked (portrait) and floating (landscape): positions computed for one are wrong for the other.
narrow.addEventListener('change', () => { if (ready) { applyLayout(); fit(); } });
// Rotation, split screen, desktop window: re-anchor. While typing it's the soft keyboard, so only keep panels reachable until it's gone.
const typing = () => document.activeElement?.matches('input:not([type=range]):not([type=checkbox]), textarea');
let wsize = '', stale = false;
new ResizeObserver(() => {
  const s = panelsEl.clientWidth + 'x' + panelsEl.clientHeight;
  if (!ready || s === wsize || !panelsEl.clientWidth) return;
  wsize = s;
  if (typing()) { stale = true; PANELS.map(panel).forEach(clampPanel); } else applyLayout();
}).observe(panelsEl);
document.addEventListener('focusout', () => { if (stale) setTimeout(() => { if (!typing()) { stale = false; applyLayout(); } }, 350); });

// ---------- document changes ----------

let saveTimer, dims = '';
function changed() {
  renderPanels();
  if (dims !== doc.w + 'x' + doc.h) { dims = doc.w + 'x' + doc.h; fit(); } else draw();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 500);
}

function clampSel() {
  frame = clamp(frame, 0, doc.frames.length - 1);
  layer = clamp(layer, 0, doc.layers.length - 1);
  if (sel && (sel.x + sel.w > doc.w || sel.y + sel.h > doc.h)) sel = C.maskSel(C.selMask(sel, doc.w, doc.h), doc.w, doc.h); // undo can shrink the canvas
}

let doing = 'Edit'; // what the user is up to, for the history list: the running action or tool

// Any edit that changes doc shape: snapshot so it can be undone. fn returning false = no-op.
function structural(fn, label = doing) {
  const before = C.cloneDoc(doc);
  if (fn() === false) return;
  hist.push({ before, after: C.cloneDoc(doc), label });
  clampSel(); changed();
}

// Step n places through history (negative = undo), then show the frame and layer that changed.
function travel(n) {
  stopPlay();
  bend = null;
  let e, moved = false;
  for (; n; n -= Math.sign(n)) {
    e = n < 0 ? hist.undo(doc) : hist.redo(doc);
    if (!e) break;
    moved = true;
    if ('f' in e) { frame = e.f; layer = e.l; }
    if ('s0' in e) sel = n < 0 ? e.s0 : e.s1; // moves and transforms carry the selection along
  }
  if (moved) { clampSel(); changed(); }
}
const undo = () => travel(-1), redo = () => travel(1);

// Record a cel edit for undo if anything actually changed. extra: { label, s0, s1 } (s0/s1 = selection before/after).
function commitCel(cel, before, extra) {
  const after = cel.slice();
  if (after.some((v, i) => v !== before[i])) { hist.push({ f: frame, l: layer, before, after, label: doing, ...extra }); changed(); return true; }
  draw();
  return false;
}

const cel = () => doc.frames[frame][layer];
// Guard for anything that paints on the current layer.
function editable() {
  if (doc.layers[layer].locked) { toast('Layer is locked'); return false; }
  return true;
}

// ---------- canvas input ----------

function screenPt(e) {
  const r = view.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function docPt(e) {
  const p = screenPt(e);
  return { x: Math.floor((p.x - panX) / zoom), y: Math.floor((p.y - panY) / zoom) };
}
// In tile mode the neighbouring copies are live: points map back onto the real canvas.
const wrapPt = p => opt.tile ? { x: mod(p.x, doc.w), y: mod(p.y, doc.h) } : p;

const pointers = new Map();
let stroke = null, pinch = null, pan = null, hover = null, spaceDown = false;
let tap = null; // multi-finger tap: 2 = undo, 3 = redo

function pick(p) {
  if (p.x < 0 || p.y < 0 || p.x >= doc.w || p.y >= doc.h) return;
  const c = C.composite(doc, frame)[p.y * doc.w + p.x];
  if (c >>> 24) setColor(c);
}

const mirrors = (x, y) => {
  const pts = [[x, y]];
  if (opt.mirrorX) pts.push([doc.w - 1 - x, y]);
  if (opt.mirrorY) for (const [a, b] of [...pts]) pts.push([a, doc.h - 1 - b]);
  return pts;
};

// One brush placement (and its mirror images). Pen pressure (0..1) is shaped by the user's curve;
// mouse, fingers and passive styluses count as full pressure.
function plot(x, y, e) {
  const pr = e?.pointerType === 'pen' && stroke.pressure ? Math.pow(clamp(e.pressure, 0, 1), opt.gamma) : 1;
  const sz = opt.dyn.includes('size') ? Math.max(1, Math.round(stroke.size * pr)) : stroke.size;
  const a = Math.round((color >>> 24) * (opt.dyn.includes('alpha') ? pr : 1));
  stroke.paint = C.withAlpha(color, a);
  for (const [px, py] of mirrors(x, y)) stroke.s.dab(px, py, sz, stroke.paint, stroke.erase, stroke.o);
}

// Pixel-perfect: drop the corner pixel of every L-shaped step, so 1px lines stay 1px wide.
function ppPlot(x, y, e) {
  const t = stroke.path, last = t.at(-1);
  if (last && last.x === x && last.y === y) return;
  t.push({ x, y });
  plot(x, y, e);
  if (t.length < 3) return;
  const [a, b, c] = t.slice(-3);
  if (Math.abs(a.x - c.x) === 1 && Math.abs(a.y - c.y) === 1 && (b.x === a.x || b.y === a.y)) {
    for (const [mx, my] of mirrors(b.x, b.y)) { const q = wrapPt({ x: mx, y: my }); stroke.s.undab(q.x, q.y); }
    t.splice(-2, 1);
  }
}

const sprayR = () => Math.max(2, opt.size);
function spray(p, e) {
  const r = sprayR();
  for (let i = 0; i < opt.density; i++) {
    const ang = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * r;
    plot(Math.round(p.x + Math.cos(ang) * d), Math.round(p.y + Math.sin(ang) * d), e);
  }
}

// Ink for the special brushes: returns what to paint over `before` at x,y, or null to leave it.
function inkFor(t) {
  if (t === 'dither') return (x, y) => C.dithered(x, y, opt.dither) ? stroke.paint : opt.ditherBg ? bg : null;
  if (t === 'recolor') return (x, y, b) => b >>> 24 && C.near(C.withAlpha(b, 255), C.withAlpha(bg, 255), opt.tol) ? C.withAlpha(color, b >>> 24) : null;
  if (t === 'clone') {
    const { x: dx, y: dy } = cloneOff, from = doc.frames[cloneSrc.f]?.[cloneSrc.l] ?? cel(), src = from.slice(); // as it was when the stroke began
    return (x, y) => { const sx = x - dx, sy = y - dy; return sx < 0 || sy < 0 || sx >= doc.w || sy >= doc.h ? null : src[sy * doc.w + sx] || null; };
  }
  if (t === 'shade') {
    const pal = doc.palette, dir = +opt.shadeDir;
    return (x, y, b) => {
      if (!(b >>> 24)) return null;
      const i = pal.indexOf(C.u32ToHex(b)), j = clamp(i + dir, 0, pal.length - 1);
      return i < 0 || i === j ? null : C.withAlpha(C.hexToU32(pal[j]), b >>> 24);
    };
  }
  return null;
}

// Shift: lines snap to 45°, boxes become squares.
function constrain(a, b, t) {
  const dx = b.x - a.x, dy = b.y - a.y, m = Math.max(Math.abs(dx), Math.abs(dy));
  if (t === 'line') {
    const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    return { x: a.x + Math.round(Math.cos(ang)) * m, y: a.y + Math.round(Math.sin(ang)) * m };
  }
  return { x: a.x + Math.sign(dx || 1) * m, y: a.y + Math.sign(dy || 1) * m };
}

// Drag-out tools that redraw from scratch on every move.
const DRAGGED = {
  line: (a, b, f) => C.line(a.x, a.y, b.x, b.y, f),
  curve: (a, b, f) => C.line(a.x, a.y, b.x, b.y, f), // the second drag bends it, see `bend`
  rect: (a, b, f, fill) => C.rect(a.x, a.y, b.x, b.y, f, fill),
  ellipse: (a, b, f, fill) => C.ellipse(a.x, a.y, b.x, b.y, f, fill),
  shape: (a, b, f, fill) => C.shape(opt.shapeName, a.x, a.y, b.x, b.y, f, fill),
};
function drawDragged(a, b) {
  const st = stroke, boxy = tool !== 'line' && tool !== 'curve', dab = (x, y) => plot(x, y, null);
  st.s.reset();
  DRAGGED[tool](a, b, dab, boxy && opt.fillMode === 'fill');
  if (!boxy || opt.fillMode !== 'both') return;
  const done = st.s.mask.slice(), o = { wrap: opt.tile, ink: (x, y) => done[y * doc.w + x] ? null : bg }; // BG goes inside, never over the outline
  DRAGGED[tool](a, b, (x, y) => { for (const [px, py] of mirrors(x, y)) st.s.dab(px, py, 1, bg, false, o); }, true);
}
let bend = null; // the straight line just drawn with the curve tool, waiting to be bent: { a, b, entry }
let cloneSrc = null, cloneOff = null; // clone stamp: { x, y, f, l } to copy from, and how far the copy is from it

// The selection a rectangle / ellipse select drag stands for.
function draggedSel({ select, start: a, cur: b }) {
  if (select === 'select') return C.rectFrom(a.x, a.y, b.x, b.y, doc.w, doc.h);
  const m = new Uint8Array(doc.w * doc.h);
  C.ellipse(a.x, a.y, b.x, b.y, (x, y) => { if (x >= 0 && y >= 0 && x < doc.w && y < doc.h) m[y * doc.w + x] = 1; }, true);
  return C.maskSel(m, doc.w, doc.h);
}

// ---------- move tool: drag, stretch and rotate ----------

// The pixels being transformed, as first picked up. While nothing else happens in between, every further drag starts again
// from these, so repeated stretching and turning doesn't wear them down, and what's underneath comes back.
let lift = null; // { src, s0, m, entry, sel, f, l }
const liftOK = () => lift && lift.entry === hist.undos.at(-1) && lift.sel === sel && lift.f === frame && lift.l === layer;
const apply = (m, x, y) => ({ x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] });
const invert = m => {
  const d = m[0] * m[3] - m[1] * m[2];
  return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d];
};
const docF = e => { const p = screenPt(e); return { x: (p.x - panX) / zoom, y: (p.y - panY) / zoom }; };

// On-screen handles around the (possibly already transformed) selection. u, v = position in its box, 0..1.
function handles() {
  const { s0: s, m } = liftOK() && lift.s0 ? lift : { s0: sel, m: C.IDENT };
  const at = (u, v) => { const p = apply(m, s.x + u * s.w, s.y + v * s.h); return { u, v, x: panX + p.x * zoom, y: panY + p.y * zoom }; };
  const list = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]].map(([u, v]) => at(u, v));
  const c = at(0.5, 0.5), t = list[1], d = Math.hypot(t.x - c.x, t.y - c.y) || 1;
  return { list, c, knob: { rot: true, x: t.x + (t.x - c.x) / d * 30, y: t.y + (t.y - c.y) / d * 30 }, top: t };
}
function drawHandles() {
  const { list, knob, top } = handles();
  ctx.save();
  ctx.lineWidth = 2; ctx.strokeStyle = '#ff5fa2';
  ctx.beginPath(); list.filter((_, i) => !(i % 2)).forEach((h, i) => ctx[i ? 'lineTo' : 'moveTo'](h.x, h.y)); ctx.closePath();
  ctx.moveTo(top.x, top.y); ctx.lineTo(knob.x, knob.y); ctx.stroke();
  ctx.strokeStyle = '#0d0b12';
  for (const h of list) { ctx.fillStyle = '#fff4dc'; ctx.fillRect(h.x - 5, h.y - 5, 10, 10); ctx.strokeRect(h.x - 5, h.y - 5, 10, 10); }
  ctx.beginPath(); ctx.arc(knob.x, knob.y, 7, 0, 7); ctx.fillStyle = '#b8f35b'; ctx.fill(); ctx.stroke();
  ctx.restore();
}
function handleAt(e) {
  const p = screenPt(e), reach = e.pointerType === 'touch' ? 22 : 12, { list, c, knob } = handles();
  const near = [knob, ...list].map(h => ({ h, d: Math.hypot(h.x - p.x, h.y - p.y) })).sort((a, b) => a.d - b.d)[0];
  // on a tiny selection the handles would cover everything: the middle always drags
  return near.d <= reach && near.d < Math.hypot(c.x - p.x, c.y - p.y) ? near.h : null;
}
function beginMove(e, raw) {
  const L = liftOK() ? lift : { src: cel().slice(), s0: sel, m: C.IDENT };
  stroke = { move: true, cel: cel(), before: cel().slice(), sel0: sel, start: raw, from: docF(e), hit: sel && handleAt(e), L, m: L.m };
}
function moveBy(e, raw) {
  const st = stroke, { L, hit } = st, s = L.s0, p = docF(e);
  if (!hit) st.m = C.mul([1, 0, 0, 1, raw.x - st.start.x, raw.y - st.start.y], L.m);
  else if (hit.rot) {
    const c = apply(L.m, s.x + s.w / 2, s.y + s.h / 2), now = Math.atan2(L.m[1], L.m[0]) * 180 / Math.PI;
    let deg = (Math.atan2(p.y - c.y, p.x - c.x) - Math.atan2(st.from.y - c.y, st.from.x - c.x)) * 180 / Math.PI;
    if (e.shiftKey || opt.keepAspect) deg = Math.round((now + deg) / 15) * 15 - now;
    st.m = C.mul(C.matAbout(c.x, c.y, deg), L.m);
  } else {
    // work in the box's own space: scale about the opposite side so the dragged one follows the pointer
    const q = apply(invert(L.m), Math.round(p.x), Math.round(p.y)), ax = s.x + (1 - hit.u) * s.w, ay = s.y + (1 - hit.v) * s.h;
    const k = (v, a, u, n) => { if (u === 0.5) return 1; const r = (v - a) / ((2 * u - 1) * n); return Math.sign(r || 1) * Math.max(Math.abs(r), 1 / n); };
    let kx = k(q.x, ax, hit.u, s.w), ky = k(q.y, ay, hit.v, s.h);
    if ((e.shiftKey || opt.keepAspect) && hit.u !== 0.5 && hit.v !== 0.5) { const b = Math.max(Math.abs(kx), Math.abs(ky)); kx = Math.sign(kx) * b; ky = Math.sign(ky) * b; }
    st.m = C.mul(L.m, [kx, 0, 0, ky, ax - kx * ax, ay - ky * ay]);
  }
  const ns = C.xform(L.src, doc.w, doc.h, s, st.m, st.cel);
  if (s) sel = ns;
}
function endMove(st) {
  const label = !st.hit ? 'Move' : st.hit.rot ? 'Rotate' : 'Stretch';
  if (commitCel(st.cel, st.before, { label, s0: st.sel0, s1: sel })) lift = st.L.s0 && !sel ? null : { ...st.L, m: st.m, entry: hist.undos.at(-1), sel, f: frame, l: layer };
}

const FONTS = [['Silkscreen', 'Silkscreen (8 px pixel font)'], ['Pixelify Sans', 'Pixelify Sans'], ['sans-serif', 'Sans'], ['serif', 'Serif'], ['monospace', 'Mono']];
let lastText = { t: 'Text', f: 'Silkscreen', s: 8, b: false, i: false, aa: false };
async function typeText(p) {
  const c = cel(), before = c.slice(), cv = document.createElement('canvas');
  cv.width = doc.w; cv.height = doc.h;
  const x = cv.getContext('2d', { willReadFrequently: true });
  const L = lastText, run = v => {
    x.clearRect(0, 0, doc.w, doc.h);
    x.font = `${v.i ? 'italic ' : ''}${v.b ? 700 : 400} ${clamp(v.s, 4, 256)}px "${v.f}"`.replace(/"(sans-serif|serif|monospace)"/, '$1');
    x.textBaseline = 'top';
    v.t.split('\n').forEach((line, i) => x.fillText(line, p.x, p.y + i * Math.round(v.s * 1.1)));
    const d = x.getImageData(0, 0, doc.w, doc.h).data;
    for (let i = 0; i < c.length; i++) {
      const a = v.aa ? d[i * 4 + 3] / 255 : d[i * 4 + 3] >= 128 ? 1 : 0;
      c[i] = a && C.inRect(sel, i % doc.w, (i / doc.w) | 0) ? C.over(before[i], C.withAlpha(color, Math.round((color >>> 24) * a))) : before[i];
    }
    draw();
  };
  const v = await form('Text', [{ k: 't', label: 'Text', type: 'text', value: L.t }, { k: 'f', label: 'Font', type: 'select', options: FONTS, value: L.f },
    { k: 's', label: 'Size', type: 'range', min: 4, max: 96, value: L.s }, { k: 'b', label: 'Bold', type: 'check', value: L.b }, { k: 'i', label: 'Italic', type: 'check', value: L.i },
    { k: 'aa', label: 'Smooth edges', type: 'check', value: L.aa }], run);
  if (!v) { c.set(before); return draw(); }
  lastText = v;
  run(v);
  if (commitCel(c, before, { label: 'Text' })) { pushRecent(color); renderPalette(); }
}

function beginStroke(e) {
  stopPlay();
  doing = TOOLS.find(t => t[0] === tool)[2];
  const raw = docPt(e), p = wrapPt(raw);
  // button 2 = stylus side button / right mouse, Alt = desktop: eyedropper while held
  if (tool === 'picker' || e.button === 2 || (e.altKey && tool !== 'clone' && !SELECTY.includes(tool))) { stroke = { pick: true }; return pick(p); }
  const mode = e.shiftKey ? 'add' : e.altKey ? 'subtract' : opt.selMode;
  if (tool === 'movesel') { stroke = sel ? { outline: true, start: raw, r: sel } : { blocked: true }; if (!sel) toast('Nothing selected'); return; }
  if (tool === 'select' || tool === 'selellipse' || tool === 'lasso') { stroke = { select: tool, start: raw, cur: null, pts: [raw], moved: false, mode }; return draw(); }
  if (tool === 'wand') {
    stroke = { blocked: true };
    if (p.x < 0 || p.y < 0 || p.x >= doc.w || p.y >= doc.h) return;
    sel = C.combineSel(sel, C.maskSel(C.wand(cel(), doc.w, doc.h, p.x, p.y, opt.tol, opt.contiguous), doc.w, doc.h), mode, doc.w, doc.h);
    return draw();
  }
  if (tool === 'clone' && (e.altKey || !cloneSrc)) {
    stroke = { blocked: true };
    cloneSrc = { ...p, f: frame, l: layer }; cloneOff = null;
    toast('Source set: now paint');
    return draw();
  }
  if (!editable()) { stroke = { blocked: true }; return; }
  if (tool === 'text') { stroke = { blocked: true, text: raw }; return; } // opens on release, so a pinch doesn't trigger it
  if (tool === 'clone') cloneOff ??= { x: p.x - cloneSrc.x, y: p.y - cloneSrc.y };
  const c = cel();
  if (tool === 'move') return beginMove(e, raw);
  const bending = tool === 'curve' && bend && bend.entry === hist.undos.at(-1) && bend.entry.f === frame && bend.entry.l === layer ? bend : null;
  if (bending) c.set(bending.entry.before); // take the straight line back off, the curve replaces it
  const s = new C.Stroke(c, doc.w, doc.h, sel);
  // button 5 = the eraser end of a stylus
  const erase = tool === 'eraser' || e.button === 5;
  stroke = {
    bending, s, start: raw, last: raw, erase, size: tool === 'spray' ? 1 : opt.size, path: [], paint: color,
    pp: opt.pp && opt.size === 1 && ['pencil', 'eraser', 'shade'].includes(tool),
    pressure: ['pencil', 'eraser', 'spray', 'dither'].includes(tool) && opt.dyn !== 'off',
    o: { round: opt.shape === 'round', wrap: opt.tile, ink: erase ? null : inkFor(tool) },
  };
  if (tool === 'fill') {
    if (p.x >= 0 && p.y >= 0 && p.x < doc.w && p.y < doc.h)
      for (const [mx, my] of mirrors(p.x, p.y)) C.fill(c, doc.w, doc.h, mx, my, erase ? 0 : color, sel, opt.tol, opt.contiguous);
    return endStroke();
  }
  if (tool === 'gradient') return;
  if (tool === 'spray') { spray(raw, e); stroke.timer = setInterval(() => { spray(stroke.last, null); draw(); }, 60); return draw(); }
  if (bending) { c.set(bending.entry.after); return draw(); } // unchanged until the drag moves
  stroke.pp ? ppPlot(raw.x, raw.y, e) : plot(raw.x, raw.y, e);
  draw();
}

function moveStroke(e) {
  const raw = docPt(e);
  if (stroke.blocked) return;
  if (stroke.pick) return pick(wrapPt(raw));
  if (stroke.select) {
    stroke.moved ||= raw.x !== stroke.start.x || raw.y !== stroke.start.y;
    const l = stroke.pts.at(-1);
    if (stroke.select === 'lasso' && (l.x !== raw.x || l.y !== raw.y)) stroke.pts.push(raw);
    stroke.cur = raw;
    return draw();
  }
  if (stroke.outline) { sel = C.moveSel(stroke.r, raw.x - stroke.start.x, raw.y - stroke.start.y, doc.w, doc.h) ?? sel; return draw(); }
  if (stroke.move) { moveBy(e, raw); return draw(); }
  if (stroke.bending) {
    if (!stroke.bent && raw.x === stroke.start.x && raw.y === stroke.start.y) return;
    stroke.bent = true;
    stroke.s.reset();
    C.curve(stroke.bending.a, stroke.bending.b, raw, (x, y) => plot(x, y, null));
    return draw();
  }
  if (tool === 'gradient') {
    stroke.s.reset();
    const a = wrapPt(stroke.start);
    C.gradient(stroke.s.cel, stroke.s.before, doc.w, doc.h, a.x, a.y, raw.x - stroke.start.x + a.x, raw.y - stroke.start.y + a.y, color, bg,
      { type: opt.gradShape, dither: opt.gradType === 'dither', clip: sel });
    return draw();
  }
  if (DRAGGED[tool]) {
    stroke.end = e.shiftKey ? constrain(stroke.start, raw, tool === 'curve' ? 'line' : tool) : raw;
    drawDragged(stroke.start, stroke.end);
  } else if (tool === 'spray') {
    spray(raw, e);
  } else {
    C.line(stroke.last.x, stroke.last.y, raw.x, raw.y, (x, y) => stroke.pp ? ppPlot(x, y, e) : plot(x, y, e));
  }
  stroke.last = raw;
  draw();
}

function endStroke() {
  const st = stroke;
  stroke = null;
  if (st?.text) typeText(st.text);
  if (!st || st.blocked || st.pick || st.outline) return draw();
  clearInterval(st.timer);
  if (st.move) return endMove(st);
  if (st.bending) {
    bend = null;
    if (!st.bent) return draw();
    hist.undos.pop(); // line + bend = one step
  }
  if (st.select) {
    if (!st.moved) { if (st.mode === 'replace') sel = null; } // a tap with a select tool deselects
    else {
      const b = st.select === 'lasso' ? C.maskSel(C.polygonMask(st.pts, doc.w, doc.h), doc.w, doc.h)
        : draggedSel(st);
      sel = C.combineSel(sel, b, st.mode, doc.w, doc.h);
    }
    return draw();
  }
  if (!commitCel(st.s.cel, st.s.before)) return;
  if (tool === 'curve' && !st.bending && st.end) bend = { a: st.start, b: st.end, entry: hist.undos.at(-1) };
  if (!st.erase && tool !== 'shade' && tool !== 'clone') { pushRecent(color); renderPalette(); }
}

function cancelStroke() {
  clearInterval(stroke?.timer);
  stroke?.s?.reset();
  if (stroke?.bending) { stroke.s.cel.set(stroke.bending.entry.after); }
  if (stroke?.move) { stroke.cel.set(stroke.before); sel = stroke.sel0; }
  if (stroke?.outline) sel = stroke.r;
  stroke = null;
  draw();
}

const mid = (a, b) => { const p = screenPt(a), q = screenPt(b); return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; };
const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;

view.addEventListener('pointerdown', e => {
  // Palm rejection: touches are ignored while the pen is down, and the pen pre-empts any fingers.
  if (e.pointerType === 'touch' && [...pointers.values()].some(p => p.pointerType === 'pen')) return;
  if (e.pointerType === 'pen') { cancelStroke(); pinch = pan = tap = null; pointers.clear(); }
  view.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, e);
  if (e.pointerType === 'touch') {
    if (pointers.size === 1) tap = { t: e.timeStamp, n: 1, start: new Map() };
    if (tap) { tap.n = Math.max(tap.n, pointers.size); tap.start.set(e.pointerId, screenPt(e)); }
  }
  if (pointers.size === 2) {
    // second finger: the first finger's stroke was really the start of a pinch
    cancelStroke(); pan = null;
    const [a, b] = pointers.values(), c = mid(a, b);
    pinch = { d: dist(a, b), zoom, px: (c.x - panX) / zoom, py: (c.y - panY) / zoom };
    return;
  }
  if (pointers.size > 2) return;
  // Fingers (and passive styluses, which report as touch) draw unless the user turned that off.
  if (tool === 'hand' || spaceDown || e.button === 1 || (!opt.fingers && e.pointerType === 'touch')) {
    const p = screenPt(e);
    pan = { x: p.x - panX, y: p.y - panY };
    return;
  }
  if (e.button === 0 || e.button === 2 || e.button === 5) beginStroke(e);
});

view.addEventListener('pointermove', e => {
  if (e.pointerType !== 'touch') { hover = docPt(e); draw(); }
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, e);
  const t0 = tap?.start.get(e.pointerId);
  if (t0) { const q = screenPt(e); if (Math.hypot(q.x - t0.x, q.y - t0.y) > 12) tap = null; }
  if (pinch) {
    const [a, b] = pointers.values(), c = mid(a, b);
    zoom = clamp(pinch.zoom * dist(a, b) / pinch.d, 1, 64);
    panX = c.x - pinch.px * zoom; panY = c.y - pinch.py * zoom;
    return draw();
  }
  if (pan) { const p = screenPt(e); panX = p.x - pan.x; panY = p.y - pan.y; return draw(); }
  if (!stroke) return;
  const evs = stroke.move ? null : e.getCoalescedEvents?.(); // a move only needs the latest position
  for (const ev of evs?.length ? evs : [e]) moveStroke(ev);
});

const pointerEnd = e => {
  if (!pointers.delete(e.pointerId)) return;
  if (!pointers.size && tap) {
    const t = tap;
    tap = null;
    if (t.n >= 2 && e.timeStamp - t.t < 300) { pinch = pan = null; return t.n === 2 ? undo() : redo(); }
  }
  if (pinch) { if (pointers.size < 2) pinch = null; return; }
  pan = null;
  endStroke();
};
view.addEventListener('pointerup', pointerEnd);
view.addEventListener('pointercancel', pointerEnd);
view.addEventListener('contextmenu', e => e.preventDefault());
view.addEventListener('pointerleave', () => { hover = null; draw(); });
view.addEventListener('wheel', e => { e.preventDefault(); zoomTo(zoom * (e.deltaY < 0 ? 1.25 : 0.8), screenPt(e)); }, { passive: false });
new ResizeObserver(() => { placeZoombar(); draw(); }).observe(view);

// ---------- edit actions ----------

const selectAll = () => { sel = { x: 0, y: 0, w: doc.w, h: doc.h }; draw(); };
const deselect = () => { sel = null; draw(); };
// Change the current cel's selected pixels in place, undoably.
function editCel(fn) {
  if (!editable()) return;
  const c = cel(), before = c.slice();
  const s0 = sel;
  fn(c);
  commitCel(c, before, s0 === sel ? {} : { s0, s1: sel });
}
const clearSelection = () => editCel(c => C.mapPixels(c, doc.w, doc.h, sel, () => 0));
function copy(px = cel()) {
  clipboard = C.copySel(px, doc.w, doc.h, sel);
  shareCopy(clipboard);
  toast(`Copied ${clipboard.w}×${clipboard.h}`);
}

// The system clipboard, so images travel to and from other apps. The app's own copy is kept too: it remembers
// position and shape, and still works where the system clipboard is off limits.
// Android's WebView can't touch clipboard images, so the app brings its own plugin (ImageClipboardPlugin.java).
const nativeClip = () => window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins.ImageClipboard;
const toBase64 = blob => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
let sharing = null; // resolves true once the last copy is on the system clipboard, false if that didn't work
function shareCopy({ px, w, h }) {
  const png = pngBlob(px, w, h), nc = nativeClip();
  sharing = (async () => {
    if (nc) await nc.write({ data: await toBase64(await png) });
    else await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    return true;
  })().catch(err => { console.info('system clipboard not available:', err.message); return false; });
}
// The image another app put on the clipboard, as a Blob, or null.
async function systemImage() {
  try {
    const nc = nativeClip();
    if (nc) {
      const { data, type } = await nc.read();
      return data ? new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], { type }) : null;
    }
    for (const it of await navigator.clipboard.read()) { const t = it.types.find(t => t.startsWith('image/')); if (t) return await it.getType(t); }
  } catch (err) { console.info('system clipboard not available:', err.message); }
  return null;
}
// Is this image just our own last copy coming back? (Translucent colors may shift a little on the way.)
const isOurs = im => clipboard && im.w === clipboard.w && im.h === clipboard.h
  && im.px.every((c, i) => c >>> 24 === clipboard.px[i] >>> 24 && (c >>> 24 < 255 || c === clipboard.px[i]));
// What a paste should use. given: image Blob handed over by the browser's paste event; undefined = go and look.
async function pasteSource(given) {
  if (clipboard && !await sharing) return clipboard; // our copy never got out, so whatever is out there is older
  const blob = given === undefined ? await systemImage() : given;
  if (!blob) return clipboard;
  try {
    const im = await imagePixels(blob, 4096);
    return isOurs(im) ? clipboard : { x: 0, y: 0, ...im };
  } catch (err) { toast('Could not paste: ' + err.message); return null; }
}

// Pastes land on a fresh layer, selected and ready to drag with the move tool.
async function paste(given) {
  const into = current, cb = await pasteSource(given);
  if (current !== into || !into) return; // project closed while waiting
  if (!cb) return clipboard || toast('Nothing to paste yet');
  let grow = false;
  if (cb.w > doc.w || cb.h > doc.h) {
    const w = Math.max(cb.w, doc.w), h = Math.max(cb.h, doc.h);
    if (w > C.MAX || h > C.MAX) toast('Bigger than the canvas can get: cropped');
    else {
      const v = await form(`Pasting ${cb.w}×${cb.h} into ${doc.w}×${doc.h}`, [{ k: 'g', label: 'It doesn\'t fit:', type: 'select', value: 'grow', options: [['grow', 'Enlarge the canvas'], ['crop', 'Crop the image']] }]);
      if (!v) return;
      if (v.g === 'grow') grow = [w, h];
    }
  }
  let m;
  structural(() => {
    if (grow) C.resizeCanvas(doc, ...grow, 0, 0);
    const fits = cb.x + cb.w <= doc.w && cb.y + cb.h <= doc.h, x0 = fits ? cb.x : 0, y0 = fits ? cb.y : 0; // canvas may have shrunk
    m = new Uint8Array(doc.w * doc.h);
    C.addLayer(doc, ++layer);
    doc.layers[layer].name = 'Pasted';
    const c = cel();
    for (let y = 0; y < cb.h; y++) for (let x = 0; x < cb.w; x++) {
      const tx = x0 + x, ty = y0 + y;
      if (tx >= doc.w || ty >= doc.h || !C.inRect(cb, cb.x + x, cb.y + y)) continue;
      c[ty * doc.w + tx] = cb.px[y * cb.w + x];
      m[ty * doc.w + tx] = 1;
    }
  }, 'Paste');
  sel = C.maskSel(m, doc.w, doc.h);
  setTool('move');
}
function transformCel(fn) {
  editCel(c => { const ns = fn(c); if (sel) sel = ns; });
}
function nudge(dx, dy) {
  if (!editable()) return;
  const c = cel(), before = c.slice(), r = sel ?? { x: 0, y: 0, w: doc.w, h: doc.h }, s0 = sel;
  C.shift(before, doc.w, doc.h, r, dx, dy, c);
  if (sel) sel = C.moveSel(sel, dx, dy, doc.w, doc.h);
  commitCel(c, before, { label: 'Nudge', s0, s1: sel });
}

// Sprite-wide changes. Rejects results bigger than MAX.
function resizeDoc(fn, w, h) {
  if (!(w >= 1 && h >= 1 && w <= C.MAX && h <= C.MAX)) return toast(`Size must be 1–${C.MAX}`);
  sel = null;
  structural(fn);
}

// Effects run on the current cel (or that layer in every frame), with a live preview while the form is open.
let lastFx = null; // { title, apply, v } for Repeat last effect
async function effect(title, fields, apply, given) {
  if (!editable()) return;
  const cels = doc.frames.map(f => f[layer]), befores = cels.map(c => c.slice());
  const fs = doc.frames.length > 1 ? [...fields, { k: 'all', label: 'All frames', type: 'check', value: false }] : fields;
  const run = (v, all) => { cels.forEach((c, i) => { c.set(befores[i]); if (i === frame || all) apply(c, v); }); draw(); };
  // Slow effects on big sprites: preview only the newest values, once the last preview is on screen.
  let timer = 0;
  const v = given ?? (fs.length ? await form(title, fs, v => { clearTimeout(timer); timer = setTimeout(() => run(v), 16); }) : {});
  clearTimeout(timer);
  if (!v) { cels.forEach((c, i) => c.set(befores[i])); return draw(); }
  lastFx = { title, apply, v };
  run(v, v.all);
  if (v.all) {
    const before = C.cloneDoc(doc);
    before.frames.forEach((f, i) => { f[layer] = befores[i]; });
    hist.push({ before, after: C.cloneDoc(doc), label: title });
    changed();
  } else commitCel(cels[frame], befores[frame], { label: title });
}
function runFx(id) {
  const fx = EFFECTS.find(x => x.id === id);
  effect(fx.name, fx.fields ?? [], (c, v) => {
    const out = fx.fn(c.slice(), doc.w, doc.h, v, { fg: color, bg });
    for (let i = 0; i < c.length; i++) if (C.inRect(sel, i % doc.w, (i / doc.w) | 0)) c[i] = out[i];
  });
}
{ // menu entries for every effect, by group; a few need the palette or picker and live in ACTIONS
  const btn = (attr, name) => `<button ${attr}>${icon('wand')}${name}</button>`, groups = {};
  for (const x of EFFECTS) (groups[x.group] ??= []).push([x.name, btn(`data-fx="${x.id}"`, x.name + (x.fields ? '…' : ''))]);
  groups.Adjust.push(['Replace color', btn('data-do="replace"', 'Replace color…')], ['Snap to palette', btn('data-do="quantize"', 'Snap to palette…')]);
  groups.Object.push(['Outline', btn('data-do="outline"', 'Outline…')]);
  const html = g => groups[g].sort((a, b) => a[0].localeCompare(b[0])).map(x => x[1]).join('');
  $('#fx-Adjust').innerHTML = html('Adjust');
  $('#fxGroups').innerHTML = `<div class="msec">${btn('data-do="repeatFx"', 'Repeat last effect')}</div>`
    + Object.keys(groups).filter(g => g !== 'Adjust').map(g => `<h4>${g}</h4><div class="msec">${html(g)}</div>`).join('');
}
function menuTab(t) {
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('[data-sec]').forEach(s => { s.hidden = s.dataset.sec !== t; });
}
$('#menuTabs').addEventListener('click', e => { const t = e.target.closest('[data-tab]')?.dataset.tab; if (t) menuTab(t); });
menuTab('file');

// ---------- palettes ----------

function setPalette(p, msg) {
  structural(() => { doc.palette = [...p]; }, 'Palette');
  if (msg) toast(msg);
}
function renderPresets() {
  $('#presetList').innerHTML = Object.entries(C.PALETTES).map(([name, p]) =>
    `<button class="preset" data-preset="${esc(name)}"><b>${esc(name)}<span>${p.length}</span></b><span class="strip">${p.map(c => `<i style="background:${c}"></i>`).join('')}</span></button>`).join('');
}
$('#presetList').addEventListener('click', e => {
  const n = e.target.closest('[data-preset]')?.dataset.preset;
  if (!n) return;
  setPalette(C.PALETTES[n], `Loaded ${n}`);
  $('#palettes').close();
});
$('#newPal').innerHTML = Object.keys(C.PALETTES).map(n => `<option>${esc(n)}</option>`).join('');

// ---------- files ----------

// Browser: download link. Android app: <a download> does nothing in a WebView, so write to cache and open the share sheet.
async function saveFiles(files) {
  const cap = window.Capacitor;
  try {
    if (cap?.isNativePlatform?.()) {
      const { Filesystem, Share } = cap.Plugins, uris = [];
      for (const { name, blob } of files) {
        const data = await toBase64(blob);
        uris.push((await Filesystem.writeFile({ path: name, data, directory: 'CACHE' })).uri);
      }
      await Share.share({ title: files[0].name, files: uris });
    } else {
      for (const { name, blob } of files) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        if (files.length > 1) await new Promise(r => setTimeout(r, 250)); // browsers drop rapid-fire downloads
      }
    }
  } catch (err) {
    if (!/cancel/i.test(err?.message)) alert('Export failed: ' + err.message);
  }
}
const saveFile = (name, blob) => saveFiles([{ name, blob }]);

function pngBlob(px, w, h, s = 1, type = 'image/png', q) {
  const c = document.createElement('canvas');
  c.width = w * s; c.height = h * s;
  const x = c.getContext('2d');
  x.putImageData(new ImageData(new Uint8ClampedArray(C.scalePx(px, w, h, s).buffer), w * s, h * s), 0, 0);
  if (type === 'image/jpeg') { x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); } // no transparency in JPEG
  return new Promise(res => c.toBlob(res, type, q));
}
// Biggest whole scale that keeps the output under ~4096px.
const maxScale = (w, h) => clamp(Math.floor(4096 / Math.max(w, h)), 1, 32);
const scaleField = (w, h) => ({ k: 's', label: `Scale (${w}×${h} px each)`, type: 'range', min: 1, max: maxScale(w, h), value: Math.min(opt.exportScale ?? 1, maxScale(w, h)) });

const fileBase = () => (current?.name || 'sprite').replace(/[^\w.-]+/g, '_');

async function imagePixels(f, max) {
  const img = await createImageBitmap(f);
  if (img.width > max || img.height > max) throw Error(`image larger than ${max}px`);
  const c = document.createElement('canvas');
  c.width = img.width; c.height = img.height;
  const x = c.getContext('2d');
  x.drawImage(img, 0, 0);
  return { px: new Uint32Array(x.getImageData(0, 0, img.width, img.height).data.buffer), w: img.width, h: img.height };
}

// ---------- the action table (menu items, quick buttons, shortcuts all dispatch here) ----------

const layerMove = d => structural(() => { if (C.moveLayer(doc, layer, layer + d) === false) return false; layer += d; });
const frameMove = d => structural(() => { stopPlay(); if (C.moveFrame(doc, frame, frame + d) === false) return false; frame += d; });

const ACTIONS = {
  undo, redo, selectAll, deselect, clear: clearSelection, copy: () => copy(), paste: () => paste(),
  cut: () => { if (editable()) { copy(); clearSelection(); } },
  invertSel: () => { sel = sel ? C.invertSel(sel, doc.w, doc.h) : null; if (!sel) toast('Nothing selected'); draw(); },
  fillSel: () => editCel(c => C.mapPixels(c, doc.w, doc.h, sel, v => C.over(v, color))),
  flipH: () => transformCel(c => C.flipSel(c, doc.w, doc.h, sel, 'h')),
  flipV: () => transformCel(c => C.flipSel(c, doc.w, doc.h, sel, 'v')),
  rotCW: () => transformCel(c => C.rotateSel(c, doc.w, doc.h, sel, true)),
  rotCCW: () => transformCel(c => C.rotateSel(c, doc.w, doc.h, sel, false)),

  addLayer: () => structural(() => { C.addLayer(doc, ++layer); }),
  dupLayer: () => structural(() => { C.duplicateLayer(doc, layer); layer++; }),
  delLayer: () => structural(() => C.removeLayer(doc, layer)),
  layerUp: () => layerMove(1),
  layerDown: () => layerMove(-1),
  mergeDown: () => structural(() => { if (C.mergeDown(doc, layer) === false) return false; layer--; }),
  renameLayer: () => startRename(),
  addFrame: () => structural(() => { stopPlay(); C.addFrame(doc, ++frame); }),
  dupFrame: () => structural(() => { stopPlay(); C.addFrame(doc, frame + 1, frame); frame++; }),
  delFrame: () => structural(() => { stopPlay(); return C.removeFrame(doc, frame); }),
  frameLeft: () => frameMove(-1),
  frameRight: () => frameMove(1),
  reverseFrames: () => structural(() => { stopPlay(); C.reverseFrames(doc); frame = doc.frames.length - 1 - frame; }),

  canvasSize: async () => {
    const A = [['0,0', 'Top left'], ['.5,0', 'Top'], ['1,0', 'Top right'], ['0,.5', 'Left'], ['.5,.5', 'Center'], ['1,.5', 'Right'], ['0,1', 'Bottom left'], ['.5,1', 'Bottom'], ['1,1', 'Bottom right']];
    const v = await form('Canvas size', [{ k: 'w', label: 'Width', value: doc.w, min: 1, max: C.MAX }, { k: 'h', label: 'Height', value: doc.h, min: 1, max: C.MAX },
      { k: 'a', label: 'Keep art at', type: 'select', options: A, value: '.5,.5' }]);
    if (!v) return;
    const [ax, ay] = v.a.split(',').map(Number);
    resizeDoc(() => C.resizeCanvas(doc, v.w, v.h, Math.floor((v.w - doc.w) * ax), Math.floor((v.h - doc.h) * ay)), v.w, v.h);
  },
  scaleSprite: async () => {
    const v = await form('Resize', [{ k: 'p', label: 'Percent', value: 100, min: 1, max: 3200 }, { k: 'w', label: 'Width', value: doc.w, min: 1, max: C.MAX }, { k: 'h', label: 'Height', value: doc.h, min: 1, max: C.MAX },
      { k: 'keep', label: 'Keep proportions', type: 'check', value: true }, { k: 'm', label: 'Method', type: 'select', value: 'near', options: [['near', 'Sharp pixels'], ['smooth', 'Smooth']] }], (v, k, set) => {
      if (k === 'p') { set('w', Math.max(1, Math.round(doc.w * v.p / 100))); set('h', Math.max(1, Math.round(doc.h * v.p / 100))); }
      if (v.keep && (k === 'w' || k === 'keep')) set('h', Math.max(1, Math.round(v.w * doc.h / doc.w)));
      if (v.keep && k === 'h') set('w', Math.max(1, Math.round(v.h * doc.w / doc.h)));
      if (k === 'w' || k === 'h') set('p', Math.round((k === 'w' ? v.w / doc.w : v.h / doc.h) * 100));
    });
    if (v && (v.w !== doc.w || v.h !== doc.h)) resizeDoc(() => (v.m === 'smooth' ? C.resampleDoc : C.scaleDoc)(doc, v.w, v.h), v.w, v.h);
  },
  cropSel: () => { if (!sel) return toast('Select something first'); const r = sel; resizeDoc(() => C.cropDoc(doc, r), r.w, r.h); },
  trim: () => { const r = C.contentBounds(doc); if (!r) return toast('Sprite is empty'); if (r.w === doc.w && r.h === doc.h) return toast('Nothing to trim'); resizeDoc(() => C.cropDoc(doc, r), r.w, r.h); },
  flipCanvasH: () => { sel = null; structural(() => C.flipDoc(doc, 'h')); },
  flipCanvasV: () => { sel = null; structural(() => C.flipDoc(doc, 'v')); },
  rotCanvasCW: () => { sel = null; structural(() => C.rotateDoc(doc, true)); },
  rotCanvasCCW: () => { sel = null; structural(() => C.rotateDoc(doc, false)); },

  outline: () => effect('Outline', [{ k: 'c', label: 'Color', type: 'color', value: C.u32ToHex(color) }, { k: 'diag', label: 'Include corners', type: 'check', value: false }],
    (c, v) => C.outline(c, doc.w, doc.h, sel, C.hexToU32(v.c), v.diag)),
  replace: () => effect('Replace color', [{ k: 'a', label: 'Find', type: 'color', value: C.u32ToHex(color) }, { k: 'b', label: 'Replace with', type: 'color', value: C.u32ToHex(bg) },
    { k: 't', label: 'Tolerance', type: 'range', min: 0, max: 128, value: 0 }], (c, v) => C.replaceColor(c, doc.w, doc.h, sel, C.hexToU32(v.a), C.hexToU32(v.b), v.t)),
  quantize: () => effect('Snap to palette', [{ k: 'd', label: 'Ordered dithering', type: 'check', value: false }], (c, v) => C.quantize(c, doc.w, doc.h, sel, doc.palette, v.d)),
  repeatFx: () => lastFx ? effect(lastFx.title, [], lastFx.apply, lastFx.v) : toast('No effect used yet'),
  rotZoom: async () => {
    if (!editable()) return;
    const c = cel(), before = c.slice(), s0 = sel, b = sel ?? { x: 0, y: 0, w: doc.w, h: doc.h };
    const run = v => { const ns = C.xform(before, doc.w, doc.h, s0, C.matAbout(b.x + b.w / 2, b.y + b.h / 2, v.a, v.z / 100), c); if (s0) sel = ns; draw(); };
    const v = await form('Rotate / zoom', [{ k: 'a', label: 'Angle', type: 'range', min: -180, max: 180, value: 0 }, { k: 'z', label: 'Zoom %', type: 'range', min: 10, max: 400, value: 100 }], run);
    if (!v) { c.set(before); sel = s0; return draw(); }
    run(v);
    commitCel(c, before, { label: 'Rotate / zoom', s0, s1: sel });
  },
  rotCanvas180: () => { sel = null; structural(() => { C.flipDoc(doc, 'h'); C.flipDoc(doc, 'v'); }); },
  flatten: () => structural(() => { if (C.flattenDoc(doc) === false) return false; layer = 0; }),
  copyMerged: () => copy(C.composite(doc, frame)),
  pasteNew: async () => {
    const cb = await pasteSource();
    if (!cb) return clipboard || toast('Nothing to paste yet');
    const { w, h, px } = cb;
    if (w > C.MAX || h > C.MAX) return toast(`Image is larger than ${C.MAX}px`);
    const d = C.newDoc(w, h, [...doc.palette]);
    d.frames[0][0].set(px);
    clearTimeout(saveTimer);
    await save();
    createProject(d, untitled());
  },
  cloneReset: () => { cloneSrc = cloneOff = null; toast('Tap the spot to copy from'); draw(); },

  save: () => saveFile(`${fileBase()}.respite`, new Blob([C.toJSON(doc)], { type: 'application/json' })),
  exportPng: async () => {
    const v = await form('Export frame', [scaleField(doc.w, doc.h), { k: 't', label: 'Format', type: 'select', value: 'png', options: [['png', 'PNG'], ['jpeg', 'JPEG (no transparency)'], ['webp', 'WebP']] },
      { k: 'q', label: 'Quality (JPEG, WebP)', type: 'range', min: 10, max: 100, value: 95 }]);
    if (!v) return;
    opt.exportScale = v.s; saveOpt();
    const blob = await pngBlob(C.composite(doc, frame), doc.w, doc.h, v.s, 'image/' + v.t, v.q / 100);
    saveFile(`${fileBase()}-frame${frame + 1}.${blob.type.split('/')[1].replace('jpeg', 'jpg')}`, blob); // the browser may fall back to PNG
  },
  exportFrames: async () => {
    const v = await form(`Export ${doc.frames.length} frames as PNGs`, [scaleField(doc.w, doc.h)]);
    if (!v) return;
    const files = [];
    for (let f = 0; f < doc.frames.length; f++) files.push({ name: `${fileBase()}-${String(f + 1).padStart(3, '0')}.png`, blob: await pngBlob(C.composite(doc, f), doc.w, doc.h, v.s) });
    saveFiles(files);
  },
  exportSheet: async () => {
    const n = doc.frames.length, v = await form('Export spritesheet', [scaleField(doc.w, doc.h), { k: 'cols', label: 'Columns', value: n, min: 1, max: n }]);
    if (!v) return;
    const s = C.sheet(doc, v.cols);
    if (s.w * v.s > 16384 || s.h * v.s > 16384) return toast('Too big: lower the scale');
    saveFile(`${fileBase()}-sheet.png`, await pngBlob(s.px, s.w, s.h, v.s));
  },
  exportGif: async () => {
    const v = await form('Export animated GIF', [scaleField(doc.w, doc.h), { k: 'pp', label: 'Ping-pong', type: 'check', value: opt.loop === 'pingpong' }]);
    if (!v) return;
    let idx = doc.frames.map((_, i) => i);
    if (v.pp && idx.length > 2) idx = [...idx, ...idx.slice(1, -1).reverse()];
    const frames = idx.map(f => C.scalePx(C.composite(doc, f), doc.w, doc.h, v.s));
    saveFile(`${fileBase()}.gif`, new Blob([C.encodeGif(frames, doc.w * v.s, doc.h * v.s, 1000 / doc.fps)], { type: 'image/gif' }));
  },
  importLayer: () => pickFile('layer', 'image/*'),

  palettes: () => { renderPresets(); $('#palettes').showModal(); },
  closePalettes: () => $('#palettes').close(),
  palImport: () => pickFile('palette', '.gpl,.pal,.hex,.txt,image/*'),
  palExportGpl: () => saveFile(`${fileBase()}.gpl`, new Blob([C.toGpl(current?.name || 'Respite', doc.palette)], { type: 'text/plain' })),
  palExportHex: () => saveFile(`${fileBase()}.hex`, new Blob([C.toHexFile(doc.palette)], { type: 'text/plain' })),
  palFromSprite: async () => {
    const v = await form('Palette from sprite', [{ k: 'n', label: 'At most', value: 32, min: 2, max: 256 }]);
    if (!v) return;
    const p = C.extractPalette(doc.frames.flat(), v.n);
    p.length ? setPalette(p, `${p.length} colors`) : toast('Sprite is empty');
  },
  palSortHue: () => setPalette(C.sortPalette(doc.palette, 'hue'), 'Sorted by hue'),
  palSortLight: () => setPalette(C.sortPalette(doc.palette, 'light'), 'Sorted by lightness'),
  palRamp: async () => {
    const v = await form('Add a ramp from FG to BG', [{ k: 'n', label: 'Steps', value: 6, min: 3, max: 32 }]);
    if (v) setPalette([...new Set([...doc.palette, ...C.ramp(color, bg, v.n).map(C.u32ToHex)])].slice(0, 256));
  },
  palShades: async () => {
    const v = await form('Add hue-shifted shades of FG', [{ k: 'n', label: 'Shades', value: 5, min: 3, max: 12 }]);
    if (v) setPalette([...new Set([...doc.palette, ...C.shadeRamp(color, v.n).map(C.u32ToHex)])].slice(0, 256));
  },
  palClear: () => setPalette([C.u32ToHex(color)]),

  menu: () => $('#menu').showModal(),
  closeMenu: () => $('#menu').close(),
  keys: () => { renderKeys(); $('#keys').showModal(); },
  closeKeys: () => $('#keys').close(),
  layouts: () => { renderLayouts(); $('#layouts').showModal(); },
  closeLayouts: () => $('#layouts').close(),
  laySave: async () => { const n = (await ask('Name this layout', `Layout ${Object.keys(opt.layouts).length + 1}`))?.trim().slice(0, 40); if (n) { storeLayout(n); toast(`Saved ${n}`); } },
  resetLayout: () => loadLayout(opt.preset),
  focus: () => setFocus(!document.body.classList.contains('focus')),
};

// The menu's wording (or the button's tooltip) doubles as the history label.
function run(name) {
  const b = $(`#menu [data-do="${name}"]`), t = b?.textContent || $(`[data-do="${name}"]`)?.title.replace(/ \(.*/, '');
  doing = t?.trim().replace('…', '') || 'Edit';
  return ACTIONS[name]();
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-do], [data-fx]');
  if (!b) return;
  b.closest('#menu, #palettes')?.close(); // menu items act on what's behind the menu
  if (b.dataset.fx) runFx(b.dataset.fx); else run(b.dataset.do);
});
$('#menuBtn').onclick = ACTIONS.menu;

// ---------- other controls ----------

$('#zoom').oninput = e => zoomTo(+e.target.value);
$('#zoomMinus').onclick = () => zoomTo(zoom / 1.25);
$('#zoomPlus').onclick = () => zoomTo(zoom * 1.25);
$('#fit').onclick = () => fit();

$('#layers').addEventListener('click', e => {
  if (e.target.closest('input')) return;
  const d = e.target.closest('[data-eye],[data-lock],[data-l]')?.dataset;
  if (!d) return;
  if (d.eye != null) { const L = doc.layers[d.eye]; L.visible = !L.visible; return changed(); }
  if (d.lock != null) { const L = doc.layers[d.lock]; L.locked = !L.locked; return changed(); }
  if (+d.l === layer && e.target.closest('.name')) return startRename();
  layer = +d.l;
  draw(); renderLayers();
});
// Opacity drags live; one undo step per drag.
let propsBefore = null;
$('#layerOpacity').oninput = e => {
  propsBefore ??= C.cloneDoc(doc);
  doc.layers[layer].opacity = +e.target.value;
  $('#layerOpacityOut').textContent = Math.round(e.target.value / 2.55) + '%';
  draw();
};
$('#layerOpacity').onchange = () => { if (propsBefore) { hist.push({ before: propsBefore, after: C.cloneDoc(doc), label: 'Layer opacity' }); propsBefore = null; changed(); } };
$('#layerBlend').innerHTML = C.BLENDS.map(b => `<option>${b}</option>`).join('');
$('#layerBlend').onchange = e => structural(() => { doc.layers[layer].blend = e.target.value; }, 'Blend mode');

$('#frames').addEventListener('click', e => {
  const f = e.target.closest('[data-f]')?.dataset.f;
  if (f == null) return;
  stopPlay();
  frame = +f;
  draw(); markFrame();
});
$('#play').onclick = () => (playing ? stopPlay() : startPlay());
$('#fps').oninput = e => { $('#fpsOut').textContent = e.target.value; };
$('#fps').onchange = e => {
  doc.fps = clamp(Math.round(+e.target.value) || 8, 1, 60);
  if (playing) { stopPlay(); startPlay(); }
  changed();
};

function step(d) {
  const n = doc.frames.length;
  if (opt.loop === 'pingpong' && n > 1) {
    if (frame + playDir >= n || frame + playDir < 0) playDir = -playDir;
    frame += playDir;
  } else frame = mod(frame + d, n);
}
function startPlay() {
  if (doc.frames.length < 2) return toast('Add a frame to animate');
  playDir = 1;
  playing = setInterval(() => { step(1); draw(); markFrame(); }, 1000 / doc.fps);
  $('#play').innerHTML = icon('pause');
  $('#play').classList.add('on');
  draw();
}
function stopPlay() {
  if (!playing) return;
  clearInterval(playing);
  playing = null;
  $('#play').innerHTML = icon('play');
  $('#play').classList.remove('on');
  draw();
}
const goFrame = d => { stopPlay(); frame = mod(frame + d, doc.frames.length); draw(); markFrame(); };

// ---------- keyboard ----------

const KEYS = [
  ...TOOLS.map(([, k, name]) => [k, name]),
  ['Ctrl+Z / Ctrl+Y', 'Undo / redo'], ['2 / 3 finger tap', 'Undo / redo'], ['Pinch, 2 fingers', 'Zoom and pan'],
  ['Space + drag, middle drag', 'Pan'], ['Wheel, + / -', 'Zoom'], ['0', 'Fit on screen'],
  ['Alt + click, right click, pen button', 'Eyedropper'], ['Pen eraser end', 'Erase'],
  ['Shift (line, curve, shapes)', 'Snap to 45° / square'], ['Shift (move handles)', 'Keep proportions / turn in 15° steps'], ['Alt (clone stamp)', 'Pick the source'], ['Shift / Alt (selections)', 'Add / subtract'],
  ['Ctrl+A / Ctrl+D / Esc', 'Select all / deselect'], ['Ctrl+Shift+I', 'Invert selection'],
  ['Ctrl+C / X / V', 'Copy / cut / paste as layer (also to and from other apps)'], ['Del', 'Clear selection'], ['Arrows', 'Nudge selection or layer'],
  ['Shift+H / Shift+V', 'Flip'], ['R / Shift+R', 'Rotate 90° CW / CCW'],
  ['X', 'Swap FG / BG'], ['[ / ]', 'Brush size'], ['T', 'Tile mode'], ['Shift+G', 'Pixel grid'],
  ['Tap a tool again, or hold it', 'More tools of that kind'], ['Tab', 'Focus mode: hide all panels'], ['Double-tap a panel title', 'Collapse it'], ['Ctrl+F', 'Repeat last effect'], ['Ctrl+Shift+C', 'Copy all layers'], ['Enter', 'Play / stop'], [', / .', 'Previous / next frame'],
];
const renderKeys = () => { $('#keyTable').innerHTML = KEYS.map(([k, d]) => `<tr><td>${esc(k)}</td><td>${esc(d)}</td></tr>`).join(''); };

addEventListener('keydown', e => {
  if (e.target.matches('input, select, textarea') || document.querySelector('dialog[open]') || !home.hidden) return;
  const k = e.key.toLowerCase(), mod_ = e.ctrlKey || e.metaKey;
  if ((k === 'enter' || k === ' ') && e.target.closest?.('button')) e.preventDefault(); // shortcut, not "press the last button clicked"
  if (mod_) {
    const act = { z: e.shiftKey ? 'redo' : 'undo', y: 'redo', a: 'selectAll', d: 'deselect', c: e.shiftKey ? 'copyMerged' : 'copy', f: 'repeatFx', x: 'cut', v: nativeClip() && 'paste', i: e.shiftKey && 'invertSel', s: 'save' }[k];
    if (act) { e.preventDefault(); run(act); }
    return;
  }
  if (k === 'tab') { e.preventDefault(); return run('focus'); }
  if (k === ' ') { spaceDown = true; e.preventDefault(); return; }
  const arrows = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k];
  if (arrows) { e.preventDefault(); const m = e.shiftKey ? 8 : 1; return nudge(arrows[0] * m, arrows[1] * m); }
  if (e.shiftKey && k === 'h') return run('flipH');
  if (e.shiftKey && k === 'v') return run('flipV');
  if (e.shiftKey && k === 'g') return setOpt('grid', !opt.grid);
  if (k === 'r') return run(e.shiftKey ? 'rotCCW' : 'rotCW');
  const t = TOOLS.find(x => x[1].toLowerCase() === k);
  if (t) return setTool(t[0]);
  if (k === 'escape') popBtn ? closePop() : deselect();
  else if (k === 'delete' || k === 'backspace') run('clear');
  else if (k === 'x') swap();
  else if (k === 't') setOpt('tile', !opt.tile);
  else if (k === 'enter') playing ? stopPlay() : startPlay();
  else if (k === ',') goFrame(-1);
  else if (k === '.') goFrame(1);
  else if (k === '[' || k === ']') setOpt('size', clamp(opt.size + (k === ']' ? 1 : -1), 1, 32));
  else if (k === '0') fit();
  else if (k === '+' || k === '=') zoomTo(zoom * 1.25);
  else if (k === '-') zoomTo(zoom / 1.25);
});
// Ctrl+V in a browser: the paste event hands over the image without asking for permission.
addEventListener('paste', e => {
  if (nativeClip() || e.target.matches?.('input, select, textarea') || document.querySelector('dialog[open]') || !home.hidden) return;
  e.preventDefault();
  paste([...e.clipboardData.files].find(f => f.type.startsWith('image/')) ?? null);
});
addEventListener('keyup', e => { if (e.key === ' ') spaceDown = false; });

// ---------- projects (IndexedDB: 'index' = list of {id, name, updated, w, h, frames, thumb}, 'p:<id>' = the doc) ----------

function idb(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('respite', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const tx = r.result.transaction('kv', mode), q = fn(tx.objectStore('kv'));
      tx.oncomplete = () => res(q.result);
      tx.onerror = () => rej(tx.error);
    };
  });
}
const db = {
  get: k => idb('readonly', s => s.get(k)),
  put: (k, v) => idb('readwrite', s => s.put(v, k)),
  del: k => idb('readwrite', s => s.delete(k)),
};

let projects = [], current = null;
const home = $('#home');
const newId = () => crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2);

// Card thumbnail of frame 0, at most 128px: small sprites scale up by whole pixels, big ones scale down.
function thumbnail(d) {
  const big = Math.max(d.w, d.h), k = big <= 128 ? Math.floor(128 / big) : 128 / big;
  const t = document.createElement('canvas'), c = document.createElement('canvas');
  t.width = d.w; t.height = d.h;
  t.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(C.composite(d, 0).buffer), d.w, d.h), 0, 0);
  c.width = Math.max(1, Math.round(d.w * k)); c.height = Math.max(1, Math.round(d.h * k));
  const x = c.getContext('2d');
  x.imageSmoothingEnabled = false;
  x.drawImage(t, 0, 0, c.width, c.height);
  return c.toDataURL();
}

// Writes the open project and refreshes its card data. The doc goes first so the index never points at nothing.
async function save() {
  if (!current) return;
  Object.assign(current, { updated: Date.now(), w: doc.w, h: doc.h, frames: doc.frames.length, thumb: thumbnail(doc) });
  try {
    await db.put('p:' + current.id, doc);
    await db.put('index', projects);
  } catch (err) {
    console.warn('autosave failed', err);
  }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(saveTimer); save(); } });

function ago(t) {
  const s = (Date.now() - t) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString();
}

function renderHome() {
  $('#projects').innerHTML = projects.length ? projects.map(p => `<div class="card proj" data-id="${p.id}">
      <div class="thumb">${p.thumb ? `<img src="${p.thumb}" alt="">` : ''}</div>
      <div class="pname">${esc(p.name)}</div>
      <div class="meta">${p.w}×${p.h} · ${p.frames} frame${p.frames === 1 ? '' : 's'} · ${ago(p.updated)}</div>
      <div class="row">
        <button data-pact="rename" title="Rename">${icon('rename')}</button>
        <button data-pact="dup" title="Duplicate">${icon('copy')}</button>
        <button data-pact="del" title="Delete">${icon('trash')}</button>
      </div>
    </div>`).join('')
    : '<div class="card empty">No sprites yet. Make one up there ↑</div>';
}

function showHome() {
  stopPlay();
  renderHome();
  home.hidden = false;
}

async function goHome() {
  clearTimeout(saveTimer);
  await save();
  current = null;
  showHome();
}

function enterEditor(p, d) {
  current = p;
  Object.assign(doc, d, { layers: d.layers.map(C.normLayer) });
  hist.undos.length = hist.redos.length = 0;
  frame = layer = 0;
  sel = null;
  stroke = bend = lift = cloneSrc = cloneOff = null;
  const fromHome = !home.hidden;
  home.hidden = true;
  $('#projName').textContent = p.name;
  dims = doc.w + 'x' + doc.h;
  renderPanels(); syncColor(); fit();
  if (fromHome) history.pushState({ editor: true }, ''); // Android back / browser back returns to the projects
}

async function createProject(d, name) {
  const p = { id: newId(), name, updated: Date.now() };
  projects.unshift(p);
  enterEditor(p, d);
  await save();
}

async function openProject(id) {
  const p = projects.find(x => x.id === id), d = p && await db.get('p:' + id);
  if (!d) return alert('That project could not be loaded.');
  projects = [p, ...projects.filter(x => x !== p)]; // most recent first
  enterEditor(p, d);
}

const untitled = () => `Sprite ${projects.length + 1}`;
const nameFromFile = f => f.name.replace(/\.[^.]+$/, '') || untitled();
const newPalette = () => C.PALETTES[opt.newPal] ?? C.PALETTE;

$('#sizes').addEventListener('click', async e => {
  const b = e.target.closest('[data-size]');
  if (!b) return;
  const size = b.dataset.size === 'custom' ? parseSize(await ask('Sprite size (W x H)', '48x48')) : [+b.dataset.size, +b.dataset.size];
  if (!size) return;
  if (!size[0] || !size[1] || size[0] > C.MAX || size[1] > C.MAX) return alert(`Size must be 1–${C.MAX}`);
  createProject(C.newDoc(size[0], size[1], newPalette()), untitled());
});

$('#projects').addEventListener('click', async e => {
  const card = e.target.closest('.proj');
  if (!card) return;
  const p = projects.find(x => x.id === card.dataset.id), act = e.target.closest('[data-pact]')?.dataset.pact;
  if (!act) return openProject(p.id);
  if (act === 'rename') {
    const name = (await ask('Rename sprite', p.name))?.trim();
    if (name) { p.name = name; await db.put('index', projects); renderHome(); }
  } else if (act === 'dup') {
    const d = await db.get('p:' + p.id);
    if (!d) return;
    const copy = { ...p, id: newId(), name: p.name + ' copy', updated: Date.now() };
    await db.put('p:' + copy.id, d);
    projects.unshift(copy);
    await db.put('index', projects);
    renderHome();
  } else if (act === 'del') {
    if (await ask(`Delete "${p.name}"? This can't be undone.`, null) === null) return;
    projects = projects.filter(x => x !== p);
    await db.put('index', projects);
    await db.del('p:' + p.id);
    renderHome();
  }
});

$('#homeBtn').onclick = () => history.back(); // popstate does the work, so back button and home button match
addEventListener('popstate', () => { if (!home.hidden) return; goHome(); });
$('#projName').onclick = async () => {
  const name = (await ask('Rename sprite', current.name))?.trim();
  if (name) { current.name = name; $('#projName').textContent = name; save(); }
};

// One file picker for everything: open, spritesheet, image as layer, palette.
let fileMode = 'open';
function pickFile(mode, accept = '') {
  fileMode = mode;
  $('#file').accept = accept;
  $('#file').click();
}
$('#open').onclick = () => pickFile('open');
$('#importSheet').onclick = () => pickFile('sheet', 'image/*');
$('#file').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    if (fileMode === 'palette') {
      const p = f.type.startsWith('image/') ? C.extractPalette([(await imagePixels(f, 4096)).px], 256) : C.parsePalette(await f.text());
      return setPalette(p, `Imported ${p.length} colors`);
    }
    if (fileMode === 'layer') {
      const { px, w, h } = await imagePixels(f, 8192);
      structural(() => {
        C.addLayer(doc, ++layer);
        doc.layers[layer].name = nameFromFile(f).slice(0, 64);
        const c = cel();
        for (let y = 0; y < Math.min(h, doc.h); y++) for (let x = 0; x < Math.min(w, doc.w); x++) c[y * doc.w + x] = px[y * w + x];
      }, 'Import image');
      if (w > doc.w || h > doc.h) toast('Image was bigger than the canvas: cropped');
      return;
    }
    let d;
    if (fileMode === 'sheet') {
      const { px, w, h } = await imagePixels(f, 8192);
      const size = parseSize(await ask(`Frame size in this ${w}x${h} sheet (W x H)`, `${h}x${h}`));
      if (!size) return;
      if (size[0] > C.MAX || size[1] > C.MAX || !size[0] || !size[1]) throw Error(`frame size must be 1–${C.MAX}`);
      d = C.fromSheet(px, w, h, size[0], size[1], newPalette());
    } else if (f.type.startsWith('image/')) {
      const { px, w, h } = await imagePixels(f, C.MAX);
      d = C.newDoc(w, h, newPalette());
      d.frames[0][0].set(px);
    } else {
      d = C.fromJSON(await f.text());
    }
    createProject(d, nameFromFile(f));
  } catch (err) {
    alert('Could not open file: ' + err.message);
  }
};

// ---------- boot ----------

setTool('pencil');
buildSliders();
syncOpts();
setColor(C.hexToU32(doc.palette[0] ?? '#000000'));
renderPanels();
showHome(); // the project list fills in once IndexedDB answers
// Panel heights depend on the pixel font, but don't hang the UI on it.
await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 800))]);
ready = true;
syncLayoutOpts();
applyLayout();
fit();
document.body.classList.add('ready');
db.get('index').then(list => { projects = list || []; if (!current) renderHome(); }).catch(err => console.warn('could not load projects', err));
