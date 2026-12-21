#!/usr/bin/env python3
"""Build the bundled demo bootanimation.zip.

The animation is a small procedural 'orbital glow' sequence:
  part0  intro      (14 frames)
  part1  main loop  (28 frames, infinite)
  part2  outro      (12 frames)
480x800 @ 24 fps.  Run from the repo root: python3 tools/make_demo.py
"""
from __future__ import annotations

import io
import math
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

W, H = 480, 800
FPS = 24
CX, CY = W / 2, 392.0
OUT = Path(__file__).resolve().parent.parent / "samples" / "demo-bootanimation.zip"

Y, X = np.mgrid[0:H, 0:W].astype(np.float32)

# ----------------------------------------------------------------------------
# Small colour helpers
# ----------------------------------------------------------------------------

def hsv_to_rgb(h, s, v):
    h = np.mod(h, 1.0)
    i = np.floor(h * 6.0).astype(np.int32)
    f = h * 6.0 - i
    p = v * (1.0 - s)
    q = v * (1.0 - f * s)
    t = v * (1.0 - (1.0 - f) * s)
    i = i % 6
    r = np.choose(i, [v, q, p, p, t, v])
    g = np.choose(i, [t, v, v, q, p, p])
    b = np.choose(i, [p, p, t, v, v, q])
    return np.stack([r, g, b], axis=-1)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def ease_out_cubic(t):
    return 1.0 - (1.0 - t) ** 3


def ease_in_cubic(t):
    return t ** 3


def ease_in_out(t):
    return t * t * (3.0 - 2.0 * t)


# Static star field and background vignette, reused by every frame.
rng = np.random.default_rng(20261221)
STARS = []
for _ in range(120):
    sx = rng.uniform(12, W - 12)
    sy = rng.uniform(40, H - 60)
    size = rng.choice([1, 1, 1, 2, 2, 3])
    phase = rng.uniform(0, math.tau)
    warm = rng.uniform(0, 1)
    STARS.append((sx, sy, size, phase, warm))

NX = (X - CX) / (W * 0.5)
NY = (Y - CY) / (H * 0.5)
BG_GLOW = np.exp(-((NX * 1.05) ** 2 + (NY * 1.35) ** 2) * 1.15)
BG_GRID = np.clip(1.0 - np.abs(np.sin(X * 0.026) * np.cos(Y * 0.026)) * 1.6, 0.0, 1.0)


def make_background(time_phase: float = 0.0, glow_strength: float = 1.0) -> np.ndarray:
    # Deep indigo dusk gradient.
    top = np.array([7, 11, 28], dtype=np.float32)
    bottom = np.array([10, 8, 30], dtype=np.float32)
    t = Y[..., None] / H
    img = top * (1 - t) + bottom * t
    # faint teal / magenta colour wash
    teal = np.exp(-(((X - 70) / 260) ** 2 + ((Y - 120) / 300) ** 2))
    violet = np.exp(-(((X - 430) / 250) ** 2 + ((Y - 610) / 320) ** 2))
    img = img + teal[..., None] * np.array([0, 62, 70], dtype=np.float32) * 0.55
    img = img + violet[..., None] * np.array([86, 28, 96], dtype=np.float32) * 0.55
    # central halo
    img = img + BG_GLOW[..., None] * np.array([26, 54, 92], dtype=np.float32) * glow_strength
    # barely-there technical grid
    img = img + (BG_GRID[..., None] ** 10) * np.array([24, 46, 52], dtype=np.float32) * 0.25
    # stars
    stars = np.zeros_like(img)
    for sx, sy, size, phase, warm in STARS:
        twinkle = 0.65 + 0.35 * math.sin(phase + time_phase)
        col = np.array([200, 226, 255], dtype=np.float32) if warm < 0.6 else np.array([255, 220, 180], dtype=np.float32)
        x0, x1 = int(max(0, sx - size * 2)), int(min(W, sx + size * 2 + 1))
        y0, y1 = int(max(0, sy - size * 2)), int(min(H, sy + size * 2 + 1))
        gx = np.exp(-(((X[y0:y1, x0:x1] - sx) / (size * 0.8)) ** 2 + ((Y[y0:y1, x0:x1] - sy) / (size * 0.8)) ** 2))
        stars[y0:y1, x0:x1] += gx[..., None] * col * (0.45 + 0.55 * twinkle) * (1.2 / max(1, size))
    # vignette
    vig = np.clip(1.0 - 0.55 * (((X - W / 2) / (W * 0.72)) ** 2 + ((Y - H / 2) / (H * 0.72)) ** 2), 0.25, 1.0)
    return np.clip(img + stars, 0, 255) * vig[..., None]


BG_BASE = make_background(0.0)


def add_glow_layer(canvas: np.ndarray, layer: np.ndarray, blur: float = 14.0, strength: float = 0.7) -> None:
    """Additively blend a blurred copy of `layer` back into `canvas` (in-place)."""
    if float(layer.max()) <= 0.001:
        return
    blurred = Image.fromarray(np.clip(layer, 0, 255).astype(np.uint8), "RGB").filter(ImageFilter.GaussianBlur(blur))
    canvas += np.asarray(blurred, dtype=np.float32) * strength


def draw_orb(canvas: np.ndarray, radius: float, phase: float, alpha: float, scale_x: float = 1.0, scale_y: float = 1.0) -> None:
    if radius <= 0.5 or alpha <= 0.002:
        return
    dx = (X - CX) / scale_x
    dy = (Y - (CY - 6.0)) / scale_y
    r = np.sqrt(dx * dx + dy * dy)
    inside = r < radius
    nx = np.clip(dx / radius, -1, 1)
    ny = np.clip(dy / radius, -1, 1)
    nz = np.sqrt(np.clip(1.0 - nx * nx - ny * ny, 0.0, 1.0))

    theta = np.arctan2(ny, nx)
    # Swirling hue bands; phase turns the palette around the sphere.
    hue = phase + theta / math.tau * 1.15 + ny * 0.16 + 0.02 * np.sin(ny * 9.0 + phase * math.tau)
    base = hsv_to_rgb(hue, 0.70 + 0.18 * (1 - nz), 1.0)

    light = np.array([-0.48, -0.58, 0.66], dtype=np.float32)
    light /= np.linalg.norm(light)
    diffuse = np.clip(nx * light[0] + ny * light[1] + nz * light[2], 0.0, 1.0)
    shade = 0.30 + 0.78 * diffuse ** 0.85
    # glossy highlight and bright rim
    spec = np.exp(-(((nx + 0.38) / 0.30) ** 2 + ((ny + 0.44) / 0.24) ** 2)) ** 1.5
    rim = (1.0 - nz) ** 2.6
    band = 0.5 + 0.5 * np.sin((ny * 13.0 + nx * 2.2 + phase * 4.0) * math.pi)
    colour = base * shade[..., None] * 255.0
    colour += (spec[..., None] ** 1.2) * np.array([255, 250, 236], dtype=np.float32) * 0.95
    colour += (band[..., None] ** 3) * base * 26.0
    colour += rim[..., None] * base * 120.0
    colour *= alpha
    canvas[inside] = canvas[inside] * (1.0 - alpha * 0.92) + colour[inside] * 0.92

    # soft halo / aura just outside the sphere
    halo = np.exp(-np.clip(r - radius, 0, None) / 26.0) * (r >= radius) * alpha
    aura_col = hsv_to_rgb(phase + theta / math.tau + 0.08, 0.62, 1.0) * 255.0
    canvas += (halo[..., None] ** 1.6) * aura_col * 0.36


def draw_ring(canvas: np.ndarray, rotation: float, draw: float, alpha: float, hue_shift: float = 0.0) -> list[tuple[float, float, float]]:
    """Draw a tilted orbit ellipse. Returns moon positions in draw order."""
    if alpha <= 0.002 or draw <= 0.001:
        return []
    tilt = math.radians(-17.0)
    ct, st = math.cos(tilt), math.sin(tilt)
    a, b = 206.0, 62.0
    ox, oy = 0.0, -18.0
    px = X - (CX + ox)
    py = Y - (CY + oy)
    ux = px * ct + py * st
    uy = -px * st + py * ct
    rr = np.sqrt((ux / a) ** 2 + (uy / b) ** 2)
    angle = np.arctan2(uy / b, ux / a)  # -pi..pi
    # Draw-on sweep from the left side around the ellipse.
    sweep = ((angle + math.pi) / math.tau) % 1.0
    visible = smoothstep(draw - 0.05, draw + 0.02, sweep) * smoothstep(0.0, 0.02, sweep)
    band = np.exp(-(((rr - 1.0) * (a * 0.5 + b * 0.5)) / 3.2) ** 2)
    band_soft = np.exp(-(((rr - 1.0) * (a * 0.5 + b * 0.5)) / 11.0) ** 2)
    hue = hue_shift + 0.52 + 0.16 * np.cos(angle - rotation) + 0.06 * np.sin(angle * 3.0)
    col = hsv_to_rgb(hue, 0.58, 1.0) * 255.0
    # fade the far half slightly to sell depth
    depth = 0.55 + 0.45 * (0.5 + 0.5 * np.cos(angle - 0.6))
    layer = (band[..., None] * 1.0 + band_soft[..., None] * 0.42) * col
    layer *= (visible * depth * alpha)[..., None]
    canvas += layer * 0.95
    # fine bright core
    canvas += (np.exp(-(((rr - 1.0) * (a * 0.5 + b * 0.5)) / 1.1) ** 2) * visible * alpha * 0.5)[..., None] * np.array([235, 248, 255], dtype=np.float32)

    moons = []
    for k in range(3):
        ang = rotation + k * math.tau / 3
        mx = CX + ox + a * math.cos(ang) * ct - b * math.sin(ang) * st
        my = CY + oy + a * math.cos(ang) * ct * 0 + a * math.cos(ang) * st + b * math.sin(ang) * ct
        # keep the moon on the drawn part of the orbit
        sweep_m = ((ang + math.pi) / math.tau) % 1.0
        a_m = alpha * smoothstep(0.0, 0.06, draw - sweep_m + 0.06) if draw < 0.999 else alpha
        moons.append((mx, my, a_m, k))
    return moons


def draw_moon(canvas: np.ndarray, mx: float, my: float, mr: float, alpha: float, hue: float) -> None:
    if alpha <= 0.01:
        return
    d = np.sqrt((X - mx) ** 2 + (Y - my) ** 2)
    glow = np.exp(-((d / (mr * 3.4)) ** 2))
    halo_col = hsv_to_rgb(hue, 0.55, 1.0) * 255.0
    canvas += glow[..., None] * halo_col * 0.75 * alpha
    body = d < mr
    if not body.any():
        return
    core = np.exp(-((d / (mr * 0.62)) ** 2))
    col = hsv_to_rgb(hue, 0.38, 1.0) * 255.0
    hot = np.array([255, 252, 244], dtype=np.float32)
    blend = col * (1.0 - core[..., None] * 0.72) + hot * (core[..., None] * 0.72)
    canvas[body] = canvas[body] * (1.0 - alpha * 0.95) + blend[body] * alpha * 0.95


def compose(
    orb_r: float,
    orb_phase: float,
    orb_alpha: float,
    orb_sx: float,
    orb_sy: float,
    ring_rot: float,
    ring_draw: float,
    ring_alpha: float,
    moon_alpha: float,
    bg_phase: float,
    glow: float = 1.0,
    flash: float = 0.0,
) -> Image.Image:
    canvas = (BG_BASE * (0.82 + 0.18 * glow)).copy()
    if bg_phase:
        canvas += (make_background(bg_phase, glow) - make_background(0.0, glow)) * 0.9

    # Atmosphere glow behind everything.
    aura = np.exp(-(((X - CX) / 210) ** 2 + ((Y - (CY - 6)) / 190) ** 2))
    canvas += aura[..., None] * np.array([34, 74, 130], dtype=np.float32) * (0.55 * orb_alpha * glow)
    canvas += (np.exp(-(((X - CX) / 240) ** 2 + ((Y - (CY - 6)) / 240) ** 2)) * flash)[..., None] * np.array([190, 226, 255], dtype=np.float32)

    glow_layer = np.zeros_like(canvas)
    moons = draw_ring(glow_layer, ring_rot, ring_draw, ring_alpha)
    draw_orb(glow_layer, orb_r, orb_phase, orb_alpha, orb_sx, orb_sy)
    add_glow_layer(canvas, glow_layer, blur=18.0, strength=0.78)
    canvas += glow_layer

    for mx, my, ma, k in moons:
        moon_layer = np.zeros_like(canvas)
        hue_m = (0.09 + 0.17 * k + ring_rot / math.tau * 0.2) % 1.0  # warm gold, coral, mint
        draw_moon(moon_layer, mx, my, 13.0 + 2.0 * math.sin(k * 1.7), ma * moon_alpha, hue_m)
        add_glow_layer(canvas, moon_layer, blur=10.0, strength=0.9)
        canvas += moon_layer

    # gentle vignette at the end for depth
    vig = np.clip(1.0 - 0.34 * (((X - W / 2) / (W * 0.62)) ** 2 + ((Y - H / 2) / (H * 0.62)) ** 2), 0.35, 1.0)
    canvas *= vig[..., None]
    return Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), "RGB")


def intro_frame(i: int, n: int) -> Image.Image:
    t = ease_out_cubic(i / (n - 1))
    settle = 0.5 + 0.5 * math.cos((i / (n - 1)) * math.pi)
    r = 12 + (116 - 12) * t
    phase = 0.60 + 0.22 * (1 - t)
    return compose(
        orb_r=r * (1.0 + 0.035 * math.sin(i * 0.9) * settle),
        orb_phase=phase,
        orb_alpha=min(1.0, 0.3 + i / 3.0),
        orb_sx=1.0 + 0.16 * (1 - t) * math.sin(i * 0.7),
        orb_sy=1.0 - 0.10 * (1 - t),
        ring_rot=-1.2 + 1.75 * ease_in_out(i / (n - 1)),
        ring_draw=smoothstep(0.10, 0.92, i / (n - 1)),
        ring_alpha=0.25 + 0.75 * smoothstep(0.08, 0.7, i / (n - 1)),
        moon_alpha=smoothstep(0.35, 0.95, i / (n - 1)),
        bg_phase=i * 0.035,
        glow=0.55 + 0.45 * t,
        flash=0.16 * (1 - t) ** 2,
    )


def loop_frame(i: int, n: int) -> Image.Image:
    u = i / n
    pulse = 0.5 - 0.5 * math.cos(u * math.tau)
    return compose(
        orb_r=112.0 + 7.0 * pulse,
        orb_phase=0.60 + u,
        orb_alpha=1.0,
        orb_sx=1.0 + 0.022 * math.sin(u * math.tau * 2),
        orb_sy=1.0 + 0.022 * math.cos(u * math.tau * 2),
        ring_rot=0.55 + u * math.tau,
        ring_draw=1.0,
        ring_alpha=0.92 + 0.08 * pulse,
        moon_alpha=1.0,
        bg_phase=0.4 + u * math.tau,
        glow=0.85 + 0.15 * pulse,
    )


def outro_frame(i: int, n: int) -> Image.Image:
    t = i / (n - 1)
    r = 118.0 * (1.0 - ease_in_cubic(t))
    flash = 0.62 * math.exp(-((t - 0.08) / 0.11) ** 2)
    return compose(
        orb_r=r,
        orb_phase=1.60 + 0.38 * t,
        orb_alpha=1.0 - 0.75 * ease_in_cubic(t),
        orb_sx=1.0 + 0.45 * ease_out_cubic(t),
        orb_sy=1.0 + 0.20 * ease_out_cubic(t),
        ring_rot=0.55 + math.tau + 1.3 * ease_out_cubic(t),
        ring_draw=1.0,
        ring_alpha=0.95 * (1.0 - 0.8 * t),
        moon_alpha=1.0 - t,
        bg_phase=0.4 + math.tau + t * 1.4,
        glow=1.0 - 0.6 * t,
        flash=flash,
    )


def frame_png(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    # A 256-colour palette keeps the bundled demo light without changing how
    # the ASCII renderer reads it (cells are averaged before mapping).
    q = img.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.FLOYDSTEINBERG)
    q.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    desc = f"{W} {H} {FPS}\nc 1 0 part0\nc 0 0 part1\nc 1 0 part2\n"
    contact = []
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_STORED) as zf:
        zf.writestr("desc.txt", desc)
        for part, count, fn in (
            ("part0", 14, intro_frame),
            ("part1", 28, loop_frame),
            ("part2", 12, outro_frame),
        ):
            for i in range(count):
                img = fn(i, count)
                data = frame_png(img)
                zf.writestr(f"{part}/{i:04d}.png", data)
                if i in (0, count // 2, count - 1):
                    contact.append((f"{part}/{i:04d}", img.resize((240, 400), Image.Resampling.LANCZOS)))
    # Contact sheet for visual review (kept out of the zip).
    sheet = Image.new("RGB", (240 * len(contact), 400), (0, 0, 0))
    for k, (_, im) in enumerate(contact):
        sheet.paste(im, (240 * k, 0))
    sheet.save(Path(__file__).resolve().parent / "demo-contact-sheet.png")
    print(f"wrote {OUT} ({OUT.stat().st_size / 1024:.0f} KiB)")


if __name__ == "__main__":
    main()
