# booscii

### [Use booscii live →](https://sofikuw.is-not-a.dev/booscii/)

**Turn an Android `bootanimation.zip` into a colour-graded ASCII boot animation, right in the browser.**

Drop in an archive, tune the glyphs and colour, preview the real loop timing, and download a ready-to-flash zip with ASCII PNG frames and a preserved `desc.txt`. No uploads, no server, no account.

![booscii landing page](docs/landing.png)

## Highlights

- **Stays on your device.** Unpacking, frame decoding, ASCII rendering and re-zipping all run in the tab. Close it and nothing is left behind.
- **Built around `desc.txt`.** Reads `p`, `c` and `f` parts, loop counts, pauses and per-part background colours. Exports keep the recipe intact, with Unix line endings and a trailing newline.
- **Real styling controls.** Four character ramps, five palettes, 36–180 columns, plus brightness, contrast, saturation and gamma.
- **Live preview.** Play or scrub the converted animation with its actual timing, switch between ASCII and original frames, and jump straight to any part from the ribbon or recipe list.
- **A valid export.** Frames are re-rendered as full-resolution PNGs at the folder and filename paths Android expects. The archive is written with STORE (no compression).
- **Nothing lost along the way.** `audio.wav`, `trim.txt`, `$SYSTEM` resources and other non-frame files are copied byte-for-byte; extras and normalization changes are called out in the recipe notes.
- **Friendly failure states.** Missing `desc.txt`, bad headers, unknown part types, empty part folders, corrupt images, oversized archives and non-zip files all report exactly what went wrong without leaving the landing page.

![booscii studio](docs/studio.png)

## Run locally

The hosted app lives at **<https://sofikuw.is-not-a.dev/booscii/>**. To run your own copy, there is no build step and nothing to install — serve the folder over HTTP:

```sh
python3 -m http.server 8137 --bind 127.0.0.1
```

Open <http://127.0.0.1:8137/>. Any static file server works; ES modules do not load from `file://`.

No zip handy? Choose **Try the demo animation** to load the bundled `samples/demo-bootanimation.zip`.

## How it works

1. **Unpack.** The zip is read locally. `desc.txt` is parsed and validated, a single wrapping root folder is unwrapped when present, and every referenced frame is decoded. Junk files such as `__MACOSX` and `.DS_Store` are ignored.
2. **Grade.** Each frame is averaged into a small glyph grid, graded and mapped onto the chosen character ramp, then drawn at full source resolution with JetBrains Mono.
3. **Preview.** The recipe expands into a scrubable timeline: intro, loops, pauses and outro. Selecting a part jumps to its first frame.
4. **Export.** Every source frame is re-rendered as a PNG and added to a new zip alongside the normalized descriptor and untouched extras. The download is named `<source-name>-ascii.zip`.

## Export contract

| Item | Guarantee |
| --- | --- |
| `desc.txt` | Preserved in order with `\n` line endings and a trailing newline. UTF-8 BOM and CRLF are cleaned up. |
| Frame paths | Same part folder and filename as the source, rendered at the width × height declared in `desc.txt`. |
| Extras | Non-frame files, including `$SYSTEM` entries, are copied byte-for-byte. |
| Archive | Entries are stored uncompressed (`STORE`) with `desc.txt` and part folders at the zip root. |
| Output name | `<source-name>-ascii.zip`. |

The normalized `desc.txt` is also what the recipe notes describe, so any cleanup or preservation warning is visible before export.

## Preview vs. export

Some `desc.txt` values are impractical to play in a browser preview. Booscii expands them into a finite timeline and says so in the recipe panel:

- A part with `count 0` plays for **3 cycles** in the preview. On export, `count 0` is preserved unchanged.
- Counted repeats above **8×** are previewed at 8×.
- Pauses longer than **300 frames** are previewed at 300 frames.

The export always uses the original count and pause values from `desc.txt`, never the preview caps.

## Limits

- Maximum archive size: **400 MB**.
- Maximum frames per archive: **500**.
- Audio and other extras are preserved in the export, but are not played or previewed.
- Each opened archive starts with default style settings.
- Booscii produces the zip; flashing or installing it on a device is up to you.

## Browser support

Booscii needs ES modules, Canvas 2D and `createImageBitmap`. It is tested in Firefox, and the layout adapts to desktop, tablet and phone widths. The font files, demo archive and zip library are bundled, so the app makes no external network requests.

Reduced-motion preference is respected: transitions are disabled, the landing demo renders one still frame, and the studio does not autoplay.

## Project structure

```text
index.html            single-page shell: landing, studio, overlays, icon sprite
css/
  base.css            tokens, header, buttons, overlays, toasts, footer
  landing.css         landing page
  studio.css          studio workspace
src/
  format.js           desc.txt parsing/normalisation, timeline, formatting helpers
  loader.js           validation, archive unpacking, frame decoding
  renderer.js         glyph ramps, palettes, glyph-atlas frame renderer
  preview.js          canvas player, timeline and transport
  exporter.js         frame re-render and STORE zip assembly
  demo.js             landing page live ASCII torus
  schedule.js         cooperative main-thread yielding
  app.js              UI wiring and state
samples/
  demo-bootanimation.zip
tools/
  make_demo.py        regenerates the bundled demo (optional; needs Pillow and NumPy)
vendor/
  jszip.min.js
assets/
  favicon.svg
  fonts/
docs/
  landing.png
  studio.png
```

## Regenerating the demo

The bundled demo is a procedurally generated 480 × 800 orbital glow animation at 24 fps: 14 intro frames, a 28-frame infinite loop and a 12-frame outro.

```sh
python3 tools/make_demo.py
```

This needs Python with Pillow and NumPy. The site itself has no Python dependency at runtime.

## Design notes

The interface is a night-shift instrument panel: graphite surfaces, warm off-white text and one amber phosphor accent. The live ASCII render is the only place where colour accumulates. DM Sans carries the interface; JetBrains Mono carries paths, numbers and timings. The brand mark is the `>_` prompt, reused in the favicon and the landing-page caret.

## License

Released under the [MIT License](LICENSE).
