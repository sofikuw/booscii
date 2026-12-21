/**
 * Preview playback engine.
 *
 * Owns three things:
 *  1. the desc.txt-expanded timeline (loops, pauses, infinite-part preview),
 *  2. cached ASCII canvases for every unique source frame, and
 *  3. a small requestAnimationFrame clock that draws the right frame at FPS.
 *
 * Rendering new settings is cancellation-safe: a newer render invalidates an
 * older one, and the old preview keeps playing until its replacement is ready.
 */

import { buildTimeline } from './format.js';
import {
  backgroundFor,
  previewDimensions,
  renderAsciiFrame,
  rgbCss,
  sourceBackgroundFor,
} from './renderer.js';
import { yieldToMain } from './schedule.js';

export class PreviewPlayer {
  constructor(elements, callbacks = {}) {
    this.el = elements;
    this.cb = callbacks;
    this.canvas = elements.canvas;
    this.ctx = this.canvas.getContext('2d');

    this.project = null;
    this.settings = null;
    this.timeline = null;
    this.previewDims = { width: 1, height: 1 };
    this.previews = new Map();

    this.mode = 'ascii';
    this.playing = false;
    this.pendingPlay = false;
    this.step = 0;
    this.accum = 0;
    this.lastTick = 0;
    this.raf = 0;
    this.renderToken = 0;
    this.lastDrawnStep = -1;
    this.lastDrawnMode = '';

    this._tick = this._tick.bind(this);
    this._fit = this.fitCanvas.bind(this);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.fitCanvas());
      this.resizeObserver.observe(elements.wrap);
    }
    window.addEventListener('resize', this._fit);

    this.onVisibility = () => {
      // rAF stops in hidden tabs; clamp delta in _tick so we resume cleanly.
      if (!document.hidden) this.lastTick = performance.now();
    };
    document.addEventListener('visibilitychange', this.onVisibility);
  }

  // ---------------------------------------------------------------- project

  setProject(project, { settings, autoplay = true }) {
    this.pause();
    this.renderToken += 1;
    this.project = project;
    this.settings = { ...settings };
    this.timeline = buildTimeline(project);
    this.step = 0;
    this.accum = 0;
    this.lastDrawnStep = -1;
    this.previews = new Map();
    this.pendingPlay = Boolean(autoplay);
    this.previewDims = previewDimensions(project.width, project.height);

    this.canvas.width = this.previewDims.width;
    this.canvas.height = this.previewDims.height;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.fitCanvas();
    this.clearDisplay();

    this.cb.onTimeline?.({
      timeline: this.timeline,
      project,
      previewDims: this.previewDims,
      duration: this.timeline.steps.length / project.fps,
    });
    this.renderPreviews();
  }

  destroy() {
    this.pause();
    this.renderToken += 1;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    window.removeEventListener('resize', this._fit);
    document.removeEventListener('visibilitychange', this.onVisibility);
    cancelAnimationFrame(this.raf);
  }

  // ---------------------------------------------------------------- settings

  setSettings(settings) {
    this.settings = { ...settings };
    if (this.project) this.renderPreviews();
  }

  /** Re-render every preview frame for the current settings. */
  async renderPreviews() {
    if (!this.project || !this.settings) return;
    const token = (this.renderToken += 1);
    const project = this.project;
    const settings = { ...this.settings };
    const { width: outW, height: outH } = this.previewDims;
    const next = new Map();
    // On a first pass there is nothing to keep on screen while we work, so
    // publish frames as they finish; the stage fills in instead of staying
    // blank until the whole pass ends. Later passes swap in atomically and
    // the previous (stale but valid) preview keeps playing meanwhile.
    const publishWhileRendering = this.previews.size === 0;

    this.cb.onRenderStart?.({ total: project.frames.length });

    for (let i = 0; i < project.frames.length; i += 1) {
      if (token !== this.renderToken) return;
      const frame = project.frames[i];
      const part = project.parts[frame.partIndex];
      const canvas = renderAsciiFrame(frame.bitmap, project.width, project.height, part, settings, {
        targetWidth: outW,
        targetHeight: outH,
      });
      if (token !== this.renderToken) return;
      next.set(frame.id, canvas);
      if (publishWhileRendering) {
        this.previews.set(frame.id, canvas);
        const shown = this.timeline?.steps[this.step];
        if (shown && shown.frameId === frame.id) {
          this.lastDrawnStep = -1;
          this.lastDrawnMode = '';
          this.draw();
        }
      }
      this.cb.onRenderProgress?.({ done: i + 1, total: project.frames.length });
      if (i < project.frames.length - 1) await yieldToMain();
    }

    if (token !== this.renderToken) return;
    this.previews = next;
    this.lastDrawnStep = -1;
    this.lastDrawnMode = '';
    this.cb.onRenderEnd?.();
    this.draw();

    if (this.pendingPlay) {
      this.pendingPlay = false;
      this.play();
    }
  }

  // ------------------------------------------------------------------ mode

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.lastDrawnStep = -1;
    this.lastDrawnMode = '';
    this.draw();
    this.cb.onModeChange?.({ mode });
  }

  // ------------------------------------------------------------- transport

  play() {
    if (!this.project || !this.timeline || !this.timeline.steps.length) return;
    if (this.playing) return;
    this.pendingPlay = false;
    this.playing = true;
    this.lastTick = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this._tick);
    this.cb.onPlayState?.({ playing: true });
  }

  pause() {
    this.pendingPlay = false;
    cancelAnimationFrame(this.raf);
    if (this.playing) {
      this.playing = false;
      this.cb.onPlayState?.({ playing: false });
    }
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play();
  }

  restart() {
    this.seek(0);
  }

  seek(index) {
    if (!this.timeline || !this.timeline.steps.length) return;
    const len = this.timeline.steps.length;
    const next = Math.max(0, Math.min(len - 1, Math.round(Number(index) || 0)));
    this.step = next;
    this.accum = 0;
    this.lastTick = performance.now();
    this.draw();
  }

  jumpToPart(partIndex) {
    if (!this.timeline) return;
    const segment = this.timeline.segments.find((s) => s.partIndex === partIndex);
    if (segment) this.seek(segment.start);
  }

  // --------------------------------------------------------------- playback

  _tick(now) {
    if (!this.playing || !this.timeline) return;
    const len = this.timeline.steps.length;
    const dt = Math.min(0.1, Math.max(0, (now - this.lastTick) / 1000));
    this.lastTick = now;
    this.accum += dt * (this.project?.fps || 24);

    if (this.accum >= 1) {
      const advance = Math.floor(this.accum);
      this.accum -= advance;
      this.step = (this.step + advance) % len;
      this.draw();
    }
    this.raf = requestAnimationFrame(this._tick);
  }

  clearDisplay() {
    const { width, height } = this.previewDims;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = '#020504';
    this.ctx.fillRect(0, 0, width, height);
  }

  draw() {
    if (!this.project || !this.timeline) return;
    const stepObj = this.timeline.steps[this.step];
    if (!stepObj) return;

    // Skip redundant repaints when paused/seeking to the same frame.
    if (this.lastDrawnStep === this.step && this.lastDrawnMode === this.mode && !this.playing) {
      // Still notify if a preview render replaced the cached canvases.
      const cached = this.mode === 'ascii' ? this.previews.get(stepObj.frameId) : stepObj.frame.bitmap;
      if (cached !== this.lastDrawnAsset) {
        // fall through to redraw
      } else {
        this.emitStep(stepObj);
        return;
      }
    }

    const ctx = this.ctx;
    const { width, height } = this.previewDims;
    const part = this.project.parts[stepObj.partIndex];
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (this.mode === 'ascii') {
      const preview = this.previews.get(stepObj.frameId);
      this.lastDrawnAsset = preview || null;
      ctx.fillStyle = rgbCss(backgroundFor(part, this.settings));
      ctx.fillRect(0, 0, width, height);
      if (preview) ctx.drawImage(preview, 0, 0);
    } else {
      this.lastDrawnAsset = stepObj.frame.bitmap;
      ctx.fillStyle = rgbCss(sourceBackgroundFor(part));
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      try {
        ctx.drawImage(stepObj.frame.bitmap, 0, 0, width, height);
      } catch {
        /* ignore broken bitmap */
      }
    }

    this.lastDrawnStep = this.step;
    this.lastDrawnMode = this.mode;
    this.emitStep(stepObj);
  }

  emitStep(stepObj) {
    const total = this.timeline.steps.length;
    this.cb.onStep?.({
      step: this.step,
      total,
      hold: stepObj.hold,
      partIndex: stepObj.partIndex,
      frame: stepObj.frame,
      stepObj,
      time: this.step / this.project.fps,
      duration: total / this.project.fps,
      fps: this.project.fps,
    });
  }

  // ---------------------------------------------------------------- layout

  fitCanvas() {
    if (!this.project) return;
    const wrap = this.el.wrap;
    if (!wrap) return;
    const styles = getComputedStyle(wrap);
    const padX = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight);
    const padY = parseFloat(styles.paddingTop) + parseFloat(styles.paddingBottom);
    const availW = wrap.clientWidth - padX - 26; // frame border + bezel
    const availH = wrap.clientHeight - padY - 26;
    if (availW < 40 || availH < 40) return;

    const aspect = this.project.width / this.project.height;
    let cssW = availW;
    let cssH = cssW / aspect;
    if (cssH > availH) {
      cssH = availH;
      cssW = cssH * aspect;
    }
    cssW = Math.max(64, Math.floor(cssW));
    cssH = Math.max(64, Math.floor(cssH));
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
  }
}
