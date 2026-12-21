/**
 * Booscii application shell.
 *
 * Wires the landing page, archive loading flow, studio controls, preview
 * transport, export overlay and toasts to the feature modules in src/.
 * Everything runs in the page — there is no backend.
 */

import {
  BootError,
  formatBytes,
  formatTime,
  magiskNameFor,
  outputNameFor,
} from './format.js';
import {
  CHARSETS,
  PALETTES,
  DEFAULT_GRADE,
  COLS_MIN,
  COLS_MAX,
  clampCols,
  computeGrid,
  defaultSettingsFor,
} from './renderer.js';
import { describeFileError, loadProject, disposeProject } from './loader.js';
import { exportProject, ExportCancelledError } from './exporter.js';
import { PreviewPlayer } from './preview.js';
import { initLandingDemo } from './demo.js';

const $ = (id) => document.getElementById(id);
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

const els = {
  body: document.body,
  brand: document.querySelector('.brand'),
  landing: $('landing'),
  studio: $('studio'),
  landingOpenBtn: $('landing-open-btn'),
  privacyCta: $('privacy-cta'),
  newZipBtn: $('new-zip-btn'),
  exportBtn: $('export-btn'),
  exportBtnSide: $('export-btn-side'),
  magiskBtn: $('magisk-btn'),
  magiskBtnSide: $('magisk-btn-side'),
  fileChip: $('file-chip'),
  fileChipName: $('file-chip-name'),
  fileChipMeta: $('file-chip-meta'),
  fileInput: $('file-input'),
  dropzone: $('dropzone'),
  trySampleBtn: $('try-sample-btn'),
  landingError: $('landing-error'),
  landingErrorText: $('landing-error-text'),
  demoCanvas: $('demo-canvas'),
  demoGridLabel: $('demo-grid-label'),
  loadingOverlay: $('loading-overlay'),
  loadingPhase: $('loading-phase'),
  loadingTitle: $('loading-title'),
  loadingDetail: $('loading-detail'),
  loadingProgress: $('loading-progress'),
  loadingBar: $('loading-bar'),
  loadingStep: $('loading-step'),
  loadingPercent: $('loading-percent'),
  exportOverlay: $('export-overlay'),
  exportCard: document.querySelector('#export-overlay .overlay-card'),
  exportTitle: $('export-title'),
  exportDetail: $('export-detail'),
  exportProgress: $('export-progress'),
  exportBar: $('export-bar'),
  exportPercent: $('export-percent'),
  exportCancelBtn: $('export-cancel-btn'),
  toastRegion: $('toast-region'),
  resetAllBtn: $('reset-all-btn'),
  resetGradeBtn: $('reset-grade-btn'),
  colsRange: $('cols-range'),
  colsOutput: $('cols-output'),
  gridOutput: $('grid-output'),
  charsetGrid: $('charset-grid'),
  paletteRow: $('palette-row'),
  recipeSummary: $('recipe-summary'),
  partsList: $('parts-list'),
  recipeNotes: $('recipe-notes'),
  exportList: $('export-list'),
  liveDot: $('live-dot'),
  previewStatus: $('preview-status'),
  modeButtons: Array.from(document.querySelectorAll('[data-mode]')),
  stage: $('stage'),
  renderPill: $('render-pill'),
  renderPillText: $('render-pill-text'),
  frameChip: $('frame-chip'),
  sizeChip: $('size-chip'),
  viewportWrap: $('viewport-wrap'),
  previewFrame: $('preview-frame'),
  previewCanvas: $('preview-canvas'),
  restartBtn: $('restart-btn'),
  playBtn: $('play-btn'),
  partRibbon: $('part-ribbon'),
  timelineRange: $('timeline-range'),
  timeCurrent: $('time-current'),
  timeTotal: $('time-total'),
};

const GRADE_CONTROLS = {
  brightness: {
    input: $('brightness-range'),
    output: $('brightness-output'),
    format: (v) => `${v > 0 ? '+' : ''}${v}`,
  },
  contrast: {
    input: $('contrast-range'),
    output: $('contrast-output'),
    format: (v) => `${v > 0 ? '+' : ''}${v}`,
  },
  saturation: {
    input: $('saturation-range'),
    output: $('saturation-output'),
    format: (v) => `${Math.round(v)}%`,
  },
  gamma: {
    input: $('gamma-range'),
    output: $('gamma-output'),
    format: (v) => Number(v).toFixed(2),
  },
};

const PALETTE_SHORT = {
  color: 'True color',
  phosphor: 'Phosphor',
  amber: 'Amber',
  ice: 'Ice',
  mono: 'Mono',
};

const LOADING_COPY = {
  unpack: { phase: 'Unpacking', title: 'Reading your archive' },
  decode: { phase: 'Reading pixels', title: 'Decoding frames' },
  done: { phase: 'Ready', title: 'Frames are ready' },
};

const TOAST_ICONS = {
  success: '#i-check-circle',
  error: '#i-alert',
  info: '#i-info',
};

const MAX_TOASTS = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';

// ------------------------------------------------------------------- state

let demo = null;
let player = null;
let project = null;
let settings = null;
let currentView = 'landing';
let loading = false;
let exporting = false;
let exportAbort = null;
let exportReturnFocus = null;
let lastExport = null;
let renderTimer = 0;
let rendering = false;
let activePart = -1;

let resolveFonts;
const fontsReady = new Promise((resolve) => {
  resolveFonts = resolve;
});

// ----------------------------------------------------------------- helpers

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function padNumber(value, length) {
  return String(value).padStart(length, '0');
}

/** Build a small <svg><use href="#id"></svg> icon node. */
function icon(iconId, cls = 'icon') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', iconId);
  svg.appendChild(use);
  return svg;
}

function setRangeFill(input, value) {
  const min = Number(input.min);
  const max = Number(input.max);
  const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
}

// ------------------------------------------------------------------ toasts

function dismissToast(toast) {
  if (!toast || toast.dataset.leaving === '1' || !toast.isConnected) return;
  toast.dataset.leaving = '1';
  clearTimeout(toast._timer);
  toast.classList.add('is-leaving');
  const remove = () => toast.remove();
  toast.addEventListener('animationend', remove, { once: true });
  setTimeout(remove, 340);
}

function showToast({ kind = 'success', title, message = '', actions = [], duration = 6000 }) {
  const toast = document.createElement('div');
  toast.className = `toast toast-${kind}`;
  toast.setAttribute('role', kind === 'error' ? 'alert' : 'status');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'toast-icon';
  iconWrap.setAttribute('aria-hidden', 'true');
  iconWrap.appendChild(icon(TOAST_ICONS[kind] || TOAST_ICONS.info));

  const body = document.createElement('div');
  body.className = 'toast-body';

  const titleEl = document.createElement('div');
  titleEl.className = 'toast-title';
  titleEl.textContent = title;
  body.appendChild(titleEl);

  if (message) {
    const msgEl = document.createElement('div');
    msgEl.className = 'toast-msg';
    msgEl.textContent = message;
    body.appendChild(msgEl);
  }

  if (actions.length) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'toast-actions';
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        try {
          action.onClick?.();
        } finally {
          dismissToast(toast);
        }
      });
      actionsEl.appendChild(btn);
    }
    body.appendChild(actionsEl);
  }

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.appendChild(icon('#i-x'));
  close.addEventListener('click', () => dismissToast(toast));

  toast.append(iconWrap, body, close);
  els.toastRegion.appendChild(toast);

  // Cap the stack so older notifications do not pile up forever.
  while (els.toastRegion.children.length > MAX_TOASTS) {
    const oldest = els.toastRegion.firstElementChild;
    if (!oldest || oldest === toast) break;
    oldest.remove();
  }

  if (duration > 0) {
    toast._timer = setTimeout(() => dismissToast(toast), duration);
    toast.addEventListener('mouseenter', () => clearTimeout(toast._timer));
    toast.addEventListener('mouseleave', () => {
      if (toast.dataset.leaving !== '1') {
        toast._timer = setTimeout(() => dismissToast(toast), 2400);
      }
    });
  }
  return toast;
}

// --------------------------------------------------------- landing errors

function showLandingError(message) {
  els.landingErrorText.textContent = message;
  els.landingError.hidden = false;
}

function hideLandingError() {
  els.landingError.hidden = true;
  els.landingErrorText.textContent = '';
}

// ----------------------------------------------------------- view switching

function setView(view) {
  currentView = view;
  els.body.classList.toggle('view-studio', view === 'studio');
  els.body.classList.toggle('view-landing', view === 'landing');
  els.landing.hidden = view !== 'landing';
  els.studio.hidden = view !== 'studio';

  if (view === 'landing') {
    player?.pause();
    demo?.start();
  } else {
    demo?.stop();
    player?.fitCanvas();
  }
  window.scrollTo(0, 0);
}

// --------------------------------------------------------- loading overlay

function showLoading(detail) {
  const copy = LOADING_COPY.unpack;
  els.loadingPhase.textContent = copy.phase;
  els.loadingTitle.textContent = copy.title;
  els.loadingDetail.textContent = detail;
  els.loadingStep.textContent = 'Unpacking';
  els.loadingBar.style.width = '0%';
  els.loadingPercent.textContent = '0%';
  els.loadingProgress.setAttribute('aria-valuenow', '0');
  els.loadingOverlay.hidden = false;
}

function hideLoading() {
  els.loadingOverlay.hidden = true;
}

function setLoadingProgress(progress) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
  const copy = LOADING_COPY[progress.phase];
  if (copy) {
    els.loadingPhase.textContent = copy.phase;
    els.loadingTitle.textContent = copy.title;
  }
  els.loadingDetail.textContent = progress.detail || progress.label || '';
  els.loadingStep.textContent = progress.label || 'Working';
  els.loadingBar.style.width = `${pct}%`;
  els.loadingPercent.textContent = `${pct}%`;
  els.loadingProgress.setAttribute('aria-valuenow', String(pct));
}

/** Keep the loading card on screen just long enough to read. */
async function settleLoading(startedAt, minimumMs = 380) {
  const elapsed = performance.now() - startedAt;
  if (elapsed < minimumMs) await delay(minimumMs - elapsed);
}

// ------------------------------------------------------------- file loading

function openFilePicker() {
  if (loading || exporting) return;
  els.fileInput.value = '';
  els.fileInput.click();
}

function failOpen(error) {
  console.error(error);
  const message = error instanceof BootError
    ? error.message
    : 'Something went wrong while reading that archive. Please try again.';
  if (currentView === 'landing') showLandingError(message);
  showToast({
    kind: 'error',
    title: 'Couldn’t open that zip',
    message,
    duration: 9000,
  });
}

async function handleFile(file) {
  if (!file || loading) return;
  hideLandingError();

  const problem = describeFileError(file);
  if (problem) {
    if (currentView === 'landing') showLandingError(problem);
    showToast({ kind: 'error', title: 'That file won’t work', message: problem, duration: 7500 });
    return;
  }

  loading = true;
  const startedAt = performance.now();
  showLoading(file.name);

  try {
    await fontsReady;
    const loaded = await loadProject(file, setLoadingProgress);
    await settleLoading(startedAt);
    loading = false;
    hideLoading();
    startStudio(loaded);
  } catch (error) {
    loading = false;
    hideLoading();
    failOpen(error);
  }
}

async function handleSample() {
  if (loading) return;
  hideLandingError();

  loading = true;
  const startedAt = performance.now();
  showLoading('demo-bootanimation.zip');
  setLoadingProgress({
    percent: 2,
    phase: 'unpack',
    label: 'Fetching bundled demo',
    detail: 'samples/demo-bootanimation.zip',
  });

  try {
    await fontsReady;
    const response = await fetch('./samples/demo-bootanimation.zip', { cache: 'no-store' });
    if (!response.ok) {
      throw new BootError(`The bundled demo could not be fetched (HTTP ${response.status}).`, 'sample-fetch');
    }
    const blob = await response.blob();
    const file = new File([blob], 'demo-bootanimation.zip', { type: 'application/zip' });
    const loaded = await loadProject(file, setLoadingProgress);
    await settleLoading(startedAt);
    loading = false;
    hideLoading();
    startStudio(loaded);
  } catch (error) {
    loading = false;
    hideLoading();
    if (error instanceof BootError) failOpen(error);
    else failOpen(new BootError(`Couldn’t load the bundled demo (${error?.message || 'network error'}).`, 'sample-fetch'));
  }
}

// ------------------------------------------------------------------ studio

function startStudio(loaded) {
  clearTimeout(renderTimer);
  renderTimer = 0;
  if (project) disposeProject(project);
  project = loaded;
  settings = defaultSettingsFor(project.width, project.height);

  els.fileChipName.textContent = project.sourceName;
  els.fileChipMeta.textContent = `${project.width} × ${project.height} · ${project.fps} fps · ${plural(project.frameCount, 'frame')}`;
  els.fileChip.title = `${project.sourceName} — ${formatBytes(project.sourceSize)}`;
  els.fileChip.hidden = false;
  els.sizeChip.textContent = `${project.width} × ${project.height}`;
  els.previewCanvas.setAttribute(
    'aria-label',
    `Live preview of ${project.sourceName} rendered as ASCII art`,
  );

  hideLandingError();
  syncSettingsUI();
  player.setMode('ascii');
  syncModeButtons('ascii');
  setView('studio');
  player.setProject(project, {
    settings: { ...settings },
    autoplay: !reduceMotion.matches,
  });

  // Layout can settle one frame after the studio becomes visible.
  requestAnimationFrame(() => {
    if (project === loaded) player.fitCanvas();
  });
  els.studio.focus({ preventScroll: true });
}

// ------------------------------------------------------ settings & controls

function buildCharsetButtons() {
  els.charsetGrid.textContent = '';
  for (const charset of CHARSETS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'charset-card';
    btn.dataset.charset = charset.id;
    btn.setAttribute('aria-pressed', 'false');
    btn.title = `Character ramp: ${charset.ramp}`;

    const name = document.createElement('span');
    name.className = 'charset-name';
    name.textContent = charset.label;
    const ramp = document.createElement('span');
    ramp.className = 'charset-ramp';
    ramp.setAttribute('aria-hidden', 'true');
    ramp.textContent = charset.preview;

    btn.append(name, ramp);
    btn.addEventListener('click', () => {
      if (!settings) return;
      settings.charset = charset.id;
      syncSettingsUI();
      renderNow();
    });
    els.charsetGrid.appendChild(btn);
  }
}

function buildPaletteButtons() {
  els.paletteRow.textContent = '';
  for (const palette of PALETTES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'palette-btn';
    btn.dataset.palette = palette.id;
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', `Palette: ${palette.label}`);
    btn.title = palette.label;

    const swatch = document.createElement('span');
    swatch.className = 'palette-swatch';
    swatch.style.background = palette.swatch;
    swatch.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.className = 'palette-label';
    label.textContent = PALETTE_SHORT[palette.id] || palette.label;

    btn.append(swatch, label);
    btn.addEventListener('click', () => {
      if (!settings) return;
      settings.palette = palette.id;
      syncSettingsUI();
      renderNow();
    });
    els.paletteRow.appendChild(btn);
  }
}

function updateGridUI() {
  const grid = computeGrid(project.width, project.height, settings.cols);
  els.colsOutput.textContent = `${settings.cols} cols`;
  els.gridOutput.textContent = `${grid.cols} × ${grid.rows} glyphs`;
  setRangeFill(els.colsRange, settings.cols);
}

function syncSettingsUI() {
  if (!settings || !project) return;

  els.colsRange.value = String(settings.cols);
  updateGridUI();

  for (const [key, ctl] of Object.entries(GRADE_CONTROLS)) {
    const value = settings[key];
    ctl.input.value = String(value);
    ctl.output.textContent = ctl.format(value);
    setRangeFill(ctl.input, value);
  }

  for (const btn of els.charsetGrid.querySelectorAll('.charset-card')) {
    const active = btn.dataset.charset === settings.charset;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  for (const btn of els.paletteRow.querySelectorAll('.palette-btn')) {
    const active = btn.dataset.palette === settings.palette;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function scheduleRender(delayMs = 90) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderTimer = 0;
    if (project && settings) player.setSettings(settings);
  }, delayMs);
}

function renderNow() {
  clearTimeout(renderTimer);
  renderTimer = 0;
  if (project && settings) player.setSettings(settings);
}

// ------------------------------------------------------- timeline & recipe

function renderRibbon(timeline, p) {
  els.partRibbon.textContent = '';
  const total = timeline.steps.length;

  for (const seg of timeline.segments) {
    const part = p.parts[seg.partIndex];
    const length = seg.end - seg.start;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ribbon-seg';
    btn.dataset.partIndex = String(seg.partIndex);
    btn.style.setProperty('--seg-color', part.color);
    btn.style.flexGrow = String(Math.max(1, length));

    let label = part.path;
    if (part.count === 0) label = `${part.path} · loop`;
    else if (seg.loops > 1) label = `${part.path} ×${seg.loops}`;
    btn.textContent = label;

    const pauseText = seg.pause > 0 ? `, pause ${plural(seg.pause, 'frame')}` : '';
    const loopText = part.count === 0
      ? `loops until boot completes; previewing ${plural(seg.loops, 'cycle')}`
      : `plays ${plural(seg.loops, 'time')} in preview`;
    btn.title = `Jump to ${part.path} — ${loopText}${pauseText}`;
    btn.setAttribute('aria-label', btn.title);

    // Ribbon segments that are too narrow for text collapse to a coloured dot.
    if (length / total < 0.075) btn.classList.add('is-narrow');
    btn.addEventListener('click', () => jumpToPart(seg.partIndex));
    els.partRibbon.appendChild(btn);
  }
}

function partMeta(part, fps) {
  const bits = [];
  if (part.type === 'p') bits.push('play');
  else if (part.type === 'f') bits.push('fade');
  bits.push(plural(part.frames.length, 'frame'));
  bits.push(part.count === 0 ? 'loops until boot' : `${part.count}×`);
  if (part.pause > 0) bits.push(`pause ${part.pause}f · ${(part.pause / fps).toFixed(2)}s`);
  return bits.join(' · ');
}

function renderParts(p) {
  els.partsList.textContent = '';
  for (const part of p.parts) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'part-item';
    btn.dataset.partIndex = String(part.index);
    btn.style.setProperty('--part-color', part.color);
    btn.title = `Jump to ${part.path} — background ${part.bg}`;

    const num = document.createElement('span');
    num.className = 'part-num';
    num.setAttribute('aria-hidden', 'true');
    num.textContent = padNumber(part.index + 1, 2);

    const main = document.createElement('span');
    main.className = 'part-main';
    const path = document.createElement('span');
    path.className = 'part-path';
    path.textContent = `${part.path}/`;
    const meta = document.createElement('span');
    meta.className = 'part-meta';
    meta.textContent = partMeta(part, p.fps);
    main.append(path, meta);

    const swatch = document.createElement('span');
    swatch.className = 'part-swatch';
    swatch.style.background = part.bg;
    swatch.title = `Background ${part.bg}`;

    btn.append(num, main, swatch);
    btn.addEventListener('click', () => jumpToPart(part.index));
    li.appendChild(btn);
    els.partsList.appendChild(li);
  }
}

function makeFact(value, unit) {
  const fact = document.createElement('span');
  fact.className = 'fact';
  const strong = document.createElement('b');
  strong.textContent = value;
  fact.append(strong, ` ${unit}`);
  return fact;
}

function renderNotes(timeline, p) {
  els.recipeNotes.textContent = '';
  const notes = [
    ...timeline.notes,
    ...p.warnings.map((text) => ({ kind: 'warn', text })),
  ];

  for (const note of notes) {
    const isInfo = note.kind === 'info';
    const row = document.createElement('div');
    row.className = `note${isInfo ? ' note-info' : ''}`;
    row.appendChild(icon(isInfo ? '#i-info' : '#i-alert'));
    const text = document.createElement('span');
    text.textContent = note.text;
    row.appendChild(text);
    els.recipeNotes.appendChild(row);
  }
}

function renderExportList(p) {
  els.exportList.textContent = '';
  const extraCount = p.extras.length;
  const rows = [
    { label: 'Descriptor', value: 'desc.txt · preserved' },
    { label: 'ASCII frames', value: `${plural(p.frameCount, 'PNG')} · ${p.width}×${p.height}`, accent: true },
    {
      label: 'Extras',
      value: extraCount > 0 ? `${plural(extraCount, 'file')} kept` : 'none in source',
    },
    { label: 'Archive', value: 'STORE · uncompressed' },
    { label: 'Output', value: outputNameFor(p.sourceName) },
    { label: 'Magisk zip', value: magiskNameFor(p.sourceName) },
  ];

  for (const row of rows) {
    const li = document.createElement('li');
    const label = document.createElement('span');
    label.className = 'ex-label';
    const tick = icon('#i-check', 'icon');
    label.appendChild(tick);
    label.append(row.label);
    const value = document.createElement('span');
    value.className = `ex-value${row.accent ? ' ex-accent' : ''}`;
    value.textContent = row.value;
    li.append(label, value);
    els.exportList.appendChild(li);
  }
}

function renderRecipe(timeline, p, duration) {
  els.recipeSummary.textContent = '';
  els.recipeSummary.append(
    makeFact(`${p.width} × ${p.height}`, 'px'),
    makeFact(String(p.fps), 'fps'),
    makeFact(String(p.frameCount), p.frameCount === 1 ? 'frame' : 'frames'),
    makeFact(String(p.parts.length), p.parts.length === 1 ? 'part' : 'parts'),
    makeFact(formatTime(duration), 'preview'),
  );
  if (p.progress !== null && p.progress !== undefined) {
    els.recipeSummary.appendChild(makeFact(String(p.progress), 'progress'));
  }
  renderParts(p);
  renderNotes(timeline, p);
  renderExportList(p);
}

function jumpToPart(partIndex) {
  if (!project || !player) return;
  player.jumpToPart(partIndex);
}

// ---------------------------------------------------------- player callbacks

function handleTimeline({ timeline, project: p, duration }) {
  activePart = -1;
  els.timelineRange.min = '0';
  els.timelineRange.max = String(Math.max(0, timeline.steps.length - 1));
  els.timelineRange.value = '0';
  els.timelineRange.style.setProperty('--fill', '0%');
  els.timeCurrent.textContent = formatTime(0);
  els.timeTotal.textContent = formatTime(duration);
  renderRibbon(timeline, p);
  renderRecipe(timeline, p, duration);
}

function handleRenderStart({ total }) {
  rendering = true;
  els.renderPill.hidden = false;
  els.renderPillText.textContent = `Rendering 0 / ${total}`;
  updateStatus();
}

function handleRenderProgress({ done, total }) {
  els.renderPillText.textContent = `Rendering ${done} / ${total}`;
}

function handleRenderEnd() {
  rendering = false;
  els.renderPill.hidden = true;
  updateStatus();
}

function handlePlayState({ playing }) {
  els.playBtn.classList.toggle('is-playing', playing);
  els.playBtn.setAttribute('aria-label', playing ? 'Pause preview' : 'Play preview');
  els.playBtn.title = playing ? 'Pause' : 'Play';
  updateStatus();
}

function updateStatus() {
  let label = 'paused';
  if (rendering) label = 'rendering';
  else if (player?.playing) label = 'playing';
  const quiet = label === 'paused';
  els.previewStatus.textContent = label;
  els.previewStatus.classList.toggle('is-paused', quiet);
  els.liveDot.classList.toggle('is-paused', quiet);
}

function setActivePart(partIndex) {
  if (partIndex === activePart) return;
  activePart = partIndex;

  for (const btn of els.partRibbon.querySelectorAll('.ribbon-seg')) {
    const on = Number(btn.dataset.partIndex) === partIndex;
    btn.classList.toggle('is-current', on);
    if (on) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
  for (const btn of els.partsList.querySelectorAll('.part-item')) {
    const on = Number(btn.dataset.partIndex) === partIndex;
    btn.classList.toggle('is-current', on);
    if (on) btn.setAttribute('aria-current', 'true');
    else btn.removeAttribute('aria-current');
  }
}

function handleStep(info) {
  if (!project) return;
  const { step, total, partIndex, frame, hold, time, duration } = info;
  const part = project.parts[partIndex];
  const padTo = Math.max(3, String(project.frameCount).length);

  els.frameChip.textContent = hold
    ? `Pause · Part ${partIndex}`
    : `Frame ${padNumber(frame.id + 1, padTo)} / ${padNumber(project.frameCount, padTo)} · Part ${partIndex}`;

  els.timeCurrent.textContent = formatTime(time);
  els.timeTotal.textContent = formatTime(duration);

  els.timelineRange.max = String(Math.max(0, total - 1));
  if (Number(els.timelineRange.value) !== step) els.timelineRange.value = String(step);
  els.timelineRange.style.setProperty(
    '--fill',
    total > 1 ? `${(step / (total - 1)) * 100}%` : '0%',
  );
  els.timelineRange.setAttribute(
    'aria-valuetext',
    `${formatTime(time)} of ${formatTime(duration)} — ${hold ? `${part.path} pause` : part.path}`,
  );

  setActivePart(partIndex);
}

function syncModeButtons(mode) {
  for (const btn of els.modeButtons) {
    const active = btn.dataset.mode === mode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
}

function setMode(mode) {
  if (!player || !project) return;
  player.setMode(mode);
  syncModeButtons(mode);
}

function initPlayer() {
  player = new PreviewPlayer(
    { canvas: els.previewCanvas, wrap: els.viewportWrap },
    {
      onTimeline: handleTimeline,
      onRenderStart: handleRenderStart,
      onRenderProgress: handleRenderProgress,
      onRenderEnd: handleRenderEnd,
      onStep: handleStep,
      onPlayState: handlePlayState,
      onModeChange: ({ mode }) => syncModeButtons(mode),
    },
  );
}

// ------------------------------------------------------------------ export

function revokeLastExportUrl() {
  if (lastExport?.url) {
    try {
      URL.revokeObjectURL(lastExport.url);
    } catch {
      /* already revoked */
    }
  }
  lastExport = null;
}

function triggerDownload(url, filename) {
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function setExporting(flag) {
  exporting = flag;
  for (const button of [els.exportBtn, els.exportBtnSide, els.magiskBtn, els.magiskBtnSide, els.newZipBtn]) {
    button.disabled = flag;
  }
  for (const button of [els.exportBtn, els.magiskBtn]) {
    button.setAttribute('aria-busy', flag ? 'true' : 'false');
  }
}

function setExportProgress(progress) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
  els.exportDetail.textContent = progress.detail
    ? `${progress.label} — ${progress.detail}`
    : (progress.label || 'Working…');
  els.exportBar.style.width = `${pct}%`;
  els.exportPercent.textContent = `${pct}%`;
  els.exportProgress.setAttribute('aria-valuenow', String(pct));
}

function showExportOverlay(mode = 'ascii') {
  exportReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  els.exportTitle.textContent = mode === 'magisk' ? 'Building your Magisk module' : 'Building your ASCII zip';
  els.exportDetail.textContent = 'Preparing archive…';
  els.exportBar.style.width = '0%';
  els.exportPercent.textContent = '0%';
  els.exportProgress.setAttribute('aria-valuenow', '0');
  els.exportCancelBtn.disabled = false;
  els.exportCancelBtn.textContent = 'Cancel export';
  els.exportOverlay.hidden = false;
  els.exportCard.focus({ preventScroll: true });
}

function hideExportOverlay() {
  els.exportOverlay.hidden = true;
  const target = exportReturnFocus;
  exportReturnFocus = null;
  if (target && target.isConnected && !target.disabled) {
    target.focus({ preventScroll: true });
  }
}

function requestCancelExport() {
  if (!exporting || !exportAbort || exportAbort.signal.aborted) return;
  exportAbort.abort();
  els.exportCancelBtn.disabled = true;
  els.exportCancelBtn.textContent = 'Cancelling…';
}

function deliverExport(result) {
  // Older success toasts would offer "Download again" for a revoked URL.
  for (const old of els.toastRegion.querySelectorAll('.toast-success')) old.remove();

  revokeLastExportUrl();
  const url = URL.createObjectURL(result.blob);
  const isMagisk = result.mode === 'magisk';
  lastExport = {
    url,
    filename: result.filename,
    bytes: result.bytes,
    frameCount: result.frameCount,
    extraCount: result.extraCount,
    mode: result.mode || 'ascii',
  };

  triggerDownload(url, result.filename);

  const extraText = result.extraCount
    ? ` + ${plural(result.extraCount, 'extra file')}`
    : '';
  showToast({
    kind: 'success',
    title: isMagisk ? 'Your Magisk module is ready' : 'Your ASCII boot animation is ready',
    message: isMagisk
      ? `${result.filename} · ${formatBytes(result.bytes)} · ${plural(result.frameCount, 'PNG frame')}${extraText}. Flash it in the Magisk app and reboot.`
      : `${result.filename} · ${formatBytes(result.bytes)} · ${plural(result.frameCount, 'PNG frame')}${extraText}. It should be downloading now.`,
    duration: 12000,
    actions: [
      {
        label: 'Download again',
        onClick: () => {
          if (lastExport?.url === url) triggerDownload(url, result.filename);
        },
      },
    ],
  });
}

async function handleExport(mode = 'ascii') {
  if (!project || !settings || exporting || loading) return;
  const exportMode = mode === 'magisk' ? 'magisk' : 'ascii';

  setExporting(true);
  exportAbort = new AbortController();
  showExportOverlay(exportMode);
  const startedAt = performance.now();

  try {
    const result = await exportProject(project, settings, {
      mode: exportMode,
      signal: exportAbort.signal,
      onProgress: setExportProgress,
    });

    // Let the finished bar register before the overlay disappears.
    const elapsed = performance.now() - startedAt;
    if (elapsed < 480) await delay(480 - elapsed);

    setExporting(false);
    exportAbort = null;
    hideExportOverlay();
    deliverExport(result);
  } catch (error) {
    setExporting(false);
    exportAbort = null;
    hideExportOverlay();

    if (error instanceof ExportCancelledError) {
      showToast({
        kind: 'info',
        title: 'Export cancelled',
        message: 'Nothing was written. Your animation and settings are untouched.',
        duration: 4500,
      });
    } else {
      console.error(error);
      const message = error instanceof BootError
        ? error.message
        : 'Something went wrong while exporting. Please try again.';
      showToast({ kind: 'error', title: 'Export failed', message, duration: 9000 });
    }
  }
}

// -------------------------------------------------------------------- init

async function loadFonts() {
  if (!document.fonts || typeof document.fonts.load !== 'function') return;
  const specs = [
    '500 16px "JetBrains Mono"',
    '600 16px "JetBrains Mono"',
    '500 16px "DM Sans"',
    '600 16px "DM Sans"',
  ];
  try {
    await Promise.all(specs.map((spec) => document.fonts.load(spec)));
  } catch {
    /* Fall back to system fonts; nothing else depends on the load promise. */
  }
}

function hasFiles(event) {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i += 1) {
    if (types[i] === 'Files') return true;
  }
  return false;
}

function bindEvents() {
  // Opening files --------------------------------------------------------
  els.landingOpenBtn.addEventListener('click', openFilePicker);
  els.privacyCta.addEventListener('click', openFilePicker);
  els.newZipBtn.addEventListener('click', openFilePicker);
  els.fileInput.addEventListener('change', () => {
    const file = els.fileInput.files && els.fileInput.files[0];
    els.fileInput.value = '';
    if (file) handleFile(file);
  });
  els.trySampleBtn.addEventListener('click', handleSample);

  els.dropzone.addEventListener('click', openFilePicker);
  els.dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openFilePicker();
    }
  });

  // Brand link doubles as "back to landing" while in the studio.
  els.brand.addEventListener('click', (event) => {
    if (currentView !== 'studio') return;
    event.preventDefault();
    hideLandingError();
    setView('landing');
  });

  // Drag & drop anywhere on the landing page.
  let dragDepth = 0;
  const clearDrag = () => {
    dragDepth = 0;
    els.dropzone.classList.remove('is-dragging');
  };
  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    if (currentView === 'landing' && !loading) els.dropzone.classList.add('is-dragging');
  });
  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = currentView === 'landing' && !loading ? 'copy' : 'none';
    }
  });
  window.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropzone.classList.remove('is-dragging');
  });
  window.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    clearDrag();
    if (currentView !== 'landing' || loading) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) handleFile(file);
  });
  window.addEventListener('dragend', clearDrag);
  window.addEventListener('blur', clearDrag);

  // Preview transport ----------------------------------------------------
  els.playBtn.addEventListener('click', () => {
    if (player && project) player.togglePlay();
  });
  els.restartBtn.addEventListener('click', () => {
    if (player && project) player.restart();
  });
  els.timelineRange.addEventListener('input', () => {
    if (!player || !project || !player.timeline) return;
    if (player.playing) player.pause();
    player.seek(Number(els.timelineRange.value));
  });
  for (const btn of els.modeButtons) {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  }

  // Style controls -------------------------------------------------------
  els.colsRange.min = String(COLS_MIN);
  els.colsRange.max = String(COLS_MAX);
  els.colsRange.addEventListener('input', () => {
    if (!settings || !project) return;
    settings.cols = clampCols(els.colsRange.value);
    updateGridUI();
    scheduleRender(90);
  });

  for (const [key, ctl] of Object.entries(GRADE_CONTROLS)) {
    ctl.input.addEventListener('input', () => {
      if (!settings) return;
      const raw = Number(ctl.input.value);
      settings[key] = key === 'gamma' ? Math.round(raw * 100) / 100 : raw;
      ctl.output.textContent = ctl.format(settings[key]);
      setRangeFill(ctl.input, settings[key]);
      scheduleRender(90);
    });
  }

  els.resetGradeBtn.addEventListener('click', () => {
    if (!project || !settings) return;
    Object.assign(settings, DEFAULT_GRADE);
    syncSettingsUI();
    renderNow();
  });
  els.resetAllBtn.addEventListener('click', () => {
    if (!project || !settings) return;
    settings = defaultSettingsFor(project.width, project.height);
    syncSettingsUI();
    renderNow();
    showToast({
      kind: 'info',
      title: 'Style reset',
      message: 'Resolution, character set, palette and grade are back to defaults.',
      duration: 3600,
    });
  });

  // Export ---------------------------------------------------------------
  els.exportBtn.addEventListener('click', () => handleExport('ascii'));
  els.exportBtnSide.addEventListener('click', () => handleExport('ascii'));
  els.magiskBtn.addEventListener('click', () => handleExport('magisk'));
  els.magiskBtnSide.addEventListener('click', () => handleExport('magisk'));
  els.exportCancelBtn.addEventListener('click', requestCancelExport);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (els.exportOverlay.hidden) return;
    event.preventDefault();
    requestCancelExport();
  });

  window.addEventListener('pagehide', revokeLastExportUrl);
}

async function init() {
  els.studio.setAttribute('tabindex', '-1');
  els.exportCard.setAttribute('tabindex', '-1');

  buildCharsetButtons();
  buildPaletteButtons();
  initPlayer();
  bindEvents();

  await loadFonts();
  resolveFonts();

  demo = initLandingDemo(els.demoCanvas, {
    onGrid: ({ cols, rows }) => {
      els.demoGridLabel.textContent = `${cols} × ${rows}`;
    },
  });
  if (currentView === 'landing') demo.start();
}

init().catch((error) => {
  // Never leave the page half-wired without a trace.
  console.error(error);
  resolveFonts();
});
