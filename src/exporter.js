/**
 * Rebuilds a bootanimation.zip from the rendered ASCII frames.
 *
 * Layout follows the AOSP format:
 *   desc.txt        (Unix LF, trailing newline)
 *   part0/0001.png  (same folder + file names, always PNG)
 *   …
 *   audio.wav, trim.txt, other extras: carried through byte-for-byte.
 *
 * Everything is stored uncompressed (STORE) and desc.txt sits at the archive
 * root, even when the uploaded zip wrapped it in a folder.
 */

import { outputNameFor, BootError } from './format.js';
import { buildMagiskModule } from './magisk.js';
import { renderAsciiFrame } from './renderer.js';
import { yieldToMain } from './schedule.js';

export class ExportCancelledError extends Error {
  constructor() {
    super('Export cancelled');
    this.name = 'ExportCancelledError';
  }
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new BootError('The browser couldn’t encode a PNG frame. Try fewer frames or a smaller resolution.', 'png-encode'));
    }, 'image/png');
  });
}

/**
 * @param {object} project
 * @param {object} settings
 * @param {{onProgress?: Function, signal?: AbortSignal, mode?: 'ascii'|'magisk'}} [options]
 */
export async function exportProject(project, settings, options = {}) {
  const { onProgress = () => {}, signal, mode = 'ascii' } = options;
  const isMagisk = mode === 'magisk';
  const checkCancelled = () => {
    if (signal?.aborted) throw new ExportCancelledError();
  };

  onProgress({ percent: 1, phase: 'prepare', label: 'Preparing archive', detail: 'Adding desc.txt and extra files' });
  await yieldToMain();
  checkCancelled();

  const zip = new JSZip();
  zip.file('desc.txt', project.descOut);

  // Extras first: they need no rendering and keep the same relative paths.
  for (let i = 0; i < project.extras.length; i += 1) {
    checkCancelled();
    const extra = project.extras[i];
    let blob;
    try {
      blob = await extra.entry.async('blob');
    } catch {
      throw new BootError(`Couldn’t read “${extra.path}” from the original archive.`, 'extra-read');
    }
    zip.file(extra.path, blob);
  }

  const total = project.frameCount;
  const canvas = document.createElement('canvas');
  let rendered = 0;

  for (const part of project.parts) {
    for (const frame of part.frames) {
      checkCancelled();
      onProgress({
        percent: 3 + (rendered / total) * 76,
        phase: 'render',
        label: `Rendering ASCII frame ${rendered + 1} of ${total}`,
        detail: frame.outPath,
      });
      await yieldToMain();
      checkCancelled();

      renderAsciiFrame(frame.bitmap, project.width, project.height, part, settings, {
        targetWidth: project.width,
        targetHeight: project.height,
        canvas,
      });
      let png;
      try {
        png = await canvasToPngBlob(canvas);
      } catch (error) {
        if (error instanceof BootError) throw error;
        throw new BootError(`Couldn’t encode “${frame.outPath}” as PNG. The frame may be too large for this browser.`, 'png-encode');
      }
      zip.file(frame.outPath, png);
      rendered += 1;
    }
  }

  onProgress({
    percent: 82,
    phase: 'pack',
    label: isMagisk ? 'Packing bootanimation payload' : 'Packing bootanimation zip',
    detail: 'Storing frames uncompressed (STORE)',
  });
  await yieldToMain();
  checkCancelled();

  let archiveBlob;
  try {
    archiveBlob = await zip.generateAsync(
      {
        type: 'blob',
        mimeType: 'application/zip',
        compression: 'STORE',
        compressionOptions: { level: 0 },
        streamFiles: true,
      },
      (meta) => {
        if (signal?.aborted) return;
        onProgress({
          percent: 82 + Math.min(100, meta.percent) * (isMagisk ? 0.11 : 0.175),
          phase: 'pack',
          label: isMagisk ? 'Packing bootanimation payload' : 'Packing bootanimation zip',
          detail: `${Math.round(meta.percent)}% written`,
        });
      },
    );
  } catch (error) {
    if (error instanceof ExportCancelledError) throw error;
    throw new BootError('The browser ran out of memory while packing the zip. Try fewer frames, fewer columns, or a smaller animation.', 'zip-pack');
  }

  checkCancelled();

  if (isMagisk) {
    onProgress({ percent: 93, phase: 'module', label: 'Packing Magisk module', detail: 'Adding installer, module.prop and customize.sh' });
    await yieldToMain();
    checkCancelled();

    const module = await buildMagiskModule(archiveBlob, {
      sourceName: project.sourceName,
      frameCount: total,
      extraCount: project.extras.length,
      checkCancelled,
      onProgress: (ratio) => {
        onProgress({
          percent: 93 + ratio * 6.4,
          phase: 'module',
          label: 'Packing Magisk module',
          detail: `${Math.round(ratio * 100)}% written`,
        });
      },
    });

    checkCancelled();
    onProgress({ percent: 100, phase: 'done', label: 'Magisk module ready', detail: module.filename });
    return module;
  }

  onProgress({ percent: 100, phase: 'done', label: 'Archive ready', detail: outputNameFor(project.sourceName) });

  return {
    blob: archiveBlob,
    filename: outputNameFor(project.sourceName),
    bytes: archiveBlob.size,
    frameCount: total,
    extraCount: project.extras.length,
    mode: 'ascii',
  };
}
