/**
 * Reads a bootanimation.zip into a preview-ready project.
 *
 * Everything is local: JSZip unpacks the archive, desc.txt is parsed, and each
 * frame is decoded with createImageBitmap. Nothing is uploaded anywhere.
 */

import { BootError, parseDesc, safePath } from './format.js';
import { yieldToMain } from './schedule.js';

const IMAGE_RE = /\.(png|jpe?g|webp)$/i;
const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const MAX_FRAMES = 500;
const LARGE_FRAME_COUNT = 180;

function isJunk(path) {
  const pieces = path.split('/');
  const base = pieces[pieces.length - 1].toLowerCase();
  return pieces.some((p) => p === '__MACOSX') || JUNK_NAMES.has(base) || base.startsWith('._') || base.startsWith('~$');
}

function normalizeEntryName(name) {
  const raw = String(name || '').replace(/\\/g, '/').replace(/^(\.\/)+/, '');
  return safePath(raw);
}

function compareZipOrder(a, b) {
  // AOSP walks part folders in zip/name order, so string order is intentional
  // (it is also why frames should be zero-padded, e.g. 0001.png).
  if (a.rel < b.rel) return -1;
  if (a.rel > b.rel) return 1;
  return 0;
}

async function decodeImage(blob) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(blob);
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Image decode failed'));
    };
    img.src = url;
  });
}

export function describeFileError(file) {
  if (!file) return 'No file was selected.';
  if (!/\.zip$/i.test(file.name)) return `"${file.name}" isn’t a .zip file. Choose a bootanimation.zip archive.`;
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > 400 * 1024 * 1024) return `"${file.name}" is larger than 400 MB, which is too big to process in the browser.`;
  return null;
}

/**
 * @param {File} file
 * @param {(progress: {percent: number, phase: string, label: string, detail?: string}) => void} [onProgress]
 */
export async function loadProject(file, onProgress = () => {}) {
  const fileProblem = describeFileError(file);
  if (fileProblem) throw new BootError(fileProblem, 'bad-file');

  onProgress({ percent: 4, phase: 'unpack', label: 'Unpacking archive', detail: file.name });
  await yieldToMain();

  let zip;
  try {
    zip = await JSZip.loadAsync(file);
  } catch (error) {
    throw new BootError(
      `Couldn’t read “${file.name}” as a ZIP archive. It may be corrupted or incomplete.`,
      'bad-zip',
    );
  }

  // Collect real files only; directories are implicit in the part paths.
  const entries = [];
  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    const name = normalizeEntryName(relativePath);
    if (!name || isJunk(name)) return;
    entries.push({ name, entry });
  });

  if (!entries.length) {
    throw new BootError('This archive is empty.', 'empty-zip');
  }

  // desc.txt is normally at the root. If the zip was wrapped in a folder,
  // accept that too and unwrap it on export so Android can still see it.
  const descCandidates = entries
    .filter(({ name }) => name.toLowerCase() === 'desc.txt' || name.toLowerCase().endsWith('/desc.txt'))
    .sort((a, b) => a.name.split('/').length - b.name.split('/').length || a.name.length - b.name.length);

  if (!descCandidates.length) {
    throw new BootError(
      'No desc.txt found in this archive. A bootanimation.zip needs desc.txt plus its part folders (part0, part1, …).',
      'no-desc',
    );
  }

  const descEntry = descCandidates[0];
  const slash = descEntry.name.lastIndexOf('/');
  const rootPrefix = slash >= 0 ? descEntry.name.slice(0, slash + 1) : '';
  const descRel = descEntry.name.slice(rootPrefix.length);
  const isNested = Boolean(rootPrefix);

  onProgress({ percent: 10, phase: 'unpack', label: 'Reading desc.txt', detail: descEntry.name });
  await yieldToMain();

  let descText;
  try {
    descText = await descEntry.entry.async('string');
  } catch {
    throw new BootError('desc.txt could not be read from the archive.', 'desc-read');
  }
  const desc = parseDesc(descText);

  // Everything below the wrapper folder is what the animation owns.
  const projectEntries = entries
    .filter(({ name }) => name.startsWith(rootPrefix))
    .map(({ name, entry }) => ({ rel: name.slice(rootPrefix.length), entry }));

  const partDirs = new Set(desc.parts.map((p) => `${p.path}/`));

  // Build the frame lists first so we can validate before decoding anything.
  let totalFrames = 0;
  const partPlans = desc.parts.map((part) => {
    const dirPrefix = `${part.path}/`;
    const files = projectEntries
      .filter(({ rel }) => rel.startsWith(dirPrefix) && IMAGE_RE.test(rel))
      .sort(compareZipOrder);
    if (!files.length) {
      throw new BootError(
        `No PNG or JPG frames found in “${dirPrefix}”. Check that the folder name matches the line “${part.type} ${part.count} ${part.pause} ${part.path}” in desc.txt.`,
        'missing-part',
      );
    }
    totalFrames += files.length;
    return { part, files };
  });

  if (totalFrames > MAX_FRAMES) {
    throw new BootError(
      `This animation has ${totalFrames} frames. Booscii is tuned for up to ${MAX_FRAMES} frames in one archive — split the animation into fewer parts and try again.`,
      'too-many-frames',
    );
  }

  const warnings = [...desc.warnings];

  // Decode every frame in order. Yielding between frames keeps the loading
  // card and progress bar responsive even for large archives.
  let frameId = 0;
  let done = 0;
  const frames = [];
  let firstMismatch = null;
  let nonPngCount = 0;

  for (let partIndex = 0; partIndex < partPlans.length; partIndex += 1) {
    const { part, files } = partPlans[partIndex];
    const partFrames = [];

    for (const file of files) {
      const percent = 14 + (done / totalFrames) * 84;
      onProgress({
        percent,
        phase: 'decode',
        label: `Decoding frame ${done + 1} of ${totalFrames}`,
        detail: file.rel,
      });
      await yieldToMain();

      let blob;
      let bitmap;
      try {
        blob = await file.entry.async('blob');
        bitmap = await decodeImage(blob);
      } catch {
        throw new BootError(
          `Couldn’t decode “${file.rel}”. It may be corrupt, or not an image the browser can read.`,
          'decode-frame',
        );
      }

      const extMatch = /\.([^./]+)$/.exec(file.rel);
      const ext = extMatch ? extMatch[1].toLowerCase() : '';
      let outPath = file.rel;
      if (ext !== 'png') {
        nonPngCount += 1;
        outPath = file.rel.replace(/\.[^./]+$/, '.png');
      }

      if (!firstMismatch && (bitmap.width !== desc.width || bitmap.height !== desc.height)) {
        firstMismatch = { rel: file.rel, width: bitmap.width, height: bitmap.height };
      }

      const frame = {
        id: frameId,
        path: file.rel,
        outPath,
        name: file.rel.slice(file.rel.lastIndexOf('/') + 1),
        blob,
        bitmap,
        width: bitmap.width,
        height: bitmap.height,
        partIndex,
      };
      frameId += 1;
      done += 1;
      frames.push(frame);
      partFrames.push(frame);
    }

    part.frames = partFrames;
    part.frameCount = partFrames.length;
    part.totalLoopsForExport = part.count === 0 ? 'until boot completes' : `${part.count}×`;
  }

  // Anything that is not desc.txt and not a frame is carried through untouched
  // (audio.wav, trim.txt, custom assets, …).
  const extraFiles = projectEntries
    .filter(({ rel }) => {
      if (rel === descRel) return false;
      if (IMAGE_RE.test(rel)) {
        for (const dir of partDirs) {
          if (rel.startsWith(dir)) return false;
        }
      }
      return true;
    })
    .map(({ rel, entry }) => ({ path: rel, entry }));

  // Collect export / preview notes.
  if (isNested) {
    warnings.push(`Archive root was wrapped in “${rootPrefix.replace(/\/$/, '')}/”. The export places desc.txt and the parts at the zip root so Android can find them.`);
  }
  if (desc.normalized.hadBom) warnings.push('desc.txt contained a UTF-8 BOM; the exported copy is clean UTF-8.');
  if (desc.normalized.hadCr) warnings.push('desc.txt used CR/CRLF line endings; the exported copy uses Unix LF.');
  if (desc.normalized.missingFinalNewline) warnings.push('desc.txt was missing its trailing newline; one is added in the exported copy.');
  if (firstMismatch) {
    warnings.push(`Frame size mismatch: ${firstMismatch.rel} is ${firstMismatch.width}×${firstMismatch.height} but desc.txt declares ${desc.width}×${desc.height}. ASCII frames are rendered at the desc.txt size.`);
  }
  if (nonPngCount > 0) {
    warnings.push(`${nonPngCount} non-PNG frame${nonPngCount === 1 ? '' : 's'} will be written back as PNG (with .png names), since Android boot animations expect PNG frames.`);
  }
  if (totalFrames > LARGE_FRAME_COUNT) {
    warnings.push(`Large animation: ${totalFrames} frames. Preview rendering and export may take a little while.`);
  }

  const project = {
    sourceName: file.name,
    sourceSize: file.size,
    width: desc.width,
    height: desc.height,
    fps: desc.fps,
    progress: desc.progress,
    parts: desc.parts,
    frames,
    frameCount: frames.length,
    extras: extraFiles,
    descOut: desc.descOut,
    warnings,
    rootPrefix,
    isNested,
    zip,
  };

  onProgress({ percent: 100, phase: 'done', label: 'Ready', detail: `${frames.length} frames decoded` });
  return project;
}

/** Release decoded bitmaps when a project is replaced or closed. */
export function disposeProject(project) {
  if (!project || project.disposed) return;
  project.disposed = true;
  for (const frame of project.frames || []) {
    try {
      if (frame.bitmap && typeof frame.bitmap.close === 'function') frame.bitmap.close();
    } catch {
      /* already gone */
    }
  }
}
