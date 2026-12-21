/**
 * Android bootanimation format helpers.
 *
 * The on-disk format is documented by AOSP in
 * frameworks/base/cmds/bootanimation/FORMAT.md:
 *
 *   WIDTH HEIGHT FPS [PROGRESS]
 *   TYPE COUNT PAUSE PATH [FADE] [#RRGGBB [CLOCK1 [CLOCK2]]]
 *
 * This module only deals with the text descriptor and the preview timeline.
 * ZIP handling lives in loader.js / exporter.js, pixel work in renderer.js.
 */

export const PART_COLORS = [
  '#c9ff4a',
  '#6bdcff',
  '#ff8a66',
  '#c7a6ff',
  '#ffd166',
  '#5fe3a8',
  '#ff9bd2',
  '#9fd0ff',
];

/** Error type for problems a user can act on (bad zip, bad desc.txt, ...). */
export class BootError extends Error {
  constructor(message, code = 'boot-error') {
    super(message);
    this.name = 'BootError';
    this.code = code;
  }
}

/** @param {string} hex `#RRGGBB` or `RRGGBB` */
export function hexToRgb(hex) {
  const value = String(hex || '#000000').replace('#', '');
  const full = value.length === 3
    ? value.split('').map((c) => c + c).join('')
    : value.padEnd(6, '0').slice(0, 6);
  const num = Number.parseInt(full, 16);
  if (!Number.isFinite(num)) return { r: 0, g: 0, b: 0 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgbToHex(r, g, b) {
  const to = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

/** Make a relative archive path safe and predictable. */
export function safePath(path) {
  const parts = [];
  for (const piece of String(path).replace(/\\/g, '/').split('/')) {
    if (!piece || piece === '.') continue;
    if (piece === '..') {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(piece);
  }
  return parts.length ? parts.join('/') : null;
}

function normalizePartPath(raw) {
  let path = String(raw || '').trim().replace(/\\/g, '/');
  path = path.replace(/^(\.\/)+/, '').replace(/\/+$/, '').replace(/\/{2,}/g, '/');
  if (!path || path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return null;
  const clean = safePath(path);
  if (!clean || clean !== path) return null;
  return clean;
}

/**
 * Parse desc.txt into a validated descriptor.
 * @param {string} rawText
 */
export function parseDesc(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new BootError('desc.txt is empty. There is nothing to preview.', 'desc-empty');
  }

  const hadBom = rawText.charCodeAt(0) === 0xfeff;
  const cleanText = hadBom ? rawText.slice(1) : rawText;
  const hadCr = cleanText.includes('\r');
  const missingFinalNewline = !/[\r\n]$/.test(cleanText);
  const normalized = cleanText.replace(/\r\n?/g, '\n');
  const sourceLines = normalized.split('\n');
  while (sourceLines.length && sourceLines[sourceLines.length - 1] === '') sourceLines.pop();

  let header = null;
  let headerIndex = -1;
  const parts = [];
  const warnings = [];

  for (let i = 0; i < sourceLines.length; i += 1) {
    const line = sourceLines[i];
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (headerIndex === -1) {
      // AOSP has no comment syntax, but being tolerant here is harmless.
      if (trimmed.startsWith('#')) continue;
      const tokens = trimmed.split(/\s+/);
      if (tokens.length < 3 || tokens.length > 4) {
        throw new BootError(
          `desc.txt line ${i + 1} should start with "WIDTH HEIGHT FPS". Found "${trimmed}".`,
          'desc-header',
        );
      }
      const nums = tokens.map((t) => Number(t));
      if (nums.some((n) => !Number.isInteger(n))) {
        throw new BootError(
          `desc.txt line ${i + 1} should contain whole numbers for width, height and fps. Found "${trimmed}".`,
          'desc-header',
        );
      }
      const [width, height, fps, progress] = nums;
      if (width < 1 || height < 1 || fps < 1) {
        throw new BootError(
          `desc.txt has an invalid header (${width}×${height} @ ${fps} fps). Width, height and fps must be positive.`,
          'desc-header',
        );
      }
      header = { width, height, fps, progress: progress ?? null };
      headerIndex = i;
      continue;
    }

    if (trimmed.startsWith('$')) {
      warnings.push(`Special directive "${trimmed}" can’t be previewed and is left untouched in desc.txt.`);
      continue;
    } else if (trimmed.startsWith('#')) {
      // Tolerate comments / dynamic colour directives we do not need for preview.
      continue;
    }

    const tokens = trimmed.split(/\s+/);
    const type = tokens[0].charAt(0).toLowerCase();
    if (!['p', 'c', 'f'].includes(type)) {
      throw new BootError(
        `desc.txt line ${i + 1} has an unknown part type "${tokens[0]}". Expected p, c or f.`,
        'desc-part',
      );
    }
    if (tokens.length < 4) {
      throw new BootError(
        `desc.txt line ${i + 1} is incomplete. Expected "TYPE COUNT PAUSE PATH". Found "${trimmed}".`,
        'desc-part',
      );
    }
    const count = Number(tokens[1]);
    const pause = Number(tokens[2]);
    const path = normalizePartPath(tokens[3]);
    if (!Number.isInteger(count) || count < 0 || !Number.isInteger(pause) || pause < 0) {
      throw new BootError(
        `desc.txt line ${i + 1} has an invalid loop count or pause ("${tokens[1]}", "${tokens[2]}"). Both must be whole numbers ≥ 0.`,
        'desc-part',
      );
    }
    if (!path) {
      throw new BootError(
        `desc.txt line ${i + 1} points at an unsafe or empty folder ("${tokens[3]}").`,
        'desc-part',
      );
    }

    // Optional fields: FADE (only for f), #RRGGBB colour, then clock coordinates.
    let colour = null;
    for (let t = 4; t < tokens.length; t += 1) {
      if (type === 'f' && t === 4 && /^-?\d+$/.test(tokens[t])) continue;
      const match = /^#?([0-9a-fA-F]{6})$/.exec(tokens[t]);
      if (match) {
        colour = `#${match[1].toUpperCase()}`;
        break;
      }
    }

    parts.push({
      index: parts.length,
      type,
      count,
      pause,
      path,
      bg: colour || '#000000',
      bgExplicit: Boolean(colour),
      lineIndex: i,
      color: PART_COLORS[parts.length % PART_COLORS.length],
    });
  }

  if (headerIndex === -1) {
    throw new BootError('desc.txt is missing its "WIDTH HEIGHT FPS" header line.', 'desc-header');
  }
  if (!parts.length) {
    throw new BootError('desc.txt doesn’t define any animation parts (p or c lines).', 'desc-empty');
  }

  // AOSP wants Unix line endings and a final newline, so the rewritten file is
  // always normalised. Everything else in the file is preserved verbatim.
  const descOut = `${sourceLines.join('\n')}\n`;

  return {
    ...header,
    parts,
    warnings,
    descOut,
    normalized: { hadBom, hadCr, missingFinalNewline },
  };
}

/**
 * Expand desc.txt into a finite preview timeline.
 *
 * Real devices loop COUNT=0 parts until boot completes and then continue to
 * the outro. For preview we resolve that to a few cycles (3 by default) so the
 * whole recipe — intro, loop, outro — can be played and scrubbed.
 */
export function buildTimeline(project, options = {}) {
  const {
    infiniteLoops = 3,
    maxRepeats = 8,
    maxPauseFrames = 300,
  } = options;

  const steps = [];
  const segments = [];
  const notes = [];

  project.parts.forEach((part) => {
    let loops;
    if (part.count === 0) {
      loops = infiniteLoops;
      notes.push({
        kind: 'info',
        text: `“${part.path}” uses count 0 — it loops until boot finishes. Previewed for ${infiniteLoops} cycles.`,
      });
    } else if (part.count > maxRepeats) {
      loops = maxRepeats;
      notes.push({
        kind: 'warn',
        text: `“${part.path}” repeats ${part.count}× on device. Preview is capped at ${maxRepeats}×.`,
      });
    } else {
      loops = part.count;
    }

    const start = steps.length;
    for (let r = 0; r < loops; r += 1) {
      for (const frame of part.frames) {
        steps.push({ frameId: frame.id, frame, partIndex: part.index, hold: false });
      }
    }

    const pause = Math.min(Math.max(0, part.pause), maxPauseFrames);
    const lastFrame = part.frames[part.frames.length - 1];
    for (let p = 0; p < pause; p += 1) {
      steps.push({ frameId: lastFrame.id, frame: lastFrame, partIndex: part.index, hold: true });
    }
    if (part.pause > maxPauseFrames) {
      notes.push({
        kind: 'warn',
        text: `“${part.path}” pauses for ${part.pause} frames; preview is capped at ${maxPauseFrames}.`,
      });
    }

    segments.push({ partIndex: part.index, start, end: steps.length, loops, pause });
  });

  return { steps, segments, notes };
}

/** Format seconds as m:ss.cc (e.g. 1:04.27). */
export function formatTime(seconds) {
  const totalCs = Math.max(0, Math.round(seconds * 100));
  const mins = Math.floor(totalCs / 6000);
  const secs = Math.floor((totalCs % 6000) / 100);
  const cs = totalCs % 100;
  return `${mins}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/** Human readable byte size. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
}

/** Output zip name derived from the source archive name. */
export function outputNameFor(inputName) {
  const base = String(inputName || 'bootanimation.zip').replace(/\.zip$/i, '') || 'bootanimation';
  return `${base}-ascii.zip`;
}

/** Flashable Magisk module name derived from the source archive name. */
export function magiskNameFor(inputName) {
  return outputNameFor(inputName).replace(/\.zip$/i, '-magisk.zip');
}
