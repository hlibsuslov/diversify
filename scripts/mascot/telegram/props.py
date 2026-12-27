"""The things the mascot has on its stickers: soft vinyl shapes with the light of the character, drawn once and then only moved.

A shape is drawn on a square from -1 to 1, y down. `Thing` says which one, where and how large; places and sizes are parts of the still's side.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache

import numpy as np
from PIL import Image, ImageDraw
from rig import SIDE, UNIT, blur, over, sample

FINE, SHARP = 256, 4
LIGHT = np.array([-0.45, -0.62, 0.64])
RED, GREEN, BLUE = ((0.97, 0.27, 0.33), (0.60, 0.05, 0.16)), ((0.33, 0.83, 0.47), (0.04, 0.42, 0.24)), ((0.36, 0.66, 1.0), (0.08, 0.25, 0.66))
GOLD, WHITE, INK = ((1.0, 0.83, 0.42), (0.78, 0.47, 0.12)), ((1.0, 1.0, 1.0), (0.70, 0.77, 0.90)), ((0.17, 0.23, 0.28), (0.02, 0.05, 0.08))
PINK, VIOLET, WATER = ((1.0, 0.53, 0.68), (0.75, 0.18, 0.40)), ((0.70, 0.56, 1.0), (0.32, 0.18, 0.72)), ((0.62, 0.90, 1.0), (0.12, 0.50, 0.90))
GREY = ((0.90, 0.93, 0.98), (0.52, 0.60, 0.74))

Colour = tuple[tuple[float, float, float], tuple[float, float, float]]


@dataclass(frozen=True)
class Thing:
    shape: str
    x: float
    y: float
    size: float
    turn: float = 0.0
    wide: float = 1.0  # squeezed to its middle line: a leaf of paper that turns
    upto: float = 1.0  # a line that is being drawn: how much of it is there


class Pen:
    """Draws one layer of a shape."""

    def __init__(self) -> None:
        self.side = FINE * SHARP
        self.img = Image.new("L", (self.side, self.side))
        self.draw = ImageDraw.Draw(self.img)

    def at(self, points: list[tuple[float, float]]) -> list[tuple[float, float]]:
        return [((x + 1) * self.side / 2, (y + 1) * self.side / 2) for x, y in points]

    def area(self, *points: tuple[float, float], on: bool = True) -> None:
        self.draw.polygon(self.at(list(points)), fill=255 * on)

    def ball(self, x: float, y: float, r: float, ry: float | None = None, on: bool = True) -> None:
        (a, b), (c, d) = self.at([(x - r, y - (ry or r)), (x + r, y + (ry or r))])
        self.draw.ellipse((a, b, c, d), fill=255 * on)

    def box(self, x0: float, y0: float, x1: float, y1: float, r: float) -> None:
        (a, b), (c, d) = self.at([(x0, y0), (x1, y1)])
        self.draw.rounded_rectangle((a, b, c, d), r * self.side / 2, fill=255)

    def line(self, *points: tuple[float, float], w: float, on: bool = True) -> None:
        self.draw.line(self.at(list(points)), fill=255 * on, width=round(w * self.side / 2), joint="curve")
        for x, y in points:
            self.ball(x, y, w / 2, on=on)


def ring(n: int, r: float, start: float = -90.0, inner: float | None = None) -> list[tuple[float, float]]:
    """Corners round the middle; with `inner` every other one is nearer to it."""
    many = n * (2 if inner else 1)
    out = []
    for i in range(many):
        a, far = math.radians(start + 360 * i / many), inner if inner and i % 2 else r
        out.append((far * math.cos(a), far * math.sin(a)))
    return out


def curve(f: Callable[[float], tuple[float, float]], a: float = 0.0, b: float = 1.0, n: int = 60) -> list[tuple[float, float]]:
    return [f(a + (b - a) * i / n) for i in range(n + 1)]


def _heart(p: Pen, size: float = 1.0, x: float = 0.0, y: float = 0.0) -> None:
    line = curve(lambda k: (16 * math.sin(2 * math.pi * k) ** 3, -13 * math.cos(2 * math.pi * k) + 5 * math.cos(4 * math.pi * k) + 2 * math.cos(6 * math.pi * k) + math.cos(8 * math.pi * k)))
    p.area(*[(x + 0.058 * size * a, y + 0.058 * size * b) for a, b in line])


def _drop(p: Pen) -> None:
    p.ball(0, 0.3, 0.55)
    p.area(*curve(lambda k: (-0.55 * math.cos(math.pi * k) * abs(math.cos(math.pi * k)) ** 0.35, 0.3 - 1.2 * math.sin(math.pi * k) ** 1.6)))


def _question(p: Pen) -> None:
    arc = curve(lambda k: (0.42 * math.cos(math.radians(-170 + 235 * k)), -0.4 + 0.4 * math.sin(math.radians(-170 + 235 * k))))
    p.line(*arc, (0.0, 0.18), (0.0, 0.32), w=0.29)
    p.ball(0, 0.75, 0.18)


def part(points: list[tuple[float, float]], k: float) -> list[tuple[float, float]]:
    """The first part of a line."""
    left = k * sum(math.dist(a, b) for a, b in zip(points, points[1:], strict=False))
    out = [points[0]]
    for a, b in zip(points, points[1:], strict=False):
        long = math.dist(a, b)
        if left <= long:
            return [*out, (a[0] + (b[0] - a[0]) * left / long, a[1] + (b[1] - a[1]) * left / long)]
        out.append(b)
        left -= long
    return out


def _arrow(p: Pen, up: int, k: float) -> None:
    """The head goes along with the end and points where the line goes."""
    line = part([(-0.86, 0.5 * up), (-0.36, 0.06 * up), (-0.02, 0.36 * up), (0.60, -0.40 * up)], max(k, 0.02))
    p.line(*line, w=0.22)
    (ax, ay), (x, y) = line[-2:]
    a, big = math.atan2(y - ay, x - ax), 0.3 + 0.7 * min(k * 2, 1)
    corners = [(x + far * math.cos(a) - side * math.sin(a), y + far * math.sin(a) + side * math.cos(a)) for far, side in ((0.42 * big, 0.0), (-0.08 * big, 0.38 * big), (-0.08 * big, -0.38 * big))]
    p.area(*corners)
    p.line(*corners, corners[0], w=0.08)


def _cloud(p: Pen) -> None:
    for x, y, r in ((-0.52, 0.12, 0.34), (-0.12, -0.16, 0.46), (0.40, -0.02, 0.38), (0.66, 0.20, 0.26), (0.05, 0.18, 0.32)):
        p.ball(x, y, r)
    p.box(-0.8, 0.1, 0.86, 0.46, 0.18)


def _petals(p: Pen) -> None:
    for x, y in ring(6, 0.38):
        p.ball(x, y - 0.33, 0.25)


def _glasses(p: Pen) -> None:
    for side in (-1, 1):
        p.area(*[(side * x, y) for x, y in ((0.10, -0.26), (0.98, -0.26), (0.90, 0.16), (0.70, 0.34), (0.36, 0.34), (0.17, 0.16))])
    p.line((-0.94, -0.23), (0.94, -0.23), w=0.13)


def _glint(p: Pen) -> None:
    for x in (-0.62, 0.30):
        p.area((x, -0.12), (x + 0.16, -0.12), (x + 0.04, 0.18), (x - 0.06, 0.12))


def _gem(p: Pen) -> None:
    p.area((-0.55, -0.62), (0.55, -0.62), (0.95, -0.12), (0, 0.86), (-0.95, -0.12))


def _facets(p: Pen) -> None:
    for a, b in (((-0.95, -0.12), (0.95, -0.12)), ((-0.36, -0.12), (0, 0.84)), ((0.36, -0.12), (0, 0.84)), ((-0.55, -0.62), (-0.36, -0.12)), ((0.55, -0.62), (0.36, -0.12)), ((0, -0.62), (-0.36, -0.12)), ((0, -0.62), (0.36, -0.12))):
        p.line(a, b, w=0.045)


def _hull(p: Pen) -> None:
    p.area(*curve(lambda k: (0.36 * math.sin(math.pi * k) ** 0.75, -1.0 + 1.55 * k)), *curve(lambda k: (-0.36 * math.sin(math.pi * k) ** 0.75, -1.0 + 1.55 * k), 1.0, 0.0))
    p.box(-0.2, 0.3, 0.2, 0.55, 0.06)


def _fins(p: Pen) -> None:
    for side in (-1, 1):
        p.area(*[(side * x, y) for x, y in ((0.24, 0.02), (0.62, 0.42), (0.60, 0.72), (0.22, 0.48))])
    p.area((-0.17, -0.72), (0, -1.0), (0.17, -0.72))


def _glass(p: Pen) -> None:
    half = [(-0.50, -0.78), (0.50, -0.78), (0.46, -0.42), (0.10, 0.0), (0.46, 0.42), (0.50, 0.78), (-0.50, 0.78), (-0.46, 0.42), (-0.10, 0.0), (-0.46, -0.42)]
    p.area(*half)


def _sand(p: Pen) -> None:
    for up in (-1, 1):
        p.area((-0.34, 0.66 * up), (0.34, 0.66 * up), (0.31, 0.44 * up), (0.0, 0.10 * up), (-0.31, 0.44 * up))


def _caps(p: Pen) -> None:
    for y in (-0.86, 0.86):
        p.line((-0.55, y), (0.55, y), w=0.22)


def _bulb(p: Pen) -> None:
    p.ball(0, -0.25, 0.62)
    p.area((-0.44, 0.12), (0.44, 0.12), (0.27, 0.48), (-0.27, 0.48))


def _rays(p: Pen) -> None:
    for a in (-160, -125, -90, -55, -20):
        c, s = math.cos(math.radians(a)), math.sin(math.radians(a))
        p.line((0.66 * c, 0.3 + 0.66 * s), (0.94 * c, 0.3 + 0.94 * s), w=0.12)


def _mug(p: Pen) -> None:
    p.line(*curve(lambda k: (0.42 + 0.36 * math.sin(math.pi * k), -0.28 + 0.66 * k)), w=0.16)
    p.box(-0.72, -0.52, 0.5, 0.72, 0.2)


def _steam(p: Pen) -> None:
    for x in (-0.4, 0.2):
        p.line(*curve(lambda k, x=x: (x + 0.13 * math.sin(2 * math.pi * k), -0.8 + 1.6 * k)), w=0.17)


def _shackle(p: Pen, k: float) -> None:
    y = -0.16 - 0.24 * (1 - k)
    p.line((-0.36, y + 0.24), *curve(lambda k: (-0.36 * math.cos(math.pi * k), y - 0.40 * math.sin(math.pi * k))), (0.36, y + 0.24 * k), w=0.19)


def _keyhole(p: Pen, _: float) -> None:
    p.ball(0, 0.32, 0.13)
    p.line((0, 0.36), (0, 0.58), w=0.12)


def _tick(p: Pen) -> None:
    p.line((-0.38, 0.02), (-0.10, 0.31), (0.40, -0.30), w=0.24)


def _cross(p: Pen) -> None:
    p.line((-0.32, -0.32), (0.32, 0.32), w=0.24)
    p.line((-0.32, 0.32), (0.32, -0.32), w=0.24)


def _note(p: Pen) -> None:
    p.line((-0.34, 0.55), (-0.34, -0.62), (0.52, -0.80), (0.52, 0.36), w=0.17)
    p.line((-0.34, -0.50), (0.52, -0.68), w=0.26)
    p.ball(-0.53, 0.58, 0.28, 0.23)
    p.ball(0.33, 0.39, 0.28, 0.23)


def _bands(p: Pen) -> None:
    for y in (-0.28, 0.18, 0.62):
        half = (y + 0.9) * 0.38
        p.line((-half, y + 0.08), (half, y - 0.08), w=0.15)


#: Each shape's layers, from the back to the front: how it is drawn, its colour, how round it looks and how much it shines.
SHAPES: dict[str, list[tuple[Callable[..., None], Colour, float, float]]] = {
    "heart": [(_heart, RED, 1.0, 0.5)],
    "drop": [(_drop, WATER, 1.0, 0.6)],
    "star": [(lambda p: (p.area(*ring(5, 0.86, inner=0.44)), p.line(*ring(5, 0.80, inner=0.42), ring(5, 0.80)[0], w=0.16)), GOLD, 0.8, 0.35)],
    "spark": [(lambda p: p.area(*curve(lambda k: (abs(math.cos(2 * math.pi * k)) ** 4.2 * math.copysign(0.95, math.cos(2 * math.pi * k)), abs(math.sin(2 * math.pi * k)) ** 4.2 * math.copysign(0.95, math.sin(2 * math.pi * k))))), ((1.0, 0.88, 0.42), (0.96, 0.62, 0.12)), 0.6, 0.2)],
    "question": [(_question, VIOLET, 0.9, 0.35)],
    "bang": [(lambda p: (p.line((0, -0.72), (0, 0.2), w=0.36), p.ball(0, 0.72, 0.22)), RED, 0.9, 0.35)],
    "zed": [(lambda p: p.line((-0.48, -0.58), (0.48, -0.58), (-0.48, 0.58), (0.48, 0.58), w=0.28), BLUE, 0.9, 0.35)],
    "yes": [(lambda p: p.ball(0, 0, 0.92), GREEN, 0.7, 0.35), (_tick, WHITE, 0.6, 0.0)],
    "no": [(lambda p: p.ball(0, 0, 0.92), RED, 0.7, 0.35), (_cross, WHITE, 0.6, 0.0)],
    "up": [(lambda p, k: _arrow(p, 1, k), GREEN, 0.8, 0.35)],
    "down": [(lambda p, k: _arrow(p, -1, k), RED, 0.8, 0.35)],
    "cloud": [(_cloud, GREY, 1.0, 0.1)],
    "puff": [(_cloud, WHITE, 1.0, 0.0)],
    "flower": [
        (lambda p: (p.line((0, 0.0), (0.03, 0.5), (0, 0.96), w=0.12), p.ball(0.24, 0.55, 0.22, 0.12)), GREEN, 0.7, 0.1),
        (_petals, PINK, 0.9, 0.2),
        (lambda p: p.ball(0, -0.33, 0.22), GOLD, 0.9, 0.3),
    ],
    "glasses": [(_glasses, INK, 0.5, 0.25), (_glint, ((0.62, 0.78, 0.92), (0.45, 0.62, 0.80)), 0.0, 0.0)],
    "gem": [(_gem, ((0.62, 0.95, 1.0), (0.10, 0.52, 0.90)), 0.7, 0.6), (_facets, ((0.93, 1.0, 1.0), (0.80, 0.96, 1.0)), 0.0, 0.0)],
    "rocket": [(_fins, RED, 0.8, 0.3), (_hull, WHITE, 1.0, 0.3), (lambda p: p.ball(0, -0.28, 0.19), GOLD, 0.6, 0.2), (lambda p: p.ball(0, -0.28, 0.13), BLUE, 0.6, 0.6)],
    "flame": [(lambda p: p.area(*curve(lambda k: (0.42 * math.sin(math.pi * k) ** 1.2 * (1 - 0.4 * k), -0.8 + 1.6 * k)), *curve(lambda k: (-0.42 * math.sin(math.pi * k) ** 1.2 * (1 - 0.4 * k), -0.8 + 1.6 * k), 1, 0)), ((1.0, 0.75, 0.25), (0.98, 0.35, 0.10)), 0.8, 0.0)],
    "hourglass": [(_glass, ((0.88, 0.96, 1.0), (0.55, 0.74, 0.92)), 0.7, 0.4), (_sand, GOLD, 0.6, 0.0), (_caps, VIOLET, 0.9, 0.3)],
    "bulb": [(lambda p: p.box(-0.27, 0.4, 0.27, 0.92, 0.14), GREY, 0.8, 0.2), (_bulb, ((1.0, 0.92, 0.45), (0.96, 0.62, 0.10)), 0.9, 0.5)],
    "lock": [(_shackle, GREY, 0.9, 0.4), (lambda p, _: p.box(-0.62, -0.06, 0.62, 0.88, 0.2), GOLD, 0.8, 0.4), (_keyhole, ((0.45, 0.27, 0.10), (0.30, 0.16, 0.05)), 0.2, 0.0)],
    "rays": [(_rays, GOLD, 0.6, 0.0)],
    "mug": [(_mug, WHITE, 0.9, 0.25), (lambda p: _heart(p, 0.36, -0.11, 0.1), RED, 0.8, 0.2)],
    "steam": [(_steam, ((1.0, 1.0, 1.0), (0.80, 0.87, 0.96)), 0.6, 0.0)],
    "brow": [(lambda p: p.line((-0.72, 0), (0.72, 0), w=0.42), INK, 0.6, 0.2)],
    "wail": [(lambda p: p.area(*curve(lambda k: (-0.8 * math.cos(math.pi * k), 0.45 - 1.0 * math.sin(math.pi * k) ** 0.8)), *curve(lambda k: (0.8 * math.cos(math.pi * k), 0.45 + 0.16 * math.sin(math.pi * k)))), INK, 0.0, 0.0), (lambda p: p.ball(0, 0.36, 0.40, 0.18), RED, 0.3, 0.0)],
    "frown": [(lambda p: p.line(*curve(lambda k: (-0.7 + 1.4 * k, 0.3 - 0.5 * math.sin(math.pi * k))), w=0.3), INK, 0.4, 0.0)],
    "smirk": [(lambda p: p.line(*curve(lambda k: (-0.8 + 1.6 * k, 0.3 * math.sin(math.pi * k) * (1.5 - k) - 0.3 * k)), w=0.3), INK, 0.4, 0.0)],
    "line": [(lambda p, k: p.line(*part(curve(lambda k: (-0.9 + 1.8 * k, 0.24 * math.sin(20 * k) * (1 - 0.7 * k)), n=90), max(k, 0.02)), w=0.11), BLUE, 0.6, 0.1)],
    "coin": [(lambda p: p.ball(0, 0, 0.95), GOLD, 0.6, 0.4), (lambda p: (p.ball(0, 0, 0.68), p.ball(0, 0, 0.58, on=False)), ((1.0, 0.92, 0.62), (0.80, 0.50, 0.12)), 0.5, 0.0)],
    "note": [(_note, VIOLET, 0.8, 0.35)],
    "hat": [(lambda p: p.area((0, -0.95), (0.74, 0.86), *curve(lambda k: (0.74 - 1.48 * k, 0.86 + 0.12 * math.sin(math.pi * k)))), VIOLET, 0.9, 0.3), (_bands, GOLD, 0.6, 0.1), (lambda p: p.ball(0, -0.78, 0.2), WHITE, 1.0, 0.0)],
    **{f"paper{i}": [(lambda p: p.box(-0.8, -0.5, 0.8, 0.5, 0.12), colour, 0.2, 0.0)] for i, colour in enumerate((GOLD, PINK, GREEN, VIOLET))},
}


def lit(nx: np.ndarray, ny: np.ndarray, colour: Colour, shine: float) -> np.ndarray:
    nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
    light = LIGHT / np.linalg.norm(LIGHT)
    k = ((np.clip(nx * light[0] + ny * light[1] + nz * light[2], -1, 1) * 0.5 + 0.5) ** 1.3)[..., None]
    half = light + [0, 0, 1]
    half /= np.linalg.norm(half)
    gloss = np.clip(nx * half[0] + ny * half[1] + nz * half[2], 0, 1) ** 30
    return np.clip(np.array(colour[1]) * (1 - k) + np.array(colour[0]) * k + gloss[..., None] * shine, 0, 1)


GROWS = ("up", "down", "line", "lock")
STEPS = 30  # A line that is being drawn has this many lengths.


@cache
def drawn(shape: str, step: int = STEPS) -> tuple[np.ndarray, ...]:
    """The shape at full size and at halves of it, alpha multiplied in."""
    out = np.zeros((FINE, FINE, 4), np.float32)
    for draw, colour, round_, shine in SHAPES[shape]:
        pen = Pen()
        draw(pen, step / STEPS) if shape in GROWS else draw(pen)
        mask = np.asarray(pen.img.resize((FINE, FINE), Image.BOX), np.float32)[..., None] / 255
        # Blown up like a balloon: how high it is follows from how far its edge is.
        high = sum(blur(mask, s) * mask * s for s in (3.0, 7.0, 14.0, 24.0))[..., 0]
        ny, nx = np.gradient(blur(high[..., None], 1.5)[..., 0])
        nx, ny = -nx * 1.1 * round_, -ny * 1.1 * round_
        long = np.maximum(np.hypot(nx, ny), 1e-6)
        nx, ny = nx / long * np.tanh(long), ny / long * np.tanh(long)
        out = over(np.concatenate([lit(nx, ny, colour, shine) * mask, mask], 2).astype(np.float32), out)
    sizes = [out]
    while sizes[-1].shape[0] > 16:
        n = sizes[-1].shape[0] // 2
        sizes.append(sizes[-1].reshape(n, 2, n, 2, 4).mean((1, 3)))
    return tuple(sizes)


def put(page: np.ndarray, gx: np.ndarray, gy: np.ndarray, thing: Thing) -> None:
    """On to the page, whose places are `gx`, `gy` in the units of the still."""
    half = thing.size * SIDE
    if half < 2:
        return
    x, y = thing.x * SIDE, thing.y * SIDE
    far = half * 1.45
    rows, cols = np.nonzero(np.abs(gy[:, 0] - y) < far)[0], np.nonzero(np.abs(gx[0] - x) < far)[0]
    if not len(rows) or not len(cols):
        return
    box = (slice(rows[0], rows[-1] + 1), slice(cols[0], cols[-1] + 1))
    # The size of the drawing that is next above the one on the page.
    levels = drawn(thing.shape, round(thing.upto * STEPS))
    px = levels[min(max(int(math.log2(max(FINE * UNIT / (2 * half), 1))), 0), len(levels) - 1)]
    n = px.shape[0]
    a = math.radians(thing.turn)
    total = 0
    for sx in (-0.25, 0.25):
        for sy in (-0.25, 0.25):
            dx, dy = gx[box] + sx * UNIT - x, gy[box] + sy * UNIT - y
            u, v = (dx * math.cos(a) + dy * math.sin(a)) / half / max(abs(thing.wide), 0.18), (-dx * math.sin(a) + dy * math.cos(a)) / half
            total = total + sample(px, (u + 1) * n / 2 - 0.5, (v + 1) * n / 2 - 0.5)
    page[box] = over((total / 4).astype(np.float32), page[box])
