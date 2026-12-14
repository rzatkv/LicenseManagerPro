"""WAF challenge stage 2: server-generated image-selection captcha tiles.

When the stage-1 checkbox verification fails, the visitor is shown a 3x3
grid of pictures and asked to select every tile containing a target object
(«همه عکس‌هایی که خودرو دارند را انتخاب کنید» / "Select all images with
cars"), Cloudflare/Google style.

Tiles are drawn with Pillow only — no external assets, no fonts, and NO
text/letters/numbers inside a tile (that would turn it into a text captcha).
Each tile is rendered at 2x and downscaled for anti-aliasing. Position,
scale, colours, background and generic decoys (sun, clouds, grass, waves…)
vary per tile so byte hashes / positions do not leak the answer. Decoys
never depict another category object, so a tile contains exactly one
category object.

This module is pure rendering: challenge state, expiry and verification
live in the WAF service that calls :func:`generate_grid`.
"""
from __future__ import annotations

import io
import math
import random

from PIL import Image, ImageDraw

TILE_SIZE = 240          # final tile edge, px
_SS = 2                  # supersampling factor for anti-aliasing
_CANVAS = TILE_SIZE * _SS

CATEGORIES: tuple[str, ...] = (
    "car",
    "tree",
    "house",
    "cat",
    "boat",
    "bicycle",
    "traffic_light",
    "airplane",
    "flower",
    "dog",
)

# fa: natural object form for «همه عکس‌هایی که {fa} دارند را انتخاب کنید»
# en: plural form for "Select all images with {en}"
CATEGORY_LABELS: dict[str, dict[str, str]] = {
    "car": {"fa": "خودرو", "en": "cars"},
    "tree": {"fa": "درخت", "en": "trees"},
    "house": {"fa": "خانه", "en": "houses"},
    "cat": {"fa": "گربه", "en": "cats"},
    "boat": {"fa": "قایق", "en": "boats"},
    "bicycle": {"fa": "دوچرخه", "en": "bicycles"},
    "traffic_light": {"fa": "چراغ راهنمایی", "en": "traffic lights"},
    "airplane": {"fa": "هواپیما", "en": "airplanes"},
    "flower": {"fa": "گل", "en": "flowers"},
    "dog": {"fa": "سگ", "en": "dogs"},
}

# ---------------------------------------------------------------------------
# Colour helpers / palettes
# ---------------------------------------------------------------------------

RGB = tuple[int, int, int]

# (sky top, sky bottom, ground) — soft pastel scenes, varied per tile.
_SCENES: list[tuple[RGB, RGB, RGB]] = [
    ((135, 206, 250), (224, 244, 255), (126, 200, 110)),   # classic day
    ((168, 216, 255), (240, 249, 255), (150, 212, 120)),
    ((255, 205, 160), (255, 240, 214), (140, 196, 116)),   # warm morning
    ((196, 181, 253), (237, 233, 255), (132, 204, 140)),   # lavender
    ((153, 246, 228), (236, 253, 245), (110, 190, 110)),   # mint
    ((253, 224, 171), (255, 247, 224), (146, 205, 105)),   # pale gold
    ((147, 197, 253), (219, 234, 254), (120, 195, 125)),
    ((254, 205, 211), (255, 241, 242), (138, 198, 118)),   # rose
]
# Dusk scenes (stars instead of sun) — object colours stay saturated.
_DUSK_SCENES: list[tuple[RGB, RGB, RGB]] = [
    ((71, 85, 140), (168, 140, 190), (62, 110, 78)),
    ((58, 74, 122), (140, 130, 180), (56, 102, 72)),
]

_WATER: list[RGB] = [(56, 150, 210), (38, 132, 196), (72, 164, 214), (30, 120, 186)]
_ROAD: list[RGB] = [(96, 100, 108), (84, 88, 98), (110, 112, 118)]


def _lerp(a: RGB, b: RGB, t: float) -> RGB:
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))  # type: ignore[return-value]


def _shade(c: RGB, f: float) -> RGB:
    """Multiply brightness by f (clamped)."""
    return tuple(max(0, min(255, int(v * f))) for v in c)  # type: ignore[return-value]


# ---------------------------------------------------------------------------
# Canvas / background / decoys
# ---------------------------------------------------------------------------

class _Tile:
    """Drawing context: local coords roughly -160..160 around the object."""

    def __init__(self, rng: random.Random):
        self.rng = rng
        self.img = Image.new("RGB", (_CANVAS, _CANVAS), (255, 255, 255))
        self.d = ImageDraw.Draw(self.img)
        self.cx = _CANVAS / 2 + rng.uniform(-26, 26)
        self.cy = _CANVAS / 2 + rng.uniform(-16, 16)
        self.s = rng.uniform(0.82, 1.12)

    def p(self, x: float, y: float) -> tuple[float, float]:
        return (self.cx + x * self.s, self.cy + y * self.s)

    def pts(self, coords: list[tuple[float, float]]) -> list[tuple[float, float]]:
        return [self.p(x, y) for x, y in coords]

    def box(self, x0: float, y0: float, x1: float, y1: float):
        a, b = self.p(x0, y0), self.p(x1, y1)
        return [a[0], a[1], b[0], b[1]]

    def w(self, width: float) -> int:
        return max(1, int(round(width * self.s)))


def _background(t: _Tile, scene_kind: str) -> bool:
    """Paint sky gradient + ground/water/road. Returns True if dusk."""
    rng, d = t.rng, t.d
    dusk = rng.random() < 0.18
    top, bottom, ground = rng.choice(_DUSK_SCENES if dusk else _SCENES)
    for y in range(_CANVAS):
        d.line([(0, y), (_CANVAS, y)], fill=_lerp(top, bottom, y / _CANVAS))

    if scene_kind == "sky":
        pass  # airplane: sky only
    elif scene_kind == "water":
        wy = int(_CANVAS * rng.uniform(0.62, 0.70))
        water = rng.choice(_WATER)
        d.rectangle([0, wy, _CANVAS, _CANVAS], fill=water)
        # wave highlights
        for _ in range(rng.randint(10, 18)):
            x = rng.uniform(0, _CANVAS - 60)
            y = rng.uniform(wy + 14, _CANVAS - 16)
            ln = rng.uniform(26, 64)
            d.arc([x, y, x + ln, y + 16], start=200, end=340,
                  fill=_shade(water, 1.35), width=4)
        t.water_y = wy  # type: ignore[attr-defined]
    elif scene_kind == "road":
        ry = int(_CANVAS * rng.uniform(0.70, 0.76))
        d.rectangle([0, ry - 26, _CANVAS, ry], fill=ground)          # verge
        d.rectangle([0, ry, _CANVAS, _CANVAS], fill=rng.choice(_ROAD))
        for x in range(-20, _CANVAS, 92):                              # dashes
            d.rectangle([x, ry + 44, x + 48, ry + 56], fill=(245, 240, 200))
        t.ground_y = ry  # type: ignore[attr-defined]
    else:  # ground
        gy = int(_CANVAS * rng.uniform(0.72, 0.80))
        # soft hill behind the object
        hill = _shade(ground, 1.12)
        hx = rng.uniform(-140, 140)
        d.ellipse([hx - 320, gy - 120, hx + 320, gy + 160], fill=hill)
        d.rectangle([0, gy, _CANVAS, _CANVAS], fill=ground)
        t.ground_y = gy  # type: ignore[attr-defined]

    _decoys(t, scene_kind, dusk)
    return dusk


def _decoys(t: _Tile, scene_kind: str, dusk: bool) -> None:
    """Generic background elements. Never a category object."""
    rng, d = t.rng, t.d
    if dusk:
        for _ in range(rng.randint(14, 26)):  # stars
            x, y = rng.uniform(8, _CANVAS - 8), rng.uniform(8, _CANVAS * 0.55)
            r = rng.uniform(2.5, 5)
            d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 250, 210))
        if rng.random() < 0.7:  # moon
            mx, my = rng.choice([(64, 66), (_CANVAS - 70, 60)])
            d.ellipse([mx - 30, my - 30, mx + 30, my + 30], fill=(250, 244, 200))
            d.ellipse([mx - 12, my - 36, mx + 40, my + 24],
                      fill=_lerp((71, 85, 140), (168, 140, 190), 0.15))
    elif rng.random() < 0.75:  # sun
        sx, sy = rng.choice([(66, 68), (_CANVAS - 70, 64), (80, 92)])
        r = rng.uniform(26, 36)
        for ang in range(0, 360, 45):
            a = math.radians(ang + rng.uniform(-6, 6))
            d.line([(sx + math.cos(a) * (r + 8), sy + math.sin(a) * (r + 8)),
                    (sx + math.cos(a) * (r + 24), sy + math.sin(a) * (r + 24))],
                   fill=(255, 190, 60), width=6)
        d.ellipse([sx - r, sy - r, sx + r, sy + r], fill=(255, 214, 84),
                  outline=(255, 180, 50), width=4)

    # clouds
    cloud_fill = (235, 232, 245) if dusk else (255, 255, 255)
    for _ in range(rng.randint(1, 3)):
        cx = rng.uniform(50, _CANVAS - 50)
        cy = rng.uniform(36, _CANVAS * (0.42 if scene_kind == "sky" else 0.30))
        sc = rng.uniform(0.7, 1.25)
        for dx, dy, r in [(-38, 8, 26), (0, -8, 36), (40, 8, 28), (0, 12, 34)]:
            d.ellipse([cx + (dx - r) * sc, cy + (dy - r * 0.72) * sc,
                       cx + (dx + r) * sc, cy + (dy + r * 0.72) * sc],
                      fill=cloud_fill)

    if scene_kind == "ground":  # grass tufts
        gy = getattr(t, "ground_y", int(_CANVAS * 0.76))
        for _ in range(rng.randint(8, 16)):
            x = rng.uniform(6, _CANVAS - 6)
            y = rng.uniform(gy + 12, _CANVAS - 8)
            h = rng.uniform(14, 30)
            for lean in (-7, 0, 7):
                d.line([(x, y), (x + lean, y - h)], fill=(70, 160, 80), width=4)


# ---------------------------------------------------------------------------
# Category drawings (local coords, object roughly within -160..160)
# ---------------------------------------------------------------------------

def _draw_car(t: _Tile) -> None:
    rng, d = t.rng, t.d
    body = rng.choice([(220, 60, 60), (240, 130, 40), (50, 120, 220),
                       (40, 170, 120), (240, 190, 40), (150, 80, 200),
                       (230, 90, 140), (60, 170, 200)])
    dark = _shade(body, 0.72)
    # cabin
    d.polygon(t.pts([(-88, -18), (-58, -82), (38, -82), (82, -18)]), fill=body)
    # windows
    glass = (190, 228, 250)
    d.polygon(t.pts([(-72, -26), (-50, -72), (-8, -72), (-8, -26)]), fill=glass)
    d.polygon(t.pts([(2, -26), (2, -72), (34, -72), (64, -26)]), fill=glass)
    # body
    d.rounded_rectangle(t.box(-148, -24, 148, 52), radius=t.w(26), fill=body)
    d.rectangle(t.box(-148, 26, 148, 52), fill=dark)
    # door outline + handle
    d.rounded_rectangle(t.box(-52, -14, 30, 44), radius=t.w(10),
                        outline=dark, width=t.w(4))
    d.line([t.p(8, 2), t.p(24, 2)], fill=dark, width=t.w(6))
    # lights + bumper hints
    d.ellipse(t.box(124, 2, 146, 22), fill=(255, 240, 170))
    d.ellipse(t.box(-146, 2, -128, 22), fill=(255, 110, 110))
    # wheels
    for wx in (-92, 92):
        d.ellipse(t.box(wx - 36, 22, wx + 36, 94), fill=(38, 40, 48))
        d.ellipse(t.box(wx - 17, 41, wx + 17, 75), fill=(200, 205, 215))
        d.ellipse(t.box(wx - 6, 52, wx + 6, 64), fill=(110, 115, 128))


def _draw_tree(t: _Tile) -> None:
    rng, d = t.rng, t.d
    trunk = rng.choice([(120, 78, 45), (105, 66, 38), (135, 90, 55)])
    leaf = rng.choice([(52, 168, 80), (38, 150, 66), (84, 184, 74),
                       (240, 140, 50), (222, 96, 60)])  # incl. autumn
    # trunk + branches
    d.polygon(t.pts([(-16, 128), (-10, 10), (10, 10), (16, 128)]), fill=trunk)
    d.line([t.p(0, 30), t.p(-44, -16)], fill=trunk, width=t.w(13))
    d.line([t.p(0, 22), t.p(46, -22)], fill=trunk, width=t.w(13))
    if rng.random() < 0.45:  # pine: stacked triangles
        for i, (half, top, bot) in enumerate([(96, -8, 62), (78, -62, 14),
                                              (56, -116, -34)]):
            d.polygon(t.pts([(-half, bot), (half, bot), (0, top)]),
                      fill=_shade(leaf, 1.0 - i * 0.08))
    else:  # round canopy: cluster of circles
        for dx, dy, r in [(0, -78, 74), (-62, -34, 54), (62, -34, 54),
                          (-34, -96, 52), (36, -98, 50), (0, -30, 58)]:
            d.ellipse(t.box(dx - r, dy - r, dx + r, dy + r),
                      fill=_shade(leaf, rng.uniform(0.9, 1.1)))
        if rng.random() < 0.6:  # fruit dots
            fruit = rng.choice([(230, 60, 60), (250, 170, 40)])
            for _ in range(rng.randint(6, 11)):
                a, rr = rng.uniform(0, 6.283), rng.uniform(18, 78)
                x, y = math.cos(a) * rr, -62 + math.sin(a) * rr * 0.8
                d.ellipse(t.box(x - 9, y - 9, x + 9, y + 9), fill=fruit)


def _draw_house(t: _Tile) -> None:
    rng, d = t.rng, t.d
    wall = rng.choice([(255, 240, 214), (255, 224, 196), (226, 240, 255),
                       (255, 228, 232), (232, 248, 224), (250, 243, 200)])
    roof = rng.choice([(196, 64, 52), (150, 84, 52), (90, 100, 130),
                       (176, 72, 92), (70, 130, 110)])
    door_c = rng.choice([(140, 90, 50), (70, 110, 170), (180, 60, 60),
                         (60, 150, 100)])
    # chimney (behind roof)
    d.rectangle(t.box(58, -128, 92, -62), fill=(168, 120, 105))
    d.rectangle(t.box(52, -136, 98, -120), fill=_shade((168, 120, 105), 0.8))
    # walls
    d.rectangle(t.box(-112, -34, 112, 126), fill=wall)
    # roof
    d.polygon(t.pts([(-140, -30), (0, -134), (140, -30)]), fill=roof)
    d.polygon(t.pts([(-140, -30), (0, -134), (140, -30), (118, -30),
                     (0, -112), (-118, -30)]), fill=_shade(roof, 1.12))
    # door
    d.rounded_rectangle(t.box(-30, 34, 30, 126), radius=t.w(12), fill=door_c)
    d.ellipse(t.box(14, 76, 24, 86), fill=(255, 220, 120))
    # windows with cross frames
    for wx in (-88, 56):
        d.rectangle(t.box(wx, 6, wx + 48, 58), fill=(175, 222, 250),
                    outline=_shade(wall, 0.72), width=t.w(5))
        d.line([t.p(wx + 24, 6), t.p(wx + 24, 58)], fill=(255, 255, 255),
               width=t.w(5))
        d.line([t.p(wx, 32), t.p(wx + 48, 32)], fill=(255, 255, 255),
               width=t.w(5))
    # round attic window
    d.ellipse(t.box(-17, -84, 17, -50), fill=(175, 222, 250),
              outline=_shade(roof, 0.75), width=t.w(5))
    # path
    d.polygon(t.pts([(-24, 128), (24, 128), (40, 168), (-40, 168)]),
              fill=(214, 200, 180))


def _draw_cat(t: _Tile) -> None:
    rng, d = t.rng, t.d
    fur = rng.choice([(245, 160, 70), (120, 125, 140), (70, 70, 82),
                      (240, 238, 232), (200, 130, 90), (250, 200, 120)])
    dark = _shade(fur, 0.78)
    pink = (248, 150, 170)
    # tail curling around the side
    d.arc(t.box(6, 16, 156, 150), start=310, end=115, fill=fur, width=t.w(30))
    d.ellipse(t.box(96, 96, 132, 132), fill=fur)  # tail tip blob, joins body
    # body (sitting, pear shape)
    d.ellipse(t.box(-78, -6, 78, 140), fill=fur)
    d.ellipse(t.box(-42, 44, 42, 138), fill=_shade(fur, 1.14))  # belly
    # front legs + paws
    for lx in (-34, 34):
        d.rounded_rectangle(t.box(lx - 15, 66, lx + 15, 140), radius=t.w(14),
                            fill=fur, outline=dark, width=t.w(3))
    # ears
    for sgn in (-1, 1):
        d.polygon(t.pts([(sgn * 66, -88), (sgn * 78, -146), (sgn * 18, -112)]),
                  fill=fur)
        d.polygon(t.pts([(sgn * 58, -98), (sgn * 66, -130), (sgn * 30, -110)]),
                  fill=pink)
    # head
    d.ellipse(t.box(-80, -128, 80, 8), fill=fur)
    # stripes on forehead
    if rng.random() < 0.7:
        for sx in (-30, 0, 30):
            d.line([t.p(sx, -124), t.p(sx, -102)], fill=dark, width=t.w(7))
    # eyes
    for ex in (-32, 32):
        d.ellipse(t.box(ex - 11, -76, ex + 11, -48), fill=(40, 44, 52))
        d.ellipse(t.box(ex - 4, -72, ex + 4, -60), fill=(255, 255, 255))
    # nose + mouth
    d.polygon(t.pts([(-10, -38), (10, -38), (0, -26)]), fill=pink)
    d.arc(t.box(-22, -36, 0, -14), start=20, end=160, fill=dark, width=t.w(4))
    d.arc(t.box(0, -36, 22, -14), start=20, end=160, fill=dark, width=t.w(4))
    # whiskers
    for sgn in (-1, 1):
        for dy, tilt in [(-40, -8), (-30, 2), (-20, 12)]:
            d.line([t.p(sgn * 34, dy), t.p(sgn * 108, dy + tilt)],
                   fill=(90, 90, 100), width=t.w(4))


def _draw_dog(t: _Tile) -> None:
    rng, d = t.rng, t.d
    fur = rng.choice([(196, 140, 84), (240, 230, 210), (110, 110, 122),
                      (150, 100, 64), (230, 190, 130)])
    dark = _shade(fur, 0.72)
    # tail (up, wagging)
    d.line([t.p(-118, -18), t.p(-152, -78)], fill=fur, width=t.w(24))
    d.ellipse(t.box(-168, -96, -136, -64), fill=dark)
    # legs
    for lx in (-92, -56, 58, 94):
        d.rounded_rectangle(t.box(lx - 14, 44, lx + 14, 128), radius=t.w(12),
                            fill=_shade(fur, 0.92))
        d.ellipse(t.box(lx - 16, 116, lx + 20, 134), fill=dark)  # paw
    # body
    d.ellipse(t.box(-128, -52, 96, 66), fill=fur)
    if rng.random() < 0.7:  # spot
        d.ellipse(t.box(-70, -44, 6, 26), fill=dark)
    # head
    d.ellipse(t.box(58, -118, 168, -8), fill=fur)
    # snout
    d.ellipse(t.box(118, -58, 182, -6), fill=_shade(fur, 1.12))
    d.ellipse(t.box(160, -52, 186, -28), fill=(45, 42, 48))       # nose
    d.arc(t.box(126, -40, 168, -2), start=15, end=120, fill=dark, width=t.w(5))
    # floppy ear
    d.ellipse(t.box(66, -124, 112, -34), fill=dark)
    # eye
    d.ellipse(t.box(122, -92, 142, -70), fill=(40, 44, 52))
    d.ellipse(t.box(128, -90, 136, -80), fill=(255, 255, 255))
    # collar
    collar = rng.choice([(220, 60, 60), (50, 120, 220), (40, 170, 120)])
    d.arc(t.box(52, -96, 140, 6), start=300, end=95, fill=collar, width=t.w(15))
    d.ellipse(t.box(88, -22, 106, -4), fill=(255, 210, 80))       # tag


def _draw_boat(t: _Tile) -> None:
    rng, d = t.rng, t.d
    hull = rng.choice([(180, 70, 50), (60, 110, 180), (140, 90, 50),
                       (40, 150, 130), (220, 130, 50)])
    sail = rng.choice([(255, 255, 255), (255, 240, 200), (255, 220, 225),
                       (220, 240, 255)])
    stripe = rng.choice([(220, 60, 60), (50, 120, 220), (240, 160, 40)])
    # mast
    d.line([t.p(0, -138), t.p(0, 58)], fill=(120, 84, 50), width=t.w(10))
    # main sail (right of mast) with stripe
    d.polygon(t.pts([(8, -130), (8, 44), (104, 44)]), fill=sail,
              outline=_shade(sail, 0.82))
    d.polygon(t.pts([(8, -16), (8, 16), (58, 16)]), fill=stripe)
    # jib sail (left)
    d.polygon(t.pts([(-8, -112), (-8, 44), (-82, 44)]),
              fill=_shade(sail, 0.94), outline=_shade(sail, 0.8))
    # flag
    d.polygon(t.pts([(0, -140), (44, -128), (0, -114)]), fill=stripe)
    # hull
    d.polygon(t.pts([(-126, 52), (126, 52), (92, 116), (-92, 116)]), fill=hull)
    d.rectangle(t.box(-126, 52, 126, 70), fill=_shade(hull, 0.78))
    for px in (-64, 0, 64):  # portholes
        d.ellipse(t.box(px - 13, 80, px + 13, 106), fill=(255, 244, 200),
                  outline=_shade(hull, 0.7), width=t.w(4))


def _draw_bicycle(t: _Tile) -> None:
    rng, d = t.rng, t.d
    frame = rng.choice([(220, 60, 60), (50, 120, 220), (40, 170, 120),
                        (240, 140, 40), (150, 80, 200)])
    tire = (42, 44, 52)
    rear, front = (-98, 66), (98, 66)
    seat, head, bb = (-34, -44), (72, -38), (-2, 66)  # bottom bracket
    # wheels + spokes
    for wx, wy in (rear, front):
        d.ellipse(t.box(wx - 58, wy - 58, wx + 58, wy + 58),
                  outline=tire, width=t.w(11))
        for ang in range(0, 360, 45):
            a = math.radians(ang)
            d.line([t.p(wx, wy),
                    t.p(wx + math.cos(a) * 52, wy + math.sin(a) * 52)],
                   fill=(170, 176, 188), width=t.w(3))
        d.ellipse(t.box(wx - 9, wy - 9, wx + 9, wy + 9), fill=(90, 95, 108))
    # frame
    for a, b in [(rear, seat), (seat, head), (head, front),
                 (rear, bb), (bb, seat), (bb, head)]:
        d.line([t.p(*a), t.p(*b)], fill=frame, width=t.w(11))
    # seat + post, handlebar
    d.line([t.p(-34, -44), t.p(-38, -62)], fill=(90, 95, 108), width=t.w(8))
    d.rounded_rectangle(t.box(-64, -76, -14, -58), radius=t.w(9), fill=(70, 50, 40))
    d.line([t.p(72, -38), t.p(80, -64)], fill=(90, 95, 108), width=t.w(8))
    d.arc(t.box(58, -92, 104, -52), start=270, end=90, fill=(60, 62, 72),
          width=t.w(8))
    # pedals
    d.ellipse(t.box(-16, 52, 12, 80), outline=(90, 95, 108), width=t.w(6))
    d.line([t.p(-2, 66), t.p(-24, 88)], fill=(90, 95, 108), width=t.w(7))
    d.line([t.p(-2, 66), t.p(20, 44)], fill=(90, 95, 108), width=t.w(7))


def _draw_traffic_light(t: _Tile) -> None:
    rng, d = t.rng, t.d
    pole = (88, 92, 104)
    # pole + base
    d.rectangle(t.box(-11, 44, 11, 150), fill=pole)
    d.polygon(t.pts([(-34, 150), (34, 150), (20, 122), (-20, 122)]),
              fill=_shade(pole, 0.8))
    # housing
    housing = rng.choice([(44, 46, 56), (58, 60, 70), (40, 52, 48)])
    d.rounded_rectangle(t.box(-56, -152, 56, 62), radius=t.w(20), fill=housing)
    lit = rng.randrange(3)
    lamps = [(232, 52, 52), (250, 196, 40), (46, 196, 96)]  # red amber green
    for i, color in enumerate(lamps):
        cy = -104 + i * 70
        # visor hood
        d.arc(t.box(-44, cy - 46, 44, cy + 30), start=180, end=360,
              fill=_shade(housing, 0.75), width=t.w(10))
        shown = color if i == lit else _shade(color, 0.55)
        if i == lit:  # glow ring
            d.ellipse(t.box(-40, cy - 40, 40, cy + 40),
                      outline=_shade(color, 1.25), width=t.w(7))
        d.ellipse(t.box(-32, cy - 32, 32, cy + 32), fill=shown)
        d.ellipse(t.box(-20, cy - 24, -2, cy - 8),
                  fill=_shade(shown, 1.45))  # highlight


def _draw_airplane(t: _Tile) -> None:
    rng, d = t.rng, t.d
    body_c = rng.choice([(245, 248, 252), (255, 244, 230), (232, 244, 255)])
    accent = rng.choice([(220, 60, 60), (50, 120, 220), (40, 170, 140),
                         (240, 140, 40), (150, 80, 200)])
    # tail fin (behind fuselage)
    d.polygon(t.pts([(-128, -18), (-152, -96), (-104, -96), (-78, -26)]),
              fill=accent)
    d.polygon(t.pts([(-140, 22), (-168, 58), (-128, 58), (-104, 28)]),
              fill=_shade(accent, 0.85))  # rear stabiliser
    # fuselage
    d.ellipse(t.box(-150, -44, 158, 44), fill=body_c)
    d.polygon(t.pts([(-142, 10), (128, 10), (146, 20), (128, 30),
                     (-142, 30), (-150, 20)]), fill=accent)  # cheatline
    d.ellipse(t.box(-150, -44, 158, 44), outline=_shade(body_c, 0.8),
              width=t.w(3))
    # cockpit windows
    d.polygon(t.pts([(104, -34), (138, -16), (104, -12)]), fill=(90, 150, 200))
    # passenger windows
    for wx in range(-92, 92, 26):
        d.rounded_rectangle(t.box(wx, -26, wx + 15, -10), radius=t.w(6),
                            fill=(120, 180, 225))
    # main wing
    d.polygon(t.pts([(-6, 26), (44, 26), (2, 104), (-44, 104)]), fill=accent)
    d.polygon(t.pts([(-6, 26), (44, 26), (30, 58), (-22, 58)]),
              fill=_shade(accent, 1.15))
    # engine under wing
    d.rounded_rectangle(t.box(-6, 66, 44, 96), radius=t.w(14),
                        fill=_shade(body_c, 0.88), outline=_shade(body_c, 0.7),
                        width=t.w(3))
    d.ellipse(t.box(30, 70, 46, 92), fill=(70, 76, 90))


def _draw_flower(t: _Tile) -> None:
    rng, d = t.rng, t.d
    petal = rng.choice([(248, 110, 160), (240, 80, 80), (170, 110, 240),
                        (250, 160, 60), (245, 245, 250), (240, 120, 200)])
    center = rng.choice([(250, 200, 50), (240, 160, 40), (150, 95, 50)])
    green = (58, 160, 84)
    # stem (slight curve via segments)
    lean = rng.uniform(-16, 16)
    pts = [(lean * (i / 4) ** 2, 150 - i * 32) for i in range(5)]
    d.line(t.pts(pts), fill=green, width=t.w(13), joint="curve")
    top_x = lean
    # leaves
    for sgn, ly in [(-1, 84), (1, 112)]:
        bx = lean * ((150 - ly) / 128) ** 2
        d.polygon(t.pts([(bx, ly), (bx + sgn * 74, ly - 34),
                         (bx + sgn * 84, ly + 6), (bx + sgn * 30, ly + 22)]),
                  fill=_shade(green, rng.uniform(0.9, 1.1)))
    # petals around centre at (top_x, -52)
    cx, cy = top_x, -54
    n = rng.choice([6, 7, 8])
    for i in range(n):
        a = 2 * math.pi * i / n + rng.uniform(-0.06, 0.06)
        px, py = cx + math.cos(a) * 56, cy + math.sin(a) * 56
        r = rng.uniform(36, 44)
        d.ellipse(t.box(px - r, py - r * 0.82, px + r, py + r * 0.82),
                  fill=_shade(petal, rng.uniform(0.92, 1.06)),
                  outline=_shade(petal, 0.82), width=t.w(3))
    # centre + seeds
    d.ellipse(t.box(cx - 38, cy - 38, cx + 38, cy + 38), fill=center,
              outline=_shade(center, 0.8), width=t.w(3))
    for _ in range(14):
        a, rr = rng.uniform(0, 6.283), rng.uniform(4, 28)
        x, y = cx + math.cos(a) * rr, cy + math.sin(a) * rr
        d.ellipse(t.box(x - 4, y - 4, x + 4, y + 4), fill=_shade(center, 0.72))


_SCENE_KIND = {
    "car": "road",
    "tree": "ground",
    "house": "ground",
    "cat": "ground",
    "dog": "ground",
    "boat": "water",
    "bicycle": "road",
    "traffic_light": "road",
    "airplane": "sky",
    "flower": "ground",
}

_DRAWERS = {
    "car": _draw_car,
    "tree": _draw_tree,
    "house": _draw_house,
    "cat": _draw_cat,
    "dog": _draw_dog,
    "boat": _draw_boat,
    "bicycle": _draw_bicycle,
    "traffic_light": _draw_traffic_light,
    "airplane": _draw_airplane,
    "flower": _draw_flower,
}

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def render_tile(category: str, rng: random.Random | None = None) -> bytes:
    """Render one 240x240 PNG tile showing ``category``."""
    if category not in _DRAWERS:
        raise ValueError(f"unknown category: {category!r}")
    rng = rng or random.Random()
    t = _Tile(rng)
    # Boat/traffic-light sit lower so hull/base meets water/road naturally.
    if category in ("boat", "traffic_light"):
        t.cy -= 26
    _background(t, _SCENE_KIND[category])
    _DRAWERS[category](t)
    img = t.img.resize((TILE_SIZE, TILE_SIZE), Image.LANCZOS)
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def generate_grid(rng: random.Random | None = None) -> dict:
    """Build a 3x3 challenge grid.

    Returns {"target": key, "tiles": [{"category", "png"} x9],
    "answers": sorted indices of tiles showing the target (3 or 4)}.
    Distractor categories never equal the target and repeat at most 3 times.
    """
    rng = rng or random.Random()
    target = rng.choice(CATEGORIES)
    positives = rng.choice((3, 4))

    # Distinct distractors (clearer challenge); 9-positives <= 6 < 9 others.
    others = [c for c in CATEGORIES if c != target]
    rng.shuffle(others)
    distractors = others[: 9 - positives]

    categories = [target] * positives + distractors
    rng.shuffle(categories)
    tiles = [{"category": c, "png": render_tile(c, rng)} for c in categories]
    answers = sorted(i for i, c in enumerate(categories) if c == target)
    return {"target": target, "tiles": tiles, "answers": answers}
