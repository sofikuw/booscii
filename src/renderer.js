/**
 * ASCII frame renderer.
 *
 * One source bitmap goes in; one canvas comes out. The source is averaged to
 * a small "glyph grid" (cols × rows), every cell is colour-graded and mapped
 * to a glyph from the selected ramp, and the glyphs are drawn at full frame
 * resolution with JetBrains Mono.
 *
 * Glyphs are rasterised once per (ramp, cell size) into a tiny alpha atlas and
 * then composited straight into a pixel buffer. That is roughly 3× faster than
 * calling fillText once per cell and keeps live re-grading responsive.
 */

import { hexToRgb } from './format.js';

/** Character ramps ordered darkest → densest. */
export const CHARSETS = [
  { id: 'classic', label: 'Classic', ramp: ' .:-=+*#%@', preview: '.:-=+*#%@' },
  {
    id: 'fine',
    label: 'Fine',
    ramp: " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$",
    preview: 'Il~+_-?}{1)',
  },
  { id: 'bold', label: 'Bold', ramp: ' .:+#@', preview: '.:+#@' },
  { id: 'shades', label: 'Shades', ramp: ' ░▒▓█', preview: '░▒▓█' },
];

/** Colour treatments. `low` → `high` ramps use the cell's graded luminance. */
export const PALETTES = [
  {
    id: 'color',
    label: 'True color',
    swatch: 'linear-gradient(90deg,#ff8066 0 25%,#ffd166 25% 50%,#63e6a6 50% 75%,#65c8ff 75% 100%)',
    low: null,
    high: null,
    bg: null,
  },
  {
    id: 'phosphor',
    label: 'Phosphor',
    swatch: 'linear-gradient(90deg,#10341c 0 34%,#2ecc71 34% 67%,#b0ff8e 67% 100%)',
    low: [16, 52, 28],
    high: [176, 255, 142],
    bg: [3, 10, 6],
  },
  {
    id: 'amber',
    label: 'Amber',
    swatch: 'linear-gradient(90deg,#401e08 0 34%,#e08a2c 34% 67%,#ffd17d 67% 100%)',
    low: [64, 30, 8],
    high: [255, 209, 125],
    bg: [12, 7, 2],
  },
  {
    id: 'ice',
    label: 'Ice',
    swatch: 'linear-gradient(90deg,#0e304c 0 34%,#3ba7dc 34% 67%,#aeeaff 67% 100%)',
    low: [14, 48, 76],
    high: [174, 234, 255],
    bg: [3, 9, 15],
  },
  {
    id: 'mono',
    label: 'Mono',
    swatch: 'linear-gradient(90deg,#3a3935 0 34%,#8a8983 34% 67%,#faf7ee 67% 100%)',
    low: [58, 57, 53],
    high: [250, 247, 238],
    bg: [8, 8, 7],
  },
];

/** The grade every new project starts with. */
export const DEFAULT_GRADE = {
  brightness: 0,
  contrast: 4,
  saturation: 106,
  gamma: 1.0,
};

export const COLS_MIN = 36;
export const COLS_MAX = 180;

// JetBrains Mono advances 0.6em and sits on a 1.06 line box. Keeping these
// constants in sync with the font measurement makes columns line up cleanly.
const CHAR_ADVANCE = 0.6;
const LINE_HEIGHT = 1.06;
export const CELL_ASPECT = CHAR_ADVANCE / LINE_HEIGHT;

const FONT_STACK = '"JetBrains Mono", "DejaVu Sans Mono", "Liberation Mono", monospace';
const glyphFont = (px) => `500 ${px}px ${FONT_STACK}`;

// Typed-array pixel packing is only a shift away on little-endian hosts;
// every current browser platform is, but keep the big-endian branch honest.
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function charsetById(id) {
  return CHARSETS.find((c) => c.id === id) || CHARSETS[0];
}

export function paletteById(id) {
  return PALETTES.find((p) => p.id === id) || PALETTES[0];
}

export function clampCols(cols) {
  const n = Number(cols);
  if (!Number.isFinite(n)) return 72;
  return Math.round(clamp(n, COLS_MIN, COLS_MAX));
}

/**
 * Pick a starting column count that stays readable for the frame's aspect.
 * Portrait boot animations get fewer columns so glyphs don't turn to dust.
 */
export function defaultColsFor(width, height) {
  const aspect = width / Math.max(1, height);
  const base = 90 * Math.pow(Math.min(1, aspect), 0.34);
  return clampCols(Math.round(base));
}

export function defaultSettingsFor(width, height) {
  return {
    cols: defaultColsFor(width, height),
    charset: 'classic',
    palette: 'color',
    ...DEFAULT_GRADE,
  };
}

export function computeGrid(width, height, cols) {
  const c = clampCols(cols);
  const rows = Math.max(4, Math.round(c * (height / Math.max(1, width)) * CELL_ASPECT));
  return { cols: c, rows };
}

/** Background RGB for the ASCII output (palette-tinted, or the part colour). */
export function backgroundFor(part, settings) {
  const palette = paletteById(settings.palette);
  if (palette.bg) return palette.bg;
  const rgb = hexToRgb(part?.bg || '#000000');
  return [rgb.r, rgb.g, rgb.b];
}

/** Background RGB when the original source frame is shown in the preview. */
export function sourceBackgroundFor(part) {
  const rgb = hexToRgb(part?.bg || '#000000');
  return [rgb.r, rgb.g, rgb.b];
}

export function rgbCss([r, g, b]) {
  return `rgb(${r},${g},${b})`;
}

// ------------------------------------------------------------- glyph atlas

// key → { gw, gh, glyphs: [{ xs, ys, alphas }] } where each glyph is a sparse
// list of anti-aliased coverage pixels (alpha only — colour is applied later).
const atlasCache = new Map();
const ATLAS_CACHE_LIMIT = 32;

function glyphAtlasFor(charset, fontPx, cellW, cellH) {
  const gw = Math.max(1, Math.round(cellW));
  const gh = Math.max(1, Math.round(cellH));
  const key = `${charset.id}|${fontPx.toFixed(3)}|${gw}x${gh}`;
  const cached = atlasCache.get(key);
  if (cached) return cached;

  const off = document.createElement('canvas');
  off.width = gw;
  off.height = gh;
  const octx = off.getContext('2d', { willReadFrequently: true });
  octx.font = glyphFont(fontPx);
  octx.textAlign = 'center';
  octx.textBaseline = 'middle';
  octx.fillStyle = '#ffffff';

  const chars = Array.from(charset.ramp);
  const glyphs = [];
  for (const ch of chars) {
    octx.clearRect(0, 0, gw, gh);
    if (ch !== ' ') octx.fillText(ch, gw / 2, gh / 2 + cellH * 0.02);
    const pixels = octx.getImageData(0, 0, gw, gh).data;
    const xs = [];
    const ys = [];
    const alphas = [];
    for (let y = 0; y < gh; y += 1) {
      const row = y * gw;
      for (let x = 0; x < gw; x += 1) {
        const alpha = pixels[(row + x) * 4 + 3];
        if (alpha !== 0) {
          xs.push(x);
          ys.push(y);
          alphas.push(alpha);
        }
      }
    }
    glyphs.push({
      xs: Uint8Array.from(xs),
      ys: Uint8Array.from(ys),
      alphas: Uint8Array.from(alphas),
    });
  }

  const atlas = { gw, gh, glyphs, chars };
  if (atlasCache.size >= ATLAS_CACHE_LIMIT) atlasCache.clear();
  atlasCache.set(key, atlas);
  return atlas;
}

// ---------------------------------------------------------------- buffers

// One reusable scratch canvas for down-sampling. Kept tiny (cols × rows).
let scratchCanvas = null;
let scratchCtx = null;

function getScratch(cols, rows) {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (scratchCanvas.width !== cols || scratchCanvas.height !== rows) {
    scratchCanvas.width = cols;
    scratchCanvas.height = rows;
  }
  return scratchCtx;
}

// One reusable output ImageData + Uint32 view, grown to the last frame size.
let pixelImage = null;
let pixelWords = null;

function getPixelBuffer(width, height) {
  if (!pixelImage || pixelImage.width !== width || pixelImage.height !== height) {
    pixelImage = new ImageData(width, height);
    pixelWords = new Uint32Array(pixelImage.data.buffer);
  }
  return pixelImage;
}

function packWord(r, g, b) {
  return LITTLE_ENDIAN
    ? (0xff000000 | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0;
}

/**
 * Render one source bitmap to an ASCII canvas.
 *
 * @param {ImageBitmap|HTMLCanvasElement|HTMLImageElement} bitmap
 * @param {number} width  Frame width declared by desc.txt.
 * @param {number} height Frame height declared by desc.txt.
 * @param {{bg?: string}} part
 * @param {object} settings
 * @param {{targetWidth?: number, targetHeight?: number, canvas?: HTMLCanvasElement}} [options]
 * @returns {HTMLCanvasElement}
 */
export function renderAsciiFrame(bitmap, width, height, part, settings, options = {}) {
  const outW = Math.max(1, Math.round(options.targetWidth ?? width));
  const outH = Math.max(1, Math.round(options.targetHeight ?? height));
  const { cols, rows } = computeGrid(width, height, settings.cols);
  const bg = backgroundFor(part, settings);

  // 1. Average the source down to one pixel per future glyph.
  const sctx = getScratch(cols, rows);
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  sctx.imageSmoothingEnabled = true;
  sctx.imageSmoothingQuality = 'high';
  sctx.fillStyle = rgbCss(bg);
  sctx.fillRect(0, 0, cols, rows);
  try {
    sctx.drawImage(bitmap, 0, 0, cols, rows);
  } catch {
    // A broken frame should never take down the whole render pass.
  }
  const data = sctx.getImageData(0, 0, cols, rows).data;

  // 2. Output geometry + colour treatment.
  const charset = charsetById(settings.charset);
  const palette = paletteById(settings.palette);
  const gradient = palette.low ? palette : null;

  const cellW = outW / cols;
  const cellH = outH / rows;
  const fontPx = Math.max(1, cellH / LINE_HEIGHT);
  const atlas = glyphAtlasFor(charset, fontPx, cellW, cellH);
  const rampLen = atlas.chars.length;
  const glyphs = atlas.glyphs;
  const { gw, gh } = atlas;

  // 3. Start from a clean background.
  const image = getPixelBuffer(outW, outH);
  const words = pixelWords;
  const [bgR, bgG, bgB] = bg;
  words.fill(packWord(bgR, bgG, bgB));

  // Cell origins are rounded once; glyph pixels are then blitted with a
  // bounds check so edge cells never bleed into a neighbouring row.
  const colX = new Int32Array(cols);
  for (let c = 0; c < cols; c += 1) colX[c] = Math.round(c * cellW);
  const rowY = new Int32Array(rows);
  for (let r = 0; r < rows; r += 1) rowY[r] = Math.round(r * cellH);

  // 4. Grade settings → local constants for the inner loop.
  const exposure = (settings.brightness / 100) * 0.45;
  const contrast = Math.pow(2, settings.contrast / 100);
  const gammaExp = 1 / Math.max(0.05, settings.gamma);
  const saturation = settings.saturation / 100;
  const useGamma = Math.abs(gammaExp - 1) > 0.001;
  const useSat = Math.abs(saturation - 1) > 0.001;

  for (let r = 0; r < rows; r += 1) {
    const y0 = rowY[r];
    const yLimit = Math.min(gh, outH - y0);
    const rowBase = r * cols * 4;

    for (let c = 0; c < cols; c += 1) {
      const i = rowBase + c * 4;

      let rr = data[i] / 255;
      let gg = data[i + 1] / 255;
      let bb = data[i + 2] / 255;

      // Exposure + contrast around mid-grey.
      rr = (rr + exposure - 0.5) * contrast + 0.5;
      gg = (gg + exposure - 0.5) * contrast + 0.5;
      bb = (bb + exposure - 0.5) * contrast + 0.5;
      rr = rr < 0 ? 0 : rr > 1 ? 1 : rr;
      gg = gg < 0 ? 0 : gg > 1 ? 1 : gg;
      bb = bb < 0 ? 0 : bb > 1 ? 1 : bb;

      if (useGamma) {
        rr = Math.pow(rr, gammaExp);
        gg = Math.pow(gg, gammaExp);
        bb = Math.pow(bb, gammaExp);
      }

      let luma = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;

      if (useSat) {
        rr = luma + (rr - luma) * saturation;
        gg = luma + (gg - luma) * saturation;
        bb = luma + (bb - luma) * saturation;
        rr = rr < 0 ? 0 : rr > 1 ? 1 : rr;
        gg = gg < 0 ? 0 : gg > 1 ? 1 : gg;
        bb = bb < 0 ? 0 : bb > 1 ? 1 : bb;
        luma = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
      }

      const glyphIndex = Math.min(rampLen - 1, Math.floor(luma * rampLen + 1e-6));
      const glyph = glyphs[glyphIndex];
      const count = glyph.xs.length;
      if (count === 0) continue; // space — background already painted

      let fr;
      let fg;
      let fb;
      if (gradient) {
        // Quantise luminance a touch so themed palettes stay smooth but cheap.
        const t = Math.round(clamp((luma - 0.03) / 0.97, 0, 1) * 48) / 48;
        fr = gradient.low[0] + (gradient.high[0] - gradient.low[0]) * t;
        fg = gradient.low[1] + (gradient.high[1] - gradient.low[1]) * t;
        fb = gradient.low[2] + (gradient.high[2] - gradient.low[2]) * t;
      } else {
        fr = rr * 255;
        fg = gg * 255;
        fb = bb * 255;
      }

      // 5-bit-per-channel quantisation: invisible on glyphs, kinder to PNGs.
      fr = Math.min(255, Math.round(fr / 8) * 8);
      fg = Math.min(255, Math.round(fg / 8) * 8);
      fb = Math.min(255, Math.round(fb / 8) * 8);

      const x0 = colX[c];
      const xLimit = Math.min(gw, outW - x0);
      const xs = glyph.xs;
      const ys = glyph.ys;
      const alphas = glyph.alphas;

      for (let k = 0; k < count; k += 1) {
        const gx = xs[k];
        const gy = ys[k];
        if (gx >= xLimit || gy >= yLimit) continue;
        const alpha = alphas[k];
        const inv = 255 - alpha;
        // Blend the glyph colour over the frame background with coverage alpha.
        const br = ((bgR * inv + fr * alpha) / 255) | 0;
        const bgc = ((bgG * inv + fg * alpha) / 255) | 0;
        const bbv = ((bgB * inv + fb * alpha) / 255) | 0;
        const idx = (y0 + gy) * outW + x0 + gx;
        words[idx] = LITTLE_ENDIAN
          ? (0xff000000 | (bbv << 16) | (bgc << 8) | br) >>> 0
          : ((br << 24) | (bgc << 16) | (bbv << 8) | 0xff) >>> 0;
      }
    }
  }

  // 5. Publish the pixel buffer to the canvas.
  const canvas = options.canvas || document.createElement('canvas');
  if (canvas.width !== outW) canvas.width = outW;
  if (canvas.height !== outH) canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** Target dimensions for the on-screen preview (never tiny, never huge). */
export function previewDimensions(width, height, maxDim = 960) {
  const scale = maxDim / Math.max(width, height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}
