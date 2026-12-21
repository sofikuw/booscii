/**
 * Landing-page live demo: a rotating torus, ray-marched and drawn as
 * coloured ASCII on a canvas. Purely decorative (aria-hidden), pauses when
 * the tab is hidden or when the studio takes over, and renders a single
 * still frame when the visitor prefers reduced motion.
 */

const RAMP = " .'`^\",:;Il!i><~+_-?][}{1)(|\\/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$";
const TARGET_FPS = 24;
const CELL_ASPECT = 0.6 / 1.06;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const mix = (a, b, t) => a + (b - a) * t;
const norm3 = (x, y, z) => {
  const l = Math.hypot(x, y, z) || 1;
  return [x / l, y / l, z / l];
};
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const R = 1.02;
const r = 0.4;
const RO = [0, 0, 3.72];
const CAM_SCALE = 0.5;
const LIGHT_KEY = norm3(-0.48, 0.78, 0.72);
const LIGHT_FILL = norm3(0.82, -0.25, 0.45);

const COLOR_A = [96, 190, 176]; // muted teal
const COLOR_B = [242, 165, 65]; // phosphor amber
const COLOR_C = [255, 132, 96]; // warm rim

function rotateX(x, y, z, c, s) {
  return [x, y * c - z * s, y * s + z * c];
}
function rotateY(x, y, z, c, s) {
  return [x * c + z * s, y, -x * s + z * c];
}

export function initLandingDemo(canvas, callbacks = {}) {
  if (!canvas) return { start() {}, stop() {}, destroy() {} };
  const ctx = canvas.getContext('2d');
  const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  let running = false;
  let active = false; // whether landing is the visible view
  let raf = 0;
  let resizeRaf = 0;
  let lastFrame = 0;
  let startTime = 0;

  let cssW = 0;
  let cssH = 0;
  let cols = 0;
  let rows = 0;
  let cellW = 0;
  let cellH = 0;
  let fontPx = 0;

  function layout() {
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return false;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cssW = rect.width;
    cssH = rect.height;
    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    cols = cssW < 420 ? 58 : cssW < 680 ? 74 : 88;
    rows = Math.max(12, Math.round((cols * CELL_ASPECT) / (cssW / cssH)));
    cellW = cssW / cols;
    cellH = cssH / rows;
    fontPx = cellH / 1.06;
    callbacks.onGrid?.({ cols, rows });
    return true;
  }

  function drawFrame(time) {
    if (!cols || !rows) return;
    ctx.clearRect(0, 0, cssW, cssH);
    ctx.font = `500 ${fontPx}px "JetBrains Mono", "DejaVu Sans Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // ---- object rotation matrices (inverse for rays, forward for normals)
    const spin = 0.55 + time * 0.62;
    const tilt = -0.66 + Math.sin(time * 0.5) * 0.09;
    const cs = Math.cos(spin);
    const ss = Math.sin(spin);
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    const roi = rotateY(...rotateX(RO[0], RO[1], RO[2], ct, -st), -ss, cs);

    const aspect = cssW / cssH;
    const halfY = CAM_SCALE;
    const halfX = CAM_SCALE * aspect;
    const rampLen = RAMP.length;
    const moments = time * 0.85;

    for (let row = 0; row < rows; row += 1) {
      const v = 1 - (2 * (row + 0.5)) / rows;
      for (let col = 0; col < cols; col += 1) {
        const u = (2 * (col + 0.5)) / cols - 1;
        const rdx = u * halfX;
        const rdy = v * halfY;
        const rdz = 1;
        const invLen = 1 / Math.hypot(rdx, rdy, rdz);
        const rwx = rdx * invLen;
        const rwy = rdy * invLen;
        const rwz = rdz * invLen;
        const rdi = rotateY(...rotateX(rwx, rwy, rwz, ct, -st), -ss, cs);

        // Short bounding-sphere rejection keeps empty cells cheap.
        const b = roi[0] * rdi[0] + roi[1] * rdi[1] + roi[2] * rdi[2];
        const c2 = dot3(roi, roi) - (R + r + 0.05) ** 2;
        const disc = b * b - c2;
        let hit = false;
        let t = 0;
        let lx = 0;
        let ly = 0;
        let lz = 0;

        if (disc > 0) {
          const root = Math.sqrt(disc);
          // Ray origin is the camera, so the sphere-entry distance is b - sqrt(disc).
          let tt = Math.max(0.1, b - root);
          const tMax = b + root;
          for (let i = 0; i < 40; i += 1) {
            // Camera is the ray origin. In object space the torus sits at the
            // origin and the camera sits at -roi, so p(t) = rdi * t - roi.
            lx = rdi[0] * tt - roi[0];
            ly = rdi[1] * tt - roi[1];
            lz = rdi[2] * tt - roi[2];
            const lxz = Math.hypot(lx, lz);
            const ring = lxz - R;
            const d = Math.hypot(ring, ly) - r;
            if (d < 0.0025) {
              hit = true;
              t = tt;
              break;
            }
            tt += d * 0.9;
            if (tt > tMax) break;
          }
        }

        const x = (col + 0.5) * cellW;
        const y = (row + 0.5) * cellH + cellH * 0.02;

        if (!hit) continue;

        // ---- normal (local → world)
        const lxz = Math.hypot(lx, lz) || 1;
        let nx = ((lx / lxz) * (lxz - R)) / r;
        let ny = ly / r;
        let nz = ((lz / lxz) * (lxz - R)) / r;
        const nLen = Math.hypot(nx, ny, nz) || 1;
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
        const n1 = rotateY(nx, ny, nz, cs, ss);
        const nw = rotateX(n1[0], n1[1], n1[2], ct, st);

        const viewX = -rwx;
        const viewY = -rwy;
        const viewZ = -rwz;
        const ndv = clamp01(dot3(nw, [viewX, viewY, viewZ]));

        const key = clamp01(dot3(nw, LIGHT_KEY));
        const fill = clamp01(dot3(nw, LIGHT_FILL));

        // Blinn-Phong specular with the key light.
        let hx = LIGHT_KEY[0] + viewX;
        let hy = LIGHT_KEY[1] + viewY;
        let hz = LIGHT_KEY[2] + viewZ;
        const hl = Math.hypot(hx, hy, hz) || 1;
        const ndh = clamp01((nw[0] * hx + nw[1] * hy + nw[2] * hz) / hl);
        const spec = Math.pow(ndh, 34) * 0.95;
        const rim = Math.pow(1 - ndv, 2.3);

        const shade = clamp01(0.2 + 0.64 * key + 0.26 * fill + 0.2 * rim + 0.62 * spec);
        const glyphIndex = Math.min(rampLen - 1, Math.floor(shade * (rampLen - 1) + 0.5));
        const glyph = RAMP[glyphIndex];
        if (glyph === ' ') continue;

        // ---- colour: teal and amber bands wrapping the tube, warm rim and specular
        const theta = Math.atan2(lz, lx);
        const band = clamp01(0.5 + 0.5 * Math.sin(theta * 2.0 + ly * 4.6 + moments * 1.25));
        const band2 = clamp01(0.5 + 0.5 * Math.sin(theta * 3.0 - ly * 2.4 - moments * 0.7 + 1.2));
        let cr = mix(COLOR_A[0], COLOR_B[0], band);
        let cg = mix(COLOR_A[1], COLOR_B[1], band);
        let cb = mix(COLOR_A[2], COLOR_B[2], band);
        const coral = clamp01(0.55 * rim + 0.35 * (1 - band2) * 0.6 + 0.28 * key * (1 - band));
        cr = mix(cr, COLOR_C[0], coral);
        cg = mix(cg, COLOR_C[1], coral);
        cb = mix(cb, COLOR_C[2], coral);
        const glow = 0.62 + 0.38 * shade;
        cr = cr * glow + 255 * spec * 0.55;
        cg = cg * glow + 248 * spec * 0.55;
        cb = cb * glow + 230 * spec * 0.55;

        ctx.fillStyle = `rgb(${Math.min(255, Math.round(cr / 8) * 8)},${Math.min(255, Math.round(cg / 8) * 8)},${Math.min(255, Math.round(cb / 8) * 8)})`;
        ctx.fillText(glyph, x, y);
      }
    }
  }

  function loop(now) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (now - lastFrame < 1000 / TARGET_FPS - 1.5) return;
    lastFrame = now;
    const time = (now - startTime) / 1000 + 0.6;
    drawFrame(time);
  }

  function startAnimation() {
    if (running || !active || document.hidden) return;
    if (motionQuery.matches) {
      drawFrame(0.72);
      return;
    }
    running = true;
    lastFrame = 0;
    startTime = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function stopAnimation() {
    running = false;
    cancelAnimationFrame(raf);
    raf = 0;
  }

  function handleResize() {
    cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      if (!active) return;
      if (!layout()) return;
      if (running) {
        // keep the current moment; layout() changed only the grid
        drawFrame((performance.now() - startTime) / 1000 + 0.6);
      } else {
        drawFrame(0.72);
      }
    });
  }

  let resizeObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(canvas);
  } else {
    window.addEventListener('resize', handleResize);
  }

  const onVisibility = () => {
    if (document.hidden) stopAnimation();
    else if (active) startAnimation();
  };
  document.addEventListener('visibilitychange', onVisibility);

  const onMotionChange = () => {
    stopAnimation();
    if (active) startAnimation();
  };
  if (motionQuery.addEventListener) motionQuery.addEventListener('change', onMotionChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);

  return {
    start() {
      active = true;
      // Wait a frame so the canvas has its final laid-out size.
      requestAnimationFrame(() => {
        if (!active) return;
        if (!layout()) return;
        // Paint an immediate still so the panel is never empty on first paint.
        drawFrame(0.62);
        startAnimation();
      });
    },
    stop() {
      active = false;
      stopAnimation();
    },
    destroy() {
      active = false;
      stopAnimation();
      cancelAnimationFrame(resizeRaf);
      if (resizeObserver) resizeObserver.disconnect();
      else window.removeEventListener('resize', handleResize);
      document.removeEventListener('visibilitychange', onVisibility);
      if (motionQuery.removeEventListener) motionQuery.removeEventListener('change', onMotionChange);
      else if (motionQuery.removeListener) motionQuery.removeListener(onMotionChange);
    },
  };
}
