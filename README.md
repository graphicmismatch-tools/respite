# Respite

A weird little Aseprite-style pixel art editor for Android tablets (and anything with a browser).

- Project manager home screen: thumbnails, rename, duplicate, delete, autosave
- 23 tools: pencil, eraser, fill (tolerance, contiguous or global), gradients (linear, reflected, diamond, radial, conical, spiral; dithered or smooth),
  line, bendable curve, rectangle, ellipse, 19 more shapes (outline, filled or both), text, eyedropper, spray, dither brush, palette shading,
  clone stamp, recolor, rectangle/ellipse/lasso/magic-wand selections (replace, add, subtract, intersect), move selection outline, pan
- Move tool with stretch and rotate handles that always work from the original pixels, so repeated transforms don't degrade them
- Square or round brushes up to 32px, pixel-perfect strokes, mirror symmetry on either axis, tile mode for seamless textures
- Pen pressure (size and/or opacity, adjustable curve), palm rejection, fingers and passive styluses welcome
- Layers with opacity, 15 blend modes, lock, duplicate and merge down; frames with tinted multi-frame onion skin, loop or ping-pong playback
- Cut/copy/paste (as a new layer), including images to and from other apps; flip and rotate selections, copy merged, paste as new sprite, canvas size, resize (sharp or smooth), crop, trim, flatten, flip/rotate canvas
- 50 adjustments and effects with live preview, inside the selection, per frame or across the animation: curves, levels, hue/saturation, posterize,
  blurs, distortions, noise, clouds, fractals, emboss, drop shadow, outline, snap to palette and more; Ctrl+F repeats the last one
- History panel: tap any step to go back or forward to it
- Palette library (PICO-8, Sweetie 16, DawnBringer 16/32, Endesga 32, Game Boy and more), import/export .gpl/.pal/.hex, palette from sprite or image,
  sorting, FG→BG ramps and hue-shifted shade ramps, recent colors
- Aseprite-style color picker with FG/BG, HSV/RGB sliders
- Layouts: floating, resizable panels that snap together, six presets (including left-handed and animation), save your own, panel size and opacity,
  lock, focus mode (Tab). On phones the panels dock under the canvas: reorder or hide them and drag the divider
- Import PNGs, spritesheets and images as layers; export frames (PNG, JPEG, WebP), all frames, spritesheet grids and animated GIFs at any scale
- Everyday controls up front, the rest one tap away: related tools share a button (tap it again or hold it), and ⋯ menus hold the less common actions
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

## Releases

GitHub Actions builds everything:

- **Started by hand** (`ci.yml`, Actions → CI → Run workflow): runs the tests and builds a debug APK, downloadable from the run's artifacts.
- **Every `v*` tag** (`release.yml`) builds a release APK, an AAB for the Play Store and a zip of the web version,
  and publishes them as a GitHub release. Tags with a suffix (`v1.2.0-beta.1`) become pre-releases.

To cut a release, bump the version and push the tag (the tag has to match `package.json`):

```sh
npm version patch          # or minor / major / prerelease; commits and tags vX.Y.Z
git push --follow-tags
```

The Android `versionCode` comes from the tag: `major * 10000 + minor * 100 + patch`.

Signing uses four repository secrets (Settings → Secrets and variables → Actions):

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | your keystore, `base64 -w0 release.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key password |

Make a keystore once with `keytool -genkeypair -v -keystore release.jks -keyalg RSA -keysize 4096 -validity 10000 -alias respite`
and keep it safe: Android only accepts updates signed with the same key. Without the secrets, releases still
publish, with a debug-signed APK that's fine for sideloading.

## License

MIT © graphicmismatch. Bundled icons and fonts are credited in [NOTICE](NOTICE).
