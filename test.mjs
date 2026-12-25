import assert from 'node:assert/strict';
import * as C from './www/core.js';
import { EFFECTS, curveTable } from './www/effects.js';

const red = C.rgba(255, 0, 0), blue = C.rgba(0, 0, 255);

// line hits both endpoints, no gaps on a diagonal
const pts = [];
C.line(0, 0, 3, 3, (x, y) => pts.push([x, y]));
assert.deepEqual(pts, [[0, 0], [1, 1], [2, 2], [3, 3]]);

// fill stays inside a wall
const w = 5, h = 5, cel = new Uint32Array(w * h);
C.line(2, 0, 2, 4, (x, y) => { cel[y * w + x] = blue; });
C.fill(cel, w, h, 0, 0, red);
assert.equal(cel.filter(c => c === red).length, 10);
assert.equal(cel[4], 0);

// over
assert.equal(C.over(red, blue), blue);
assert.equal(C.over(red, 0), red);
const half = C.over(red, C.withAlpha(blue, 128));
assert.equal(half >>> 24, 255);
assert.ok(Math.abs((half & 255) - 127) <= 1 && Math.abs((half >> 16 & 255) - 128) <= 1);

// pressure dabs don't compound inside a stroke; stronger dab wins
const s = new C.Stroke(new Uint32Array(4), 2, 2);
s.dab(0, 0, 1, C.withAlpha(red, 100), false);
s.dab(0, 0, 1, C.withAlpha(red, 100), false);
assert.equal(s.cel[0] >>> 24, 100);
s.dab(0, 0, 1, C.withAlpha(red, 200), false);
assert.equal(s.cel[0] >>> 24, 200);
s.dab(1, 1, 2, red, false); // size 2 dab covers (0,0)-(1,1), clipped at the edge
assert.equal(s.cel[3], red);
s.reset();
assert.deepEqual([...s.cel], [0, 0, 0, 0]);

// eraser at half strength halves alpha
const e = new C.Stroke(Uint32Array.of(red), 1, 1);
e.dab(0, 0, 1, C.withAlpha(0, 128), true);
assert.equal(e.cel[0] >>> 24, 127);

// layers, composite, hidden layers
const d = C.newDoc(2, 1);
C.addLayer(d, 1);
d.frames[0][0][0] = red;
d.frames[0][1][0] = blue;
assert.equal(C.composite(d, 0)[0], blue);
d.layers[1].visible = false;
assert.equal(C.composite(d, 0)[0], red);
d.layers[1].visible = true;
C.moveLayer(d, 1, 0);
assert.equal(C.composite(d, 0)[0], red);
assert.equal(C.removeLayer(C.newDoc(1, 1), 0), false);

// frames + spritesheet layout
C.addFrame(d, 1, 0);
C.addFrame(d, 2);
assert.equal(d.frames.length, 3);
d.frames[1][1][1] = blue;
const sh = C.sheet(d);
assert.equal(sh.w, 6);
assert.deepEqual([...sh.px], [red, 0, red, blue, 0, 0]);

// frame reorder
C.moveFrame(d, 2, 0);
assert.deepEqual([...C.sheet(d).px], [0, 0, red, 0, red, blue]);
C.moveFrame(d, 0, 2);
assert.equal(C.moveFrame(d, 0, -1), false);

// history: cel edit and structural edit
const hist = new C.History();
const before = d.frames[0][1].slice();
d.frames[0][1][1] = red;
hist.push({ f: 0, l: 1, before, after: d.frames[0][1].slice() });
const snap = C.cloneDoc(d);
C.removeFrame(d, 2);
hist.push({ before: snap, after: C.cloneDoc(d) });
assert.ok(hist.undo(d)); assert.equal(d.frames.length, 3);
assert.ok(hist.undo(d)); assert.equal(d.frames[0][1][1], 0);
assert.ok(!hist.undo(d));
assert.ok(hist.redo(d)); assert.equal(d.frames[0][1][1], red);
assert.ok(hist.redo(d)); assert.equal(d.frames.length, 2);

// save/load round trip, and bad files are rejected
const back = C.fromJSON(C.toJSON(d));
assert.deepEqual(back.frames.map(f => f.map(c => [...c])), d.frames.map(f => f.map(c => [...c])));
assert.deepEqual(back.layers, d.layers);
assert.throws(() => C.fromJSON('{"w":2,"h":1,"layers":[{}],"frames":[["AAAA"]]}'), /cel size/);
assert.throws(() => C.fromJSON('{"w":99999,"h":1,"layers":[{}],"frames":[[]]}'), /not a respite/);
assert.equal(C.u32ToHex(C.hexToU32('#12abef')), '#12abef');

// hsv round trips
for (const c of [[255, 0, 0], [12, 200, 77], [0, 0, 0], [255, 255, 255], [90, 30, 160]]) {
  const { h, s, v } = C.rgbToHsv(...c);
  assert.deepEqual(C.hsvToRgb(h, s, v), c);
}
assert.deepEqual(C.rgbToHsv(0, 0, 255), { h: 240, s: 1, v: 1 });

// selection rects
assert.deepEqual(C.rectFrom(3, 4, 1, 1, 10, 10), { x: 1, y: 1, w: 3, h: 4 });
assert.deepEqual(C.rectFrom(-5, 8, 2, 20, 10, 10), { x: 0, y: 8, w: 3, h: 2 });
assert.equal(C.clipRect({ x: 20, y: 0, w: 2, h: 2 }, 10, 10), null);

// move: lift a 1x2 block one right; destination keeps what's not covered, the hole is cleared
const mv = Uint32Array.of(red, 0, blue, red, 0, 0); // 3x2
assert.deepEqual([...C.shift(mv, 3, 2, { x: 0, y: 0, w: 1, h: 2 }, 1, 0)], [0, red, blue, 0, red, 0]);
// pixels pushed off canvas are dropped
assert.deepEqual([...C.shift(mv, 3, 2, { x: 0, y: 0, w: 3, h: 2 }, 0, 1)], [0, 0, 0, red, 0, blue]);

// paint and fill stay inside the selection
const clipped = new C.Stroke(new Uint32Array(9), 3, 3, { x: 1, y: 1, w: 1, h: 1 });
clipped.dab(1, 1, 3, red, false);
assert.equal(clipped.cel.filter(v => v).length, 1);
const fc = new Uint32Array(9);
C.fill(fc, 3, 3, 0, 0, red, { x: 0, y: 0, w: 2, h: 3 });
assert.equal(fc.filter(v => v).length, 6);
C.fill(fc, 3, 3, 2, 0, blue, { x: 0, y: 0, w: 2, h: 3 }); // seed outside selection: no-op
assert.equal(fc.filter(v => v === blue).length, 0);

// spritesheet: 2x1 frames from a 4x2 sheet, last row's second cell empty -> trimmed
const sheetPx = Uint32Array.of(red, red, blue, blue, red, 0, 0, 0);
const sd = C.fromSheet(sheetPx, 4, 2, 2, 1);
assert.equal(sd.frames.length, 3);
assert.deepEqual([...sd.frames[1][0]], [blue, blue]);
assert.deepEqual([...sd.frames[2][0]], [red, 0]);
assert.throws(() => C.fromSheet(sheetPx, 4, 2, 8, 8), /bigger/);

// ellipse: symmetric, closed; filled covers the outline
const ep = new Set();
C.ellipse(0, 0, 6, 4, (x, y) => ep.add(x + ',' + y));
for (const k of ep) { const [x, y] = k.split(',').map(Number); assert.ok(ep.has(6 - x + ',' + y) && ep.has(x + ',' + (4 - y))); }
assert.ok(ep.has('0,2') && ep.has('6,2') && ep.has('3,0') && ep.has('3,4'));
const ef = new Set();
C.ellipse(0, 0, 6, 4, (x, y) => ef.add(x + ',' + y), true);
assert.ok([...ep].every(k => ef.has(k)) && ef.has('3,2') && ef.size > ep.size);
const rf = [];
C.rect(0, 0, 2, 2, (x, y) => rf.push([x, y]), true);
assert.equal(rf.length, 9);

// layer opacity + blend modes
const grey = C.rgba(128, 128, 128);
assert.equal(C.blend(grey, C.rgba(255, 0, 0), 'multiply'), C.rgba(128, 0, 0));
assert.equal(C.blend(grey, red, 'normal', 0), grey);
assert.equal(C.blend(0, red, 'multiply'), red); // nothing underneath: plain paint
const bd = C.newDoc(1, 1);
C.addLayer(bd, 1);
bd.frames[0][0][0] = C.rgba(0, 0, 0);
bd.frames[0][1][0] = C.rgba(255, 255, 255);
bd.layers[1].opacity = 128;
assert.ok(Math.abs((C.composite(bd, 0)[0] & 255) - 128) <= 1);
C.mergeDown(bd, 1);
assert.equal(bd.layers.length, 1);
assert.ok(Math.abs((bd.frames[0][0][0] & 255) - 128) <= 1);
C.duplicateLayer(bd, 0);
assert.equal(bd.layers[1].name, 'Layer 1 copy');
assert.notEqual(bd.frames[0][0], bd.frames[0][1]);

// canvas transforms
const td = C.newDoc(2, 1);
td.frames[0][0].set([red, blue]);
C.rotateDoc(td, true);
assert.deepEqual([td.w, td.h, ...td.frames[0][0]], [1, 2, red, blue]);
C.rotateDoc(td, false);
assert.deepEqual([td.w, td.h, ...td.frames[0][0]], [2, 1, red, blue]);
C.flipDoc(td, 'h');
assert.deepEqual([...td.frames[0][0]], [blue, red]);
C.resizeCanvas(td, 4, 1, 1, 0);
assert.deepEqual([...td.frames[0][0]], [0, blue, red, 0]);
assert.deepEqual(C.contentBounds(td), { x: 1, y: 0, w: 2, h: 1 });
C.cropDoc(td, C.contentBounds(td));
C.scaleDoc(td, 4, 2);
assert.deepEqual([...td.frames[0][0]], [blue, blue, red, red, blue, blue, red, red]);

// selections: masks, combine, wand, lasso
const wpx = Uint32Array.of(red, red, blue, red, blue, blue, red, red, red); // 3x3
const wm = C.wand(wpx, 3, 3, 0, 0);
assert.deepEqual([...wm], [1, 1, 0, 1, 0, 0, 1, 1, 1]);
assert.equal(C.wand(wpx, 3, 3, 0, 0, 0, false).filter(v => v).length, 6);
const ws = C.maskSel(wm, 3, 3);
assert.deepEqual([ws.x, ws.y, ws.w, ws.h], [0, 0, 3, 3]);
assert.ok(C.inRect(ws, 0, 1) && !C.inRect(ws, 1, 1));
assert.deepEqual(C.maskSel(Uint8Array.of(0, 1, 1, 0), 2, 2), { x: 0, y: 0, w: 2, h: 2, m: Uint8Array.of(0, 1, 1, 0) });
const full = C.combineSel(ws, C.invertSel(ws, 3, 3), 'add', 3, 3);
assert.deepEqual(full, { x: 0, y: 0, w: 3, h: 3 });
assert.equal(C.combineSel(full, full, 'subtract', 3, 3), null);
assert.deepEqual(C.combineSel(full, { x: 1, y: 1, w: 5, h: 5 }, 'intersect', 3, 3), { x: 1, y: 1, w: 2, h: 2 });
assert.deepEqual(C.moveSel({ x: 1, y: 0, w: 2, h: 1 }, 1, 0, 3, 3), { x: 2, y: 0, w: 1, h: 1 });
const tri = C.polygonMask([{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 0, y: 4 }], 5, 5);
assert.equal(tri[0] + tri[4] + tri[20], 3);
assert.equal(tri[24], 0);
// fill with tolerance, global
const tf = Uint32Array.of(C.rgba(10, 10, 10), C.rgba(14, 10, 10), 0, C.rgba(12, 12, 12));
C.fill(tf, 2, 2, 0, 0, red, null, 5);
assert.deepEqual([...tf], [red, red, 0, red]);
const gf = Uint32Array.of(blue, 0, 0, blue);
C.fill(gf, 2, 2, 0, 0, red, null, 0, false);
assert.deepEqual([...gf], [red, 0, 0, red]);

// masked move only moves the masked pixels
const mm = Uint32Array.of(red, blue, 0, 0);
C.shift(mm.slice(), 2, 2, { x: 0, y: 0, w: 2, h: 1, m: Uint8Array.of(1, 0) }, 0, 1, mm);
assert.deepEqual([...mm], [0, blue, red, 0]);

// selection flip / rotate / copy
const fs = Uint32Array.of(red, blue, 0, 0, 0, 0); // 3x2
assert.deepEqual(C.flipSel(fs, 3, 2, { x: 0, y: 0, w: 2, h: 1 }, 'h'), { x: 0, y: 0, w: 2, h: 1 });
assert.deepEqual([...fs], [blue, red, 0, 0, 0, 0]);
const rs = Uint32Array.of(0, 0, 0, red, blue, grey, 0, 0, 0); // 3x3, turn the middle row upright around its centre
assert.deepEqual(C.rotateSel(rs, 3, 3, { x: 0, y: 1, w: 3, h: 1 }, true), { x: 1, y: 0, w: 1, h: 3 });
assert.deepEqual([...rs], [0, red, 0, 0, blue, 0, 0, grey, 0]);
assert.deepEqual([...C.copySel(wpx, 3, 3, ws).px].filter(v => v).length, 6);

// pixel-level effects
const ol = new Uint32Array(9); ol[4] = red;
C.outline(ol, 3, 3, null, blue);
assert.deepEqual([...ol], [0, blue, 0, blue, red, blue, 0, blue, 0]);
const inv = Uint32Array.of(C.rgba(255, 0, 0, 200), 0);
C.invertColors(inv, 2, 1, null);
assert.deepEqual([...inv], [C.rgba(0, 255, 255, 200), 0]);
const q = Uint32Array.of(C.rgba(250, 10, 10), C.rgba(5, 5, 30));
C.quantize(q, 2, 1, null, ['#ff0000', '#000000']);
assert.deepEqual([...q], [red, C.rgba(0, 0, 0)]);
const rc = Uint32Array.of(red, blue);
C.replaceColor(rc, 2, 1, null, red, blue);
assert.deepEqual([...rc], [blue, blue]);
const hs = Uint32Array.of(red);
C.adjustHsv(hs, 1, 1, null, 120, 0, 0);
assert.equal(hs[0], C.rgba(0, 255, 0));
C.adjustHsv(hs, 1, 1, null, 0, -100, 0);
assert.equal(hs[0], C.rgba(255, 255, 255));

// gradients: dithered ends are pure, smooth middle is in between
const gc = new Uint32Array(8);
C.gradient(gc, new Uint32Array(8), 8, 1, 0, 0, 7, 0, red, blue);
assert.equal(gc[0], red); assert.equal(gc[7], blue);
C.gradient(gc, new Uint32Array(8), 8, 1, 0, 0, 7, 0, C.rgba(0, 0, 0), C.rgba(255, 255, 255), { dither: false });
assert.ok((gc[3] & 255) > 50 && (gc[3] & 255) < 200);

// round brush, wrap, pixel-perfect undab
const rb = new C.Stroke(new Uint32Array(25), 5, 5);
rb.dab(2, 2, 3, red, false, { round: true });
assert.equal(rb.cel.filter(v => v).length, 5); // a plus
const wr = new C.Stroke(new Uint32Array(9), 3, 3);
wr.dab(0, 0, 2, red, false, { wrap: true });
assert.equal(wr.cel[8], red);
wr.undab(0, 0);
assert.equal(wr.cel[0], 0);
const ink = new C.Stroke(new Uint32Array(16), 4, 4);
ink.dab(2, 2, 4, red, false, { ink: (x, y) => C.dithered(x, y, 8) ? red : null });
assert.equal(ink.cel.filter(v => v).length, 8);

// palettes
assert.ok(Object.values(C.PALETTES).every(p => p.length >= 2 && p.every(h => /^#[0-9a-f]{6}$/.test(h))));
assert.deepEqual(C.parsePalette('GIMP Palette\nName: x\n#\n255   0   0\tred\n  0 0 255 blue\n'), ['#ff0000', '#0000ff']);
assert.deepEqual(C.parsePalette('JASC-PAL\n0100\n2\n255 0 0\n0 255 0\n'), ['#ff0000', '#00ff00']);
assert.deepEqual(C.parsePalette('ff0000\n00FF00\n'), ['#ff0000', '#00ff00']);
assert.deepEqual(C.parsePalette(C.toGpl('t', ['#12abef', '#000000'])), ['#12abef', '#000000']);
assert.throws(() => C.parsePalette('nothing here'), /no colors/);
assert.deepEqual(C.extractPalette([Uint32Array.of(red, red, blue, 0)]), ['#ff0000', '#0000ff']);
assert.equal(C.extractPalette([Uint32Array.from({ length: 300 }, (_, i) => C.rgba(i % 256, i >> 1 & 255, 7))], 16).length, 16);
assert.deepEqual(C.ramp(C.rgba(0, 0, 0), C.rgba(255, 255, 255), 3), [C.rgba(0, 0, 0), C.rgba(128, 128, 128), C.rgba(255, 255, 255)]);
const sr = C.shadeRamp(C.rgba(200, 60, 60), 5);
assert.equal(sr.length, 5);
assert.ok(sr.every((c, i) => !i || C.luma(c) > C.luma(sr[i - 1])));
assert.deepEqual(C.sortPalette(['#ffffff', '#000000', '#808080'], 'light'), ['#000000', '#808080', '#ffffff']);

// spritesheet grid
const gd = C.newDoc(1, 1);
gd.frames[0][0][0] = red;
C.addFrame(gd, 1); C.addFrame(gd, 2, 0);
const g2 = C.sheet(gd, 2);
assert.deepEqual([g2.w, g2.h, ...g2.px], [2, 2, red, 0, red, 0]);
assert.deepEqual([...C.scalePx(Uint32Array.of(red, blue), 2, 1, 2)], [red, red, blue, blue, red, red, blue, blue]);

// gif: well-formed container
const gif = C.encodeGif([Uint32Array.of(red, blue, 0, red), Uint32Array.of(0, 0, blue, blue)], 2, 2, 100);
assert.equal(String.fromCharCode(...gif.subarray(0, 6)), 'GIF89a');
assert.equal(gif.at(-1), 0x3b);
if (process.env.GIF_OUT) (await import('node:fs')).writeFileSync(process.env.GIF_OUT, C.encodeGif(
  Array.from({ length: 3 }, (_, f) => Uint32Array.from({ length: 64 * 48 }, (_, i) => (i + f * 7) % 5 ? C.rgba((i * 7) & 255, (i >> 3) & 255, f * 80) : 0)), 64, 48, 120));

// old projects (no opacity/blend/lock) load with defaults
const old = C.fromJSON(JSON.stringify({ w: 1, h: 1, layers: [{ name: 'a', visible: true }], frames: [['AAAAAA==']] }));
assert.deepEqual(old.layers[0], { name: 'a', visible: true, locked: false, opacity: 255, blend: 'normal' });

// blend modes: known values on opaque pixels
const g1 = v => C.rgba(v, v, v), bl = (m, d, s) => C.blend(g1(d), g1(s), m, 255) & 255;
assert.equal(bl('color burn', 128, 0), 0); assert.equal(bl('color burn', 255, 100), 255);
assert.equal(bl('color dodge', 100, 255), 255); assert.equal(bl('color dodge', 0, 100), 0);
assert.equal(bl('reflect', 0, 100), 0); assert.equal(bl('glow', 100, 0), 0);
assert.equal(bl('negation', 255, 255), 0); assert.equal(bl('negation', 0, 255), 255); assert.equal(bl('xor', 170, 255), 85);

// flatten keeps the picture
{
  const d = C.newDoc(2, 1); C.addLayer(d, 1); d.frames[0][0].set([red, red]); d.frames[0][1].set([blue, 0]);
  const was = C.composite(d, 0); C.flattenDoc(d);
  assert.equal(d.layers.length, 1); assert.deepEqual(d.frames[0][0], was); assert.equal(C.flattenDoc(d), false);
}
// smooth resize: a flat color stays flat, halving averages, transparent pixels don't darken
assert.ok(C.resamplePx(new Uint32Array(9).fill(red), 3, 3, 7, 5).every(c => c === red));
assert.ok(C.resamplePx(new Uint32Array(49).fill(red), 7, 7, 3, 2).every(c => c === red));
assert.deepEqual([...C.resamplePx(Uint32Array.of(g1(0), g1(200)), 2, 1, 1, 1)], [g1(100)]);
assert.deepEqual([...C.resamplePx(Uint32Array.of(red, 0), 2, 1, 1, 1)], [C.withAlpha(red, 128)]);

// shapes: all stay in their box, touch every side of it, and filling covers the outline
for (const name of Object.keys(C.SHAPES)) {
  const out = new Set(), full = new Set(), xs = [], ys = [];
  C.shape(name, 2, 3, 22, 21, (x, y) => { out.add(x + ',' + y); xs.push(x); ys.push(y); }, false);
  C.shape(name, 2, 3, 22, 21, (x, y) => full.add(x + ',' + y), true);
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [2, 22, 3, 21], name);
  assert.ok([...out].every(k => full.has(k)) && full.size > out.size, name);
}
// curve: hits both ends and the bend point, no gaps
{
  const p = []; C.curve({ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 10, y: 8 }, (x, y) => p.push([x, y]));
  assert.deepEqual(p[0], [0, 0]); assert.deepEqual(p.at(-1), [20, 0]); assert.ok(p.some(q => q[0] === 10 && q[1] === 8));
  assert.ok(p.every((q, i) => !i || Math.max(Math.abs(q[0] - p[i - 1][0]), Math.abs(q[1] - p[i - 1][1])) <= 1));
}
// affine transform: identity, exact quarter turn, whole-pixel move, doubling; what's underneath the lifted pixels is cleared
{
  const src = new Uint32Array(64), o = new Uint32Array(64), box = { x: 2, y: 2, w: 2, h: 2 };
  src[2 * 8 + 2] = red; src[2 * 8 + 3] = blue; src[0] = blue;
  assert.deepEqual({ ...C.xform(src, 8, 8, box, C.IDENT, o) }, { ...C.maskSel(C.selMask(box, 8, 8), 8, 8) }); assert.deepEqual(o, src);
  C.xform(src, 8, 8, box, C.matAbout(3, 3, 90), o);
  assert.equal(o[2 * 8 + 3], red); assert.equal(o[3 * 8 + 3], blue); assert.equal(o[2 * 8 + 2], 0); assert.equal(o[0], blue);
  C.xform(src, 8, 8, box, [1, 0, 0, 1, 3, 1], o);
  assert.equal(o[3 * 8 + 5], red); assert.equal(o.filter(c => c).length, 3);
  const s2 = C.xform(src, 8, 8, box, C.matAbout(2, 2, 0, 2), o);
  assert.equal(o.filter(c => c === red).length, 4); assert.equal(s2.w, 4);
  assert.equal(C.xform(src, 8, 8, box, [1, 0, 0, 1, 50, 0], o), null);
}
// gradients: each type starts at c0 under the first point; radial, diamond and reflected are symmetric
for (const type of Object.keys(C.GRADIENTS)) {
  const o = new Uint32Array(81), at = (x, y) => o[y * 9 + x];
  C.gradient(o, new Uint32Array(81), 9, 9, 4, 4, 8, 4, g1(0), g1(255), { type, dither: false });
  assert.equal(at(4, 4), g1(0), type);
  if (type !== 'spiral' && type !== 'conical') assert.equal(at(8, 4), g1(255), type);
  if (!['linear', 'spiral', 'conical'].includes(type)) assert.equal(at(2, 4), at(6, 4), type);
}

// curves: identity, monotone, through its points
assert.deepEqual(curveTable([[0, 0], [255, 255]]), Array.from({ length: 256 }, (_, i) => i));
{ const t = curveTable([[0, 0], [100, 180], [255, 255]]); assert.equal(t[100], 180); assert.ok(t.every((v, i) => !i || v >= t[i - 1])); }

// every effect: right size, input untouched, repeatable, no crash on tiny or empty cels, and (at its defaults) actually does something
{
  const W = 24, H = 16, src = Uint32Array.from({ length: W * H }, (_, i) => i % 7 ? C.rgba(i * 5 % 200 + 20, i * 11 % 256, i * 3 % 256, i % 5 ? 255 : 120) : 0);
  const env = { fg: red, bg: blue }, neutral = ['brightness', 'curves', 'exposure', 'hueSat', 'levels', 'temperature', 'redEye', 'autoLevel'];
  assert.equal(new Set(EFFECTS.map(e => e.id)).size, EFFECTS.length);
  for (const e of EFFECTS) {
    const v = Object.fromEntries((e.fields ?? []).map(f => [f.k, f.value])), copy = src.slice(), a = e.fn(src, W, H, v, env);
    assert.ok(a instanceof Uint32Array && a.length === src.length, e.id);
    assert.deepEqual(src, copy, e.id + ' changed its input');
    assert.deepEqual(e.fn(src, W, H, v, env), a, e.id + ' is not repeatable');
    if (!neutral.includes(e.id)) assert.ok(a.some((c, i) => c !== src[i]), e.id + ' did nothing');
    e.fn(new Uint32Array(1), 1, 1, v, env); e.fn(new Uint32Array(W * H), W, H, v, env);
    for (const side of ['min', 'max']) e.fn(src, W, H, Object.fromEntries((e.fields ?? []).map(f => [f.k, f[side] ?? f.value])), env);
  }
  const fx = (id, px, v) => [...EFFECTS.find(e => e.id === id).fn(Uint32Array.from(px), px.length, 1, v, env)];
  for (const id of ['brightness', 'exposure', 'levels', 'temperature']) { // neutral settings change nothing
    const e = EFFECTS.find(x => x.id === id), v = Object.fromEntries(e.fields.map(f => [f.k, f.value]));
    assert.deepEqual(e.fn(src, W, H, v, env), src, id);
  }
  assert.deepEqual(fx('invert', [g1(10)]), [g1(245)]);
  assert.deepEqual(fx('threshold', [g1(127), g1(128)], { t: 128 }), [g1(0), g1(255)]);
  assert.deepEqual(fx('posterize', [g1(10), g1(200)], { n: 2 }), [g1(0), g1(255)]);
  assert.deepEqual(fx('autoLevel', [g1(50), g1(100)]), [g1(0), g1(255)]);
  assert.deepEqual(fx('shadow', [red, 0, 0], { x: 1, y: 0, r: 0, o: 100, c: '#000000' }), [red, g1(0), 0]);
  assert.deepEqual(fx('median', [g1(9), g1(5), g1(200)], { r: 1, p: 50 }).slice(1, 2), [g1(9)]);
  assert.deepEqual(['0', '100'].map(p => fx('median', [g1(9), g1(5), g1(200)], { r: 1, p: +p })[1]), [g1(5), g1(200)]);
  assert.deepEqual(fx('pixelate', [g1(0), g1(100)], { s: 2 }), [g1(50), g1(50)]);
}

console.log('ok');
