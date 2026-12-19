# Respite

A weird little Aseprite-style pixel art editor for Android tablets (and anything with a browser).

- Project manager home screen: thumbnails, rename, duplicate, delete, autosave
- 16 tools: pencil, eraser, fill (tolerance, contiguous or global), dithered/smooth linear & radial gradients, line, rectangle,
  ellipse (outline or filled, Shift to constrain), eyedropper, spray, dither brush, palette shading, move, rectangle/lasso/magic-wand
  selections (replace, add, subtract, intersect), pan
- Square or round brushes up to 32px, pixel-perfect strokes, mirror symmetry on either axis, tile mode for seamless textures
- Pen pressure (size and/or opacity, adjustable curve), palm rejection, fingers and passive styluses welcome
- Layers with opacity, 9 blend modes, lock, duplicate and merge down; frames with tinted multi-frame onion skin, loop or ping-pong playback
- Cut/copy/paste (as a new layer), flip and rotate selections, canvas size, scale, crop, trim, flip/rotate canvas
- Effects with live preview, per frame or across the animation: outline, hue/saturation/value, replace color, snap to palette (with dithering), desaturate, invert
- Palette library (PICO-8, Sweetie 16, DawnBringer 16/32, Endesga 32, Game Boy and more), import/export .gpl/.pal/.hex, palette from sprite or image,
  sorting, FG→BG ramps and hue-shifted shade ramps, recent colors
- Aseprite-style color picker with FG/BG, HSV/RGB sliders
- Floating, resizable panels on tablets (plus a live preview window); docked panels on phones
- Import PNGs, spritesheets and images as layers; export frames, all frames, spritesheet grids and animated GIFs at any scale
- Keyboard shortcuts for everything (menu → Shortcuts & gestures)
Plain HTML/Canvas/JS in `www/`, no build step. Wrapped for Android with [Capacitor](https://capacitorjs.com).

## Run

```sh
npm install
npm test          # core logic checks
npm run serve     # browser version at http://localhost:8080
JAVA_HOME=/path/to/jdk-21 npm run apk   # debug APK in android/app/build/outputs/apk/debug/
```

The Android build needs JDK 21 and an Android SDK (`android/local.properties` → `sdk.dir=...`).

## License

MIT © graphicmismatch. Bundled icons and fonts are credited in [NOTICE](NOTICE).
