"""The mascot's puppet: the 3D form taken apart into pieces that move, all of them from the approved stills.

MANUAL FOR ANIMATORS
====================
One file per mood, `films/<mood>.py`; it is found by its name. Never edit this file or another mood's for a film. See yours with

    py -3 scripts/mascot/preview.py <mood> --out <folder> [--slow]

A film is a function from the time to a `Pose`; `Pose()` is the mascot at rest. It has no state, so the same `t` always gives the same picture.

    from rig import *

    SECONDS = 4.0      # up to about 5
    LOOP = True        # goes round: pose(0) == pose(SECONDS). False: plays once and stays as it ended
    STILL_AT = 0.0     # the moment that is the mood's picture where nothing may move

    def pose(t):
        return Pose(rise=0.02 * bump(t, 0, 3.8), **eyes(t, (0, "open"), blinks=(2.3,)))

There is one body for all moods. Going from one still to another is a change of numbers, so nothing is ever cross-faded: an arm that goes up
really swings up. `STILLS[mood]` holds the pose that repeats each approved still: start or end there with `STILLS["glad"]`, change a part with
`replace(STILLS["glad"], rise=0.01)`, go from one to another with `mix(a, b, k)`.

Coordinates. x to the right, y DOWN, lengths in parts of the picture's side (0.01 is 10 of 1024). Angles in degrees, + is clockwise.
Left and right are the viewer's. The ground is at y = 0.865, the base of the head at 0.71, its peak at 0.16, the eyes at (0.34 | 0.64, 0.51).

The body                                                                      still looks right
  rise     head taller (+) or squashed (-) from its base, keeping its volume   -0.14 .. 0.10 (a breath 0.02)
  drop     base of the head lower: a crouch, the standing tentacles give way   -0.03 .. 0.07
  hop      off the ground, everything                                          0 .. 0.11
  x        aside, everything, the feet too: `reach=(-x, 0)` on each keeps it on its place   -0.03 .. 0.03
  lean     to the right, degrees: the base turns by half, the rest bends       -8 .. 8
  tip      the soft peak alone, further to the right. Follows a lean late      -0.035 .. 0.035
  low      0..1 the lying head of `sleep`                                      0 .. 1
  sunk     0..1 the sunken head of `sad`, its peak hanging to the right        0 .. 1 (low + sunk <= 1)
  pale, night   0..1 the tones                                                 0 .. 1 (one of them at a time)

The four tentacles: `left`, `inner_left`, `inner_right`, `right`, each a `Limb(pose, to, k, ...)`: from `pose` to `to` by k (-0.1 .. 1.1).
  any        "down" "flat" "tuck" "trail" (hangs while swimming or in the air)
  outer only "half" "up" "out" "over" (over the eye) "pen" "glass" (curled round what they hold)
  lift     the whole tentacle turns from its root, degrees                     down -20 .. 40, up -20 .. 20
  bend     bends along its length                                              -30 .. 40
  curl     the outer half alone. For a follow-through give it `bend` 0.1 s late  -45 .. 45
           For all three + is UP AND OUT for a standing one, and on the same way, towards the head, for a raised one.
  stretch  longer (+) and thinner                                              -0.25 .. 0.25
  reach    (x, y): the end goes there, the root stays; x to the right on BOTH sides                          0.05; pen up or right 0.03
  The tip of a standing tentacle stays on its place on the ground whatever the head does. `reach=(0, -0.03)` lifts it: a tap.
  Outwards a raised one meets the picture's edge: keep lift + bend + curl / 2 above -26. A long pull with `stretch` is cut there too.

The face
  eyes     "open" "happy" "asleep" "bar" "half" "wide" "sad" "none", or a pair (left, right)
  lids     0..1, or a pair. At 1 all sets look the same, so THAT is the moment to change `eyes`. `eyes(...)` below does it for you.
  gaze     (x, y) both eyes                                                    0.04 aside, -0.045 up, 0.03 down
  pupil    (x, y) the pupils of "wide" in their whites                         0.012, 0.025
  face     (x, y) eyes, mouth and cheeks together: turns the head a little     0.025
  mouth    "small" | "open"; `smile` 0..1 is how much of it is there; `cheeks` 0..1

Things it holds: `glass`, `pen`, `coin`, each a `Prop` or None
  hold     1: goes with the right tentacle's end ("glass", "pen", "up"). 0: flies at (x, y). Between: on the way
  x, y     where it is when hold = 0, or how far from the hand when hold = 1
  turn     degrees; size 0..1 (grow it from 0.01, never fade); flip: the coin's spin, degrees (0 flat to us, 90 on its edge)
           The coin stays inside the picture up to x 0.93 and down to y 0.07; loose and under size 0.5 the preview calls it a speck
  `coins`  a tuple of more coins, each a `Prop`, the last one in front; hold = 1 is the right tentacle's end for them, too
  `hand(pose)` gives the place of the right end, `hand(pose, "left")` of another, for the moment of the throw. The glass really magnifies what is under it.

Time: `ease(t, a, b)` 0 to 1; `bump(t, a, b)` up and back; `swing(t, a, b, times)`; `settle(t, at, ...)` a spring that dies out;
`track(t, (0, 0.0), (0.4, 1.0), ...)` smooth from key to key, numbers or tuples; `limb(t, (0, "down"), (0.5, "up"), ...)` starts each change at its
time (keys at least 1.5 x `takes` apart, 0.53 s, or it jumps); `eyes(t, (0, "open"), (1.2, "happy"), blinks=(2.3,))` changes behind a blink whose middle is at that time; `jump(t, at, height)` gives rise,
drop, hop and the crouch before and after; `total(jump(...), jump(...), {"rise": 0.01})` adds them up.

Two examples
  # A wave, the end 0.1 s after the root, the head against it, the peak later still
  w = lambda t: swing(t, 0.8, 2.6, 3)
  Pose(right=limb(t, (0.3, "up"), (2.8, "down"), first="down", bend=14 * w(t), curl=22 * w(t - 0.1)), lean=-2 * w(t), tip=-0.006 * w(t - 0.12))

  # Drops to a crouch, hops, lands, glad from the top of the hop on
  Pose(**jump(t, 0.4, 0.07), **eyes(t, (0, "open"), (0.6, "happy")), mouth="small", smile=ease(t, 0.6, 0.8), cheeks=ease(t, 0.7, 1.0))

House rules (docs/design/mascot.md): a crouch before a hop and one after it, peak and ends late, a gesture held for 0.5 s or longer, blinks at uneven
times, never a spin, a zoom or a trail; it doesn't dance at a failure.
"""

from __future__ import annotations

import importlib
import math
from collections.abc import Callable
from dataclasses import dataclass, field, fields, is_dataclass, replace
from functools import cache
from pathlib import Path
from types import ModuleType

import numpy as np
from PIL import Image, ImageFilter

__all__ = ["Limb", "Pose", "Prop", "STILLS", "bump", "ease", "eyes", "hand", "jump", "limb", "math", "mix", "replace", "settle", "swing", "total", "track"]

HERE = Path(__file__).resolve().parent
FPS = 15
WORK = 512  # A film is drawn at this side, then made smaller.
SIDE = 1024  # Everything inside is measured on the original picture.
UNIT = SIDE / WORK
MID, BASE, TALL = 497.5, 725.0, 560.0
NECK, TOP = 712.0, 165.0

# ---- what an animator writes ----


@dataclass(frozen=True)
class Limb:
    pose: str = "down"
    to: str | None = None
    k: float = 1.0
    lift: float = 0.0
    bend: float = 0.0
    curl: float = 0.0
    stretch: float = 0.0
    reach: tuple[float, float] = (0.0, 0.0)


@dataclass(frozen=True)
class Prop:
    hold: float = 1.0
    x: float = 0.0
    y: float = 0.0
    turn: float = 0.0
    size: float = 1.0
    flip: float = 0.0


@dataclass(frozen=True)
class Pose:
    rise: float = 0.0
    drop: float = 0.0
    hop: float = 0.0
    x: float = 0.0
    lean: float = 0.0
    tip: float = 0.0
    low: float = 0.0
    sunk: float = 0.0
    pale: float = 0.0
    night: float = 0.0
    left: Limb = field(default_factory=Limb)
    inner_left: Limb = field(default_factory=Limb)
    inner_right: Limb = field(default_factory=Limb)
    right: Limb = field(default_factory=Limb)
    eyes: str | tuple[str, str] = "open"
    lids: float | tuple[float, float] = 0.0
    gaze: tuple[float, float] = (0.0, 0.0)
    pupil: tuple[float, float] = (0.0, 0.0)
    face: tuple[float, float] = (0.0, 0.0)
    mouth: str = "small"
    smile: float = 0.0
    cheeks: float = 0.0
    glass: Prop | None = None
    pen: Prop | None = None
    coin: Prop | None = None
    coins: tuple[Prop, ...] = ()


def ease(t: float, start: float, end: float) -> float:
    """0 before, 1 after, smooth between."""
    x = min(max((t - start) / (end - start), 0.0), 1.0)
    return x * x * (3 - 2 * x)


def bump(t: float, start: float, end: float) -> float:
    """Up and back down."""
    return math.sin(math.pi * min(max((t - start) / (end - start), 0.0), 1.0)) ** 2


def swing(t: float, start: float, end: float, times: float) -> float:
    """There and back `times` times, out of rest and into it."""
    x = min(max((t - start) / (end - start), 0.0), 1.0)
    return math.sin(2 * math.pi * times * x) * math.sin(math.pi * x) ** 0.5


def settle(t: float, at: float, times: float = 2.5, dies: float = 5.0) -> float:
    """A push at `at` that dies out: `times` swings a second, `dies` how fast. Nothing is left of it after about 5 / dies seconds."""
    past = t - at
    return math.sin(2 * math.pi * times * past) * math.exp(-dies * past) if past > 0 else 0.0


def track(t: float, *keys: tuple[float, float | tuple[float, ...]]) -> float | tuple[float, ...]:
    """Smooth from key to key; it rests in each."""
    if t <= keys[0][0]:
        return keys[0][1]
    for (a, before), (b, after) in zip(keys, keys[1:], strict=False):
        if t < b:
            return _between(before, after, ease(t, a, b))
    return keys[-1][1]


def _between(a: object, b: object, k: float) -> object:
    if isinstance(a, tuple) and isinstance(b, tuple) and not isinstance(a[0], str):
        return tuple(_between(p, q, k) for p, q in zip(a, b, strict=True))
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        return a + (b - a) * k
    return a if k < 0.5 else b


def limb(t: float, *keys: tuple[float, str], first: str = "down", takes: float = 0.35, over: float = 0.06, **more: object) -> Limb:
    """From `first`, at each key's time, to that key's pose in `takes` seconds, a little too far (`over`) and back."""
    now, then, k = first, None, 1.0
    for at, name in keys:
        if t < at:
            break
        now, then = (then or now), name
        k = ease(t, at, at + takes) + over * bump(t, at + 0.6 * takes, at + 1.5 * takes)
    return Limb(now, then, k, **more)


def eyes(t: float, *keys: tuple[float, str | tuple[str, str]], blinks: tuple[float, ...] = (), half: float = 0.14) -> dict[str, object]:
    """For `Pose(**eyes(...))`. Each change after the first hides behind a blink, `half` seconds down and as much up."""
    now = keys[0][1]
    for at, name in keys[1:]:
        now = name if t >= at else now
    shut = max((1 - ease(abs(t - at), 0.02, half + 0.02) for at in (*(k[0] for k in keys[1:]), *blinks)), default=0.0)
    return {"eyes": now, "lids": shut}


def jump(t: float, at: float, height: float = 0.07, crouch: float = 0.04, takes: float = 0.5) -> dict[str, float]:
    """Leaves the ground at `at` for `takes` seconds; the crouch begins 0.28 s before, the last of the landing is over 0.55 s after."""
    land = at + takes
    x = min(max((t - at) / takes, 0.0), 1.0)
    down = track(t, (at - 0.28, 0.0), (at - 0.08, 1.0), (at + 0.04, 0.0)) if t < at + 0.1 else track(t, (land - 0.04, 0.0), (land + 0.1, 0.9), (land + 0.32, -0.18), (land + 0.55, 0.0))
    fast = abs(math.cos(math.pi * x)) if 0 < x < 1 else 0.0
    return {"hop": height * 4 * x * (1 - x), "drop": crouch * max(down, -0.5), "rise": -0.09 * down + 0.05 * fast * min(4 * x, 4 * (1 - x), 1)}


def total(*moves: dict[str, float]) -> dict[str, float]:
    """Several `jump`s, or a jump and more of the same (`{"rise": 0.01}`), added up."""
    return {key: sum(m.get(key, 0.0) for m in moves) for key in {k for m in moves for k in m}}


def mix(a: Pose, b: Pose, k: float) -> Pose:
    """From one pose to another. Names (eyes, mouth) change in the middle, so shut the lids there; a limb goes the straight way."""

    def limbs(p: Limb, q: Limb) -> Limb:
        start = p.pose if p.to is None or p.k < 0.5 else p.to
        end = q.pose if q.to is None or q.k < 0.5 else q.to
        rest = {f.name: _between(getattr(p, f.name), getattr(q, f.name), k) for f in fields(Limb) if f.name not in ("pose", "to", "k")}
        return Limb(start, end, k, **rest)

    out: dict[str, object] = {}
    for f in fields(Pose):
        p, q = getattr(a, f.name), getattr(b, f.name)
        if isinstance(p, Limb):
            out[f.name] = limbs(p, q)
        elif is_dataclass(p) and is_dataclass(q):
            out[f.name] = Prop(*(_between(getattr(p, g.name), getattr(q, g.name), k) for g in fields(Prop)))
        elif f.name == "coins":
            out[f.name] = p if k < 0.5 else q
        elif f.name in ("glass", "pen", "coin") and (p or q):
            out[f.name] = replace(p or q, size=(p or q).size * max((1 - k) if p else k, 0.01))
        else:
            out[f.name] = _between(p, q, k)
    return Pose(**out)


_HAPPY = {"eyes": "happy", "smile": 1.0, "cheeks": 1.0}


def _all(name: str) -> dict[str, Limb]:
    return {side: Limb(name) for side in ("left", "inner_left", "inner_right", "right")}


#: Each approved still as a pose of the puppet.
STILLS: dict[str, Pose] = {
    "rest": Pose(),
    "hello": Pose(lean=-4, right=Limb("up"), **_HAPPY),
    "glad": Pose(**_HAPPY),
    "happy": Pose(left=Limb("up"), right=Limb("up"), mouth="open", **_HAPPY),
    "sleep": Pose(low=1, night=1, eyes="asleep", **_all("flat")),
    "sad": Pose(sunk=1, pale=1, eyes="sad", **_all("flat")),
    "alarm": Pose(pale=1, eyes="wide", left=Limb("half"), right=Limb("half")),
    "away": Pose(pale=1, lean=5, eyes=("bar", "open")),
    "wait": Pose(drop=0.082, rise=0.05, gaze=(0, -0.04), **_all("tuck")),
    "look": Pose(lean=5, gaze=(0.038, 0), left=Limb("out")),
    "check": Pose(eyes=("bar", "open"), right=Limb("glass"), glass=Prop()),
    "sign": Pose(eyes="half", right=Limb("pen"), pen=Prop()),
    "send": Pose(lean=-4, gaze=(0, -0.045), right=Limb("up"), coin=Prop(hold=0, x=0.855, y=0.238)),
    "shy": Pose(left=Limb("over"), right=Limb("over"), eyes="bar"),
}

# ---- the tentacles: tubes along a line, measured on the stills ----

STEPS = 26


@dataclass(frozen=True)
class Shape:
    """A tentacle's line on the right side: its root in the resting head, its root on the still, how it runs and how thick it is."""

    root: np.ndarray
    seen: np.ndarray
    turns: np.ndarray
    length: float
    thick: np.ndarray
    planted: float
    front: float  # From which part of its length on it is before the head.


def _shape(root: tuple[float, float], points: list[tuple[float, float]], thick: list[float], planted: float, front: float = 1.3) -> Shape:
    p = np.array(points, float)
    q = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    u = np.linspace(0, 1, 16, endpoint=False)[:, None]
    line, wide = [], []
    for i in range(len(p) - 1):
        a, b, c, d = q[i : i + 4]
        line.append(0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u**2 + (3 * b - a - 3 * c + d) * u**3))
        wide.append(thick[i] + (thick[i + 1] - thick[i]) * (u[:, 0] ** 2 * (3 - 2 * u[:, 0])))
    fine, radii = np.vstack([*line, p[-1:]]), np.concatenate([*wide, [thick[-1]]])
    along = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(fine, axis=0).T))])
    even = np.linspace(0, along[-1], STEPS + 1)
    x, y = np.interp(even, along, fine[:, 0]), np.interp(even, along, fine[:, 1])
    turns = np.unwrap(np.arctan2(np.diff(y), np.diff(x)))
    turns += 2 * np.pi * round((np.pi / 2 - turns[0]) / (2 * np.pi))
    return Shape(np.array(root, float), p[0], turns, float(along[-1]), np.interp(even, along, radii), planted, front)


OUTER = {
    "down": _shape((745, 680), [(745, 680), (757, 750), (793, 793), (830, 800)], [57, 58, 55, 50], 1),
    "up": _shape((748, 662), [(748, 662), (832, 626), (894, 552), (900, 482)], [40, 47, 50, 54], 0),
    "half": _shape((748, 660), [(748, 660), (838, 652), (902, 618), (912, 560)], [45, 48, 48, 49], 0),
    "out": _shape((745, 660), [(745, 660), (820, 634), (884, 610)], [42, 46, 51], 0),
    "over": _shape((764, 646), [(764, 646), (736, 615), (704, 578), (650, 517)], [54, 64, 70, 76], 0, 0.0),
    "flat": _shape((709, 698), [(745, 735), (790, 780), (850, 812), (922, 819)], [62, 58, 48, 44], 1),
    "tuck": _shape((735, 684), [(735, 756), (743, 818)], [62, 67], 1),
    "trail": _shape((722, 680), [(722, 680), (712, 760), (700, 830), (700, 878)], [58, 52, 46, 40], 0),
    "pen": _shape((765, 690), [(765, 690), (795, 736), (842, 735), (866, 701), (828, 712)], [50, 52, 47, 42, 43], 0, 0.72),
    "glass": _shape((762, 690), [(762, 690), (784, 735), (780, 765), (752, 728), (703, 722)], [46, 48, 46, 42, 42], 0, 0.55),
}
INNER = {
    "down": _shape((590, 690), [(588, 690), (592, 750), (604, 798), (618, 827)], [70, 64, 59, 57], 1),
    "flat": _shape((576, 700), [(590, 740), (602, 790), (632, 817)], [68, 64, 57], 1),
    "tuck": _shape((577, 684), [(577, 756), (578, 815)], [64, 69], 1),
    "trail": _shape((582, 680), [(582, 680), (576, 770), (566, 850), (566, 900)], [68, 56, 48, 42], 0),
}
# On the way over the eye it swings out and up, round the head and not under it.
OUTER["over"] = replace(OUTER["over"], turns=OUTER["over"].turns - 2 * np.pi)
for _name in ("half", "up", "out", "over", "pen", "glass"):
    INNER[_name] = INNER["down"]

# How the light falls on a tentacle and on what it holds: colour by the direction its surface faces and by how near its root is. Fitted on the stills.
SKIN = np.array(
    [
        [0.3534, 0.6046, 0.7310],
        [-0.0491, -0.0493, -0.0547],
        [-0.1591, -0.1480, -0.1540],
        [-0.0355, 0.0844, 0.1200],
        [-0.0605, -0.0168, -0.0121],
        [0.0681, 0.0594, 0.0504],
        [0.0470, 0.0180, 0.0096],
        [-0.2716, -0.2887, -0.3113],
        [0.0564, 0.0360, 0.0367],
    ]
)
GOLD = np.array(
    [
        [0.5407, 0.4752, 0.3399],
        [-0.0569, -0.0672, -0.0604],
        [-0.0207, -0.0224, -0.0214],
        [0.3959, 0.3247, 0.1775],
        [0.1976, 0.1496, 0.0792],
        [0.3472, 0.3221, 0.2107],
        [-0.0532, -0.0407, -0.0103],
        [0.0000, 0.0000, 0.0000],
        [-0.0000, -0.0000, -0.0000],
    ]
)
PALE = np.array(
    [
        [-0.0529, -0.1597, -0.1648],
        [1.2084, 0.9001, 0.5722],
        [-0.1819, 0.1091, 0.3568],
        [-0.0749, 0.0984, 0.2080],
    ]
)
NIGHT = np.array(
    [
        [0.6945, 0.1409, -0.1086],
        [-0.0662, 0.8557, 1.0559],
        [-0.0627, -0.2770, -0.1666],
        [0.1757, 0.1405, 0.1250],
    ]
)


def _facing(nx: np.ndarray, ny: np.ndarray, from_root: np.ndarray) -> np.ndarray:
    nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0, 1))
    dark = np.exp(-np.clip(from_root, 0, None) / 45)
    return np.stack([np.ones_like(nx), nx, ny, nz, nx * nx, ny * ny, nx * ny, dark, nx * dark], axis=-1)


def blur(px: np.ndarray, sigma: float) -> np.ndarray:
    """Gaussian, the edge held."""
    reach = math.ceil(2.5 * sigma)
    kernel = np.exp(-0.5 * (np.arange(-reach, reach + 1) / sigma) ** 2).astype(np.float32)
    kernel /= kernel.sum()
    for axis in (0, 1):
        pad = [(reach, reach) if i == axis else (0, 0) for i in range(px.ndim)]
        wide = np.pad(px, pad, mode="edge")
        n = px.shape[axis]
        px = sum(w * wide.take(range(i, i + n), axis=axis) for i, w in enumerate(kernel))
    return px


def tube(points: np.ndarray, thick: np.ndarray, x: np.ndarray, y: np.ndarray, soft: float = 5.0) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """For every place: how far outside the tube, which way the surface faces there (x, y), and how far along the line, 0 to 1."""
    a, d = points[:-1], np.diff(points, axis=0)
    px, py = x[..., None] - a[:, 0], y[..., None] - a[:, 1]
    u = np.clip((px * d[:, 0] + py * d[:, 1]) / np.maximum((d * d).sum(axis=1), 1e-6), 0, 1)
    r = np.maximum(thick[:-1] + np.diff(thick) * u, 0.5)
    ex, ey = px - u * d[:, 0], py - u * d[:, 1]
    out = np.hypot(ex, ey) - r
    nearest = out.min(axis=-1)
    weight = np.exp(-(out - nearest[..., None]) / soft)
    weight /= weight.sum(axis=-1, keepdims=True)
    fields_ = np.stack([nearest, (ex / r * weight).sum(-1), (ey / r * weight).sum(-1), ((np.arange(len(a)) + u) / len(a) * weight).sum(-1)], axis=-1)
    # Inside a bend two parts of the tube meet in a crease; vinyl has a fillet there.
    fields_ = blur(fields_, soft / UNIT / 2 * 1.2) if soft > 2 else fields_
    return fields_[..., 0], fields_[..., 1], fields_[..., 2], fields_[..., 3]


# ---- pictures ----


def sample(px: np.ndarray, x: np.ndarray, y: np.ndarray) -> np.ndarray:
    """Colours (alpha multiplied in) at places between the pixels; nothing outside."""
    high, wide = px.shape[:2]
    padded = np.zeros((high + 2, wide + 2, px.shape[2]), np.float32)
    padded[1:-1, 1:-1] = px
    x, y = np.clip(x + 1, 0, wide + 0.999), np.clip(y + 1, 0, high + 0.999)
    x0, y0 = x.astype(np.int32), y.astype(np.int32)
    fx, fy = (x - x0)[..., None].astype(np.float32), (y - y0)[..., None].astype(np.float32)
    flat, at = padded.reshape(-1, px.shape[2]), y0 * (wide + 2) + x0
    row = wide + 2
    return (flat[at] * (1 - fx) + flat[at + 1] * fx) * (1 - fy) + (flat[at + row] * (1 - fx) + flat[at + row + 1] * fx) * fy


def over(top: np.ndarray, under: np.ndarray) -> np.ndarray:
    return top + under * (1 - top[..., 3:])


def fill(px: np.ndarray, known: np.ndarray) -> np.ndarray:
    """What is not known, smoothly from what is around it."""

    def pull(c: np.ndarray, w: np.ndarray) -> np.ndarray:
        if min(w.shape) <= 2:
            return np.broadcast_to((c * w[..., None]).sum((0, 1)) / max(w.sum(), 1e-6), c.shape).copy()
        high, wide = (w.shape[0] + 1) // 2, (w.shape[1] + 1) // 2
        cp, wp = np.zeros((high * 2, wide * 2, 3)), np.zeros((high * 2, wide * 2))
        cp[: c.shape[0], : c.shape[1]], wp[: w.shape[0], : w.shape[1]] = c * w[..., None], w
        ws = wp.reshape(high, 2, wide, 2).sum((1, 3))
        less = pull(cp.reshape(high, 2, wide, 2, 3).sum((1, 3)) / np.maximum(ws, 1e-6)[..., None], np.minimum(ws, 1))
        y, x = np.mgrid[0 : w.shape[0], 0 : w.shape[1]] / 2 - 0.25
        y, x = np.clip(y, 0, high - 1), np.clip(x, 0, wide - 1)
        return c * w[..., None] + sample(less, x, y) * (1 - w[..., None])

    out = pull(px.astype(np.float64), known.astype(np.float64))
    hole = known < 0.5
    for _ in range(8):  # The pyramid leaves faint squares.
        out[hole] = blur(out.astype(np.float32), 9)[hole]
    return out


def grown(mask: np.ndarray, by: int) -> np.ndarray:
    return np.asarray(Image.fromarray((mask * 255).astype(np.uint8)).filter(ImageFilter.MaxFilter(2 * by + 1))) > 127


@dataclass
class Patch:
    """A piece cut out of a still, its middle at (0, 0)."""

    px: np.ndarray
    at: np.ndarray  # The middle, from the middle of the head's base.
    wide: float
    high: float


def cut(img: np.ndarray, box: tuple[int, int, int, int], colour: tuple[float, float, float], base: tuple[float, float], solid: bool = True) -> Patch:
    """What has this colour in the box, freed from the skin around it: what shone through at its edge is taken out, what is inside it stays."""
    x0, y0, x1, y1 = box
    px = img[y0:y1, x0:x1, :3]
    near = np.abs(px - np.array(colour)).max(axis=2) < 0.22
    ys, xs = np.nonzero(near)
    middle, half = np.array([(xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2]), np.array([xs.max() - xs.min() + 1, ys.max() - ys.min() + 1]) / 2
    # Row and column both closed: a glint is inside the eye.
    left, right = np.maximum.accumulate(near, 1), np.maximum.accumulate(near[:, ::-1], 1)[:, ::-1]
    above, below = np.maximum.accumulate(near, 0), np.maximum.accumulate(near[::-1], 0)[::-1]
    inside = near | (left & right & above & below) if solid else near
    skin = fill(px, ~grown(inside, 9))
    there = np.array(colour) - skin
    alpha = np.clip((((px - skin) * there).sum(2) / (there**2).sum(2) - 0.08) / 0.8, 0, 1) * grown(inside, 5)
    alpha = np.where(~grown(~inside, 2), 1, alpha)
    free = np.clip((px - skin * (1 - alpha[..., None])) / np.maximum(alpha[..., None], 0.15), 0, 1)
    free = np.where(alpha[..., None] > 0.97, px, free)
    pad = 6
    cx, cy = np.round(middle).astype(int)
    hx, hy = np.ceil(half).astype(int) + pad
    out = np.zeros((2 * hy + 1, 2 * hx + 1, 4), np.float32)
    ty, tx = np.mgrid[cy - hy : cy + hy + 1, cx - hx : cx + hx + 1]
    ok = (ty >= 0) & (tx >= 0) & (ty < px.shape[0]) & (tx < px.shape[1])
    out[ok] = np.concatenate([free * alpha[..., None], alpha[..., None]], 2)[ty[ok], tx[ok]]
    return Patch(blur(out, 0.7), np.array([x0 + cx - base[0], y0 + cy - base[1]], float), float(half[0]), float(half[1]))


INK, WHITE, PINK = (0.075, 0.13, 0.17), (1.0, 1.0, 1.0), (0.96, 0.67, 0.77)
EYES = np.array([[346.0, 519.0], [652.0, 519.0]])


class Puppet:
    def __init__(self, still: Callable[[str], Image.Image]) -> None:
        @cache
        def load(mood: str) -> np.ndarray:
            return np.asarray(still(mood).convert("RGBA").resize((SIDE, SIDE), Image.LANCZOS)).astype(np.float32) / 255

        rest = load("rest")
        down, across = np.mgrid[0:SIDE, 0:SIDE]
        # The head's lower edge, round at the corners as in `happy`, where no tentacle hides it.
        crease = 583 + 141 * np.clip(1 - (np.abs(across[0] - 498) / 338) ** 3.8, 0, 1) ** (1 / 3.8)
        skin = rest[..., :3].copy()
        ink = (skin.max(axis=2) < 0.45) & (rest[..., 3] > 0.9)
        for x0, x1 in ((210, 480), (516, 786)):
            box = np.s_[360:680, x0:x1]
            eye = ink[box]
            ys, xs = np.nonzero(eye)
            hole = np.zeros_like(eye)
            hole[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1] = True
            wide = grown(hole, 30)  # The eye darkens the skin round it, too.
            full = fill(skin[box], ~wide)
            # Into the still's own grain without an edge.
            soft = blur(grown(hole, 34)[..., None].astype(np.float32), 9)
            skin[box] = np.where(wide[..., None], full, skin[box]) * (1 - soft) + blur(full.astype(np.float32), 8) * soft
        # The tentacles leave a trace on the head's lower edge: what is above it goes down to the edge.
        body = rest[..., 3:] ** 4  # Without the dark of what lies outside it.
        lower = (blur(np.float32(skin * body), 7) / np.maximum(blur(body, 7), 1e-4))[np.minimum(down, np.maximum(crease - 14, 0).astype(int)), across]
        much = np.clip((down - crease + 34) / 20, 0, 1)[..., None] * (np.abs(across - 498) < 330)[..., None]
        skin = skin * (1 - much) + lower * much
        alpha = rest[..., 3] * np.clip(crease - down + 0.5, 0, 1)
        head = np.concatenate([skin * alpha[..., None], alpha[..., None]], 2)
        half = head.reshape(WORK, 2, WORK, 2, 4).mean((1, 3))
        plain = half[..., :3] / np.maximum(half[..., 3:], 1e-6)
        ones = half[..., 3:]
        self.heads = [np.concatenate([np.clip(c, 0, 1) * ones, ones], 2).astype(np.float32) for c in (plain, toned(plain, PALE), toned(plain, NIGHT))]
        self.low, self.sunk = self.outline(load("sleep"), load("rest")), self.outline(load("sad"), load("rest"))

        def pair(mood: str, colour: tuple[float, float, float], top: int, bottom: int, mid: float, base: float, solid: bool = True, wide: int = 100) -> list[Patch]:
            c = [round(mid) - 153, round(mid) + 153]
            return [cut(load(mood), (x - wide, top, x + wide, bottom), colour, (mid, base), solid) for x in c]

        self.eyes = {
            "open": pair("rest", INK, 390, 650, 499, BASE),
            "happy": pair("glad", INK, 440, 600, 510, BASE + 11, False),
            "asleep": pair("sleep", INK, 580, 700, 510, 766, False),
            "half": pair("sign", INK, 540, 680, 510, BASE),
            "wide": pair("alarm", WHITE, 390, 650, 502, BASE),
            "sad": pair("sad", INK, 540, 680, 501, 755),
        }
        self.pupils = [p.px.copy() for p in self.eyes["wide"]]
        for i, p in enumerate(self.eyes["wide"]):
            black = np.clip((0.85 - p.px[..., :3].max(axis=2) / np.maximum(p.px[..., 3], 1e-3)) / 0.55, 0, 1) * (p.px[..., 3] > 0.98)
            self.pupils[i] = np.concatenate([black[..., None] * np.array(INK), black[..., None]], 2).astype(np.float32)
            p.px[..., :3] = p.px[..., 3:] * np.array([0.995, 0.997, 1.0])
        bar = cut(load("check"), (230, 460, 470, 570), INK, (510, BASE))
        self.eyes["bar"] = [bar, bar]
        for name, (left, right) in self.eyes.items():
            # Placed evenly, whatever the still's own small error is.
            aside, up = (right.at[0] - left.at[0]) / 2 if left is not right else 153.0, (left.at[1] + right.at[1]) / 2
            aside /= {"asleep": 1.175, "sad": 1.02}.get(name, 1.0)  # Measured on a wider head.
            self.eyes[name] = [replace(left, at=np.array([-aside, up])), replace(right, at=np.array([aside, up]))]
        self.mouths = {
            "small": cut(load("glad"), (460, 560, 560, 670), INK, (510, BASE + 11)),
            "open": cut(load("happy"), (420, 554, 590, 690), INK, (506, BASE)),
        }
        cheeks = [cut(load("glad"), box, PINK, (510, BASE + 11)) for box in ((210, 570, 380, 700), (650, 570, 830, 700))]
        self.cheeks = cheeks
        coin = load("send")[165:322, 800:952]
        self.coin = np.concatenate([coin[..., :3] * coin[..., 3:], coin[..., 3:]], 2)
        ys, xs = np.nonzero(self.coin[..., 3] > 0.5)
        self.coin_mid = ((xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2)
        y, x = np.mgrid[0:WORK, 0:WORK].astype(np.float32) * UNIT + (UNIT - 1) / 2
        self.x, self.y = x, y

    @staticmethod
    def outline(img: np.ndarray, rest: np.ndarray) -> tuple[float, float, np.ndarray, np.ndarray]:
        """A lying head against the resting one, by height from the neck: neck, top, how much wider, how far its middle is aside."""

        def rows(px: np.ndarray) -> tuple[int, int, np.ndarray, np.ndarray]:
            solid = px[..., 3] > 0.5
            top = int(np.nonzero(solid.any(axis=1))[0][0])
            left, right = solid.argmax(axis=1), SIDE - 1 - solid[:, ::-1].argmax(axis=1)
            neck = 700 + int((right - left)[700:760].argmin())
            at = neck - np.linspace(0, 1, 101) * (neck - top)
            return neck, top, np.interp(at, np.arange(SIDE), (left + right) / 2), np.interp(at, np.arange(SIDE), right - left)

        neck, top, middle, wide = rows(img)
        _, _, middle0, wide0 = rows(rest)
        ratio = wide / np.maximum(wide0, 1)
        ratio[98:] = ratio[97]
        aside = (middle - middle[0]) - (middle0 - middle0[0])
        aside[99:] = aside[98]
        smooth = [blur(np.repeat(c[:, None], 2, 1), 3)[:, 0] for c in (ratio, aside)]
        return neck, top, smooth[0], smooth[1]

    # ---- where a place of the resting head is now, and back ----

    def _form(self, p: Pose) -> tuple[float, float, np.ndarray, np.ndarray, float]:
        neck = NECK + p.low * (self.low[0] - NECK) + p.sunk * (self.sunk[0] - NECK)
        top = TOP + p.low * (self.low[1] - TOP) + p.sunk * (self.sunk[1] - TOP)
        ratio = 1 + p.low * (self.low[2] - 1) + p.sunk * (self.sunk[2] - 1)
        # Under its widest part a lying head sags: 37 to the crease, not 13.
        return neck, top, ratio, p.low * self.low[3] + p.sunk * self.sunk[3], 24 * p.low + 22 * p.sunk

    def _bend(self, p: Pose, y: np.ndarray, floor: float) -> np.ndarray:
        up = np.clip((floor - y) / TALL, 0, 1.4)
        soft = np.clip((up - 0.55) / 0.45, 0, 1.6)
        return math.tan(math.radians(p.lean / 2)) * TALL * up**1.6 + p.tip * SIDE * soft * soft * (1.6 - 0.6 * np.minimum(soft, 1))

    def there(self, p: Pose, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        neck, top, ratio, aside, sag = self._form(p)
        h = (NECK - y) / (NECK - TOP)
        at = np.clip(h, 0, 1) * 100
        x = MID + (x - MID) * np.interp(at, np.arange(101), ratio) + np.interp(at, np.arange(101), aside)
        long = (neck - top) / (NECK - TOP)
        below = np.maximum(y - 640, 0) / 85
        y = neck - h * (neck - top) + sag * below * below
        base = neck + (BASE - NECK) * long + sag
        y, x = base - (base - y) * (1 + p.rise), MID + (x - MID) * (1 + p.rise) ** -0.5
        floor = base + p.drop * SIDE
        y = y + p.drop * SIDE
        x = x + self._bend(p, y, floor)
        c, s = math.cos(math.radians(p.lean / 2)), math.sin(math.radians(p.lean / 2))
        return MID + (x - MID) * c - (y - floor) * s, floor + (x - MID) * s + (y - floor) * c

    def back(self, p: Pose, x: np.ndarray, y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        neck, top, ratio, aside, sag = self._form(p)
        long = (neck - top) / (NECK - TOP)
        base = neck + (BASE - NECK) * long + sag
        floor = base + p.drop * SIDE
        c, s = math.cos(math.radians(p.lean / 2)), math.sin(math.radians(p.lean / 2))
        x, y = MID + (x - MID) * c + (y - floor) * s, floor - (x - MID) * s + (y - floor) * c
        x = x - self._bend(p, y, floor)
        y = base - (floor - y) / (1 + p.rise)
        x = MID + (x - MID) * (1 + p.rise) ** 0.5
        start = neck + (640 - NECK) * long
        below, much = np.maximum(y - start, 0) / 85 / long, sag / 85 / long
        # The sag's own way back: b = u + much * u * u.
        u = (np.sqrt(1 + 4 * much * below) - 1) / (2 * much) if much > 1e-4 else below
        y = np.where(y > start, start + u * 85 * long, y)
        h = (neck - y) / (neck - top)
        at = np.clip(h, 0, 1) * 100
        return MID + (x - np.interp(at, np.arange(101), aside) - MID) / np.interp(at, np.arange(101), ratio), NECK - h * (NECK - TOP)

    # ---- the tentacles ----

    def line(self, p: Pose, side: str) -> tuple[np.ndarray, np.ndarray, float, float, float]:
        """A tentacle's line as it is now: points, thickness, length, from which part on it is before the head, and how much it stands."""
        limb_: Limb = getattr(p, side)
        kinds = INNER if side.startswith("inner") else OUTER
        a = kinds[limb_.pose]
        b = kinds[limb_.to] if limb_.to else a
        k = limb_.k if limb_.to else 0.0
        few = min(max(k, 0.0), 1.0)

        def way(name: str, k: float) -> np.ndarray:
            return getattr(a, name) * (1 - k) + getattr(b, name) * k

        mirror = -1 if side.endswith("left") else 1
        u = (np.arange(STEPS) + 0.5) / STEPS
        outer = np.clip((u - 0.4) / 0.6, 0, 1)
        planted = way("planted", few)
        tilt = math.radians(p.lean / 2) * mirror * (1 - planted)
        turns = way("turns", k) + tilt - np.radians(limb_.lift + limb_.bend * u * u * (3 - 2 * u) + limb_.curl * outer * outer * (3 - 2 * outer))
        long = way("length", few) * (1 + limb_.stretch)
        steps = np.stack([np.cos(turns), np.sin(turns)], 1) * long / STEPS
        seen, home = way("seen", few), way("root", few)
        local = np.vstack([[0, 0], np.cumsum(steps, axis=0)])
        rx, ry = self.there(p, np.array(MID + (home[0] - MID) * mirror), np.array(home[1]))
        now = np.array([(float(rx) - MID) * mirror + MID, float(ry)])
        s = np.linspace(0, 1, STEPS + 1)
        give = 1 - planted * s * s * (3 - 2 * s)
        points = seen + local + (now - seen) * give[:, None]
        points += np.array([limb_.reach[0] * mirror, limb_.reach[1]]) * SIDE * (s * s * (3 - 2 * s))[:, None]
        # What the head presses down gets thicker.
        pressed = np.clip(1 + 0.0022 * planted * (now[1] - seen[1]), 0.9, 1.15)
        thick = way("thick", few) * (1 + limb_.stretch) ** -0.5 * pressed
        points[:, 0] = MID + (points[:, 0] - MID) * mirror
        # It comes before the head early on the way, while it is still beside it.
        early = ease(few, 0.02, 0.3) if b.front < a.front else ease(few, 0.7, 0.98)
        return points, thick, long, a.front + (b.front - a.front) * early, planted

    def tone(self, p: Pose, rgb: np.ndarray) -> np.ndarray:
        if p.pale:
            rgb = rgb + (toned(rgb, PALE) - rgb) * p.pale
        if p.night:
            rgb = rgb + (toned(rgb, NIGHT) - rgb) * p.night
        return np.clip(rgb, 0, 1)

    def near(self, points: np.ndarray, by: float) -> tuple[slice, slice]:
        x0, y0 = np.floor((points.min(axis=0) - by) / UNIT).astype(int)
        x1, y1 = np.ceil((points.max(axis=0) + by) / UNIT).astype(int) + 1
        return slice(max(y0, 0), min(max(y1, 0), WORK)), slice(max(x0, 0), min(max(x1, 0), WORK))

    def draw_limb(self, out: np.ndarray, p: Pose, side: str, front: bool) -> None:
        points, thick, long, first, planted = self.line(p, side)
        start = 0
        if front:
            if first >= 0.97:
                return
            start = min(int(max(first, 0) * STEPS), STEPS - 2)
        points, thick = points[start:], thick[start:]
        box = self.near(points + [p.x * SIDE, -p.hop * SIDE], thick.max() + (46 if front else 14))
        x, y = self.x[box] - p.x * SIDE, self.y[box] + p.hop * SIDE
        if x.size == 0:
            return
        far, nx, ny, s = tube(points, thick, x, y, 8.0)
        s = (start + s * (STEPS - start)) / STEPS
        # The root is dark under the head, not on top of it.
        rgb = self.tone(p, _facing(nx, ny, s * long + 300 * (1 - planted) + 40 * max(1 - long / 120, 0)) @ SKIN)
        alpha = np.clip(0.5 - far / UNIT, 0, 1)
        if front:
            on = np.clip((s - max(first, 0)) * long / (55 if first < 0.3 else 10), 0, 1)
            on = on * on * (3 - 2 * on) * min((0.97 - first) / 0.1, 1)
            under = out[box]
            shade = 0.17 * np.exp(-np.clip(tube(points + 5, thick, x, y)[0], 0, None) / 13) * on
            under[..., :3] *= 1 - shade[..., None] * np.array([1.0, 0.75, 0.55])
            # Its root is a part of the head and never sticks out of it.
            grown_on = np.clip((s * long - 25) / 40, 0, 1)
            alpha = alpha * on * (under[..., 3] * (1 - grown_on) + grown_on)
        else:
            a = getattr(p, side)
            k = min(max(a.k, 0.0), 1.0) if a.to else 0.0
            alpha = alpha * (1 - ease((a.pose == "over") * (1 - k) + (a.to == "over") * k, 0.7, 0.9))
        out[box] = over(np.concatenate([rgb * alpha[..., None], alpha[..., None]], 2), out[box])

    # ---- the face ----

    def stick(self, out: np.ndarray, p: Pose, px: np.ndarray, at: np.ndarray, scale: tuple[float, float] = (1, 1), other: tuple[np.ndarray, tuple[float, float], float] | None = None) -> None:
        """A patch on the head at this place of the resting head, turned and squashed as the head is there. `other`: becomes that patch."""
        flat = replace(p, low=0.0, sunk=0.0)
        cx, cy = self.there(p, np.array(at[0]), np.array(at[1]))
        ax, ay = self.there(flat, np.array([at[0] - 5, at[0] + 5, at[0], at[0]]), np.array([at[1], at[1], at[1] - 5, at[1] + 5]))
        jac = np.array([[ax[1] - ax[0], ax[3] - ax[2]], [ay[1] - ay[0], ay[3] - ay[2]]]) / 10
        inv = np.linalg.inv(jac)
        reach = 1.25 * max(px.shape[1] * scale[0], px.shape[0] * scale[1], 150 if other else 0) / 2 + 8
        box = self.near(np.array([[float(cx) + p.x * SIDE, float(cy) - p.hop * SIDE]]), reach)
        dx, dy = self.x[box] - p.x * SIDE - float(cx), self.y[box] + p.hop * SIDE - float(cy)
        if dx.size == 0:
            return
        u, v = inv[0, 0] * dx + inv[0, 1] * dy, inv[1, 0] * dx + inv[1, 1] * dy

        def look(px: np.ndarray, scale: tuple[float, float]) -> np.ndarray:
            total = 0
            for sx in (-0.5, 0.5):
                for sy in (-0.5, 0.5):
                    total = total + sample(px, (u + sx) / scale[0] + px.shape[1] // 2, (v + sy) / scale[1] + px.shape[0] // 2)
            return total / 4

        top = look(px, scale)
        if other:
            top = top * (1 - other[2]) + look(other[0], other[1]) * other[2]
        out[box] = over(top, out[box])

    def draw_face(self, out: np.ndarray, p: Pose) -> None:
        shift = np.array(p.face) * SIDE
        base = np.array([MID, BASE])
        if p.cheeks > 0.01:
            for c in self.cheeks:
                self.stick(out, p, c.px * min(p.cheeks * 1.5, 1), base + c.at + shift, (0.5 + 0.5 * p.cheeks,) * 2)
        if p.smile > 0.03:
            m = self.mouths[p.mouth]
            self.stick(out, p, m.px, base + m.at + shift, (0.35 + 0.65 * p.smile, p.smile))
        names = p.eyes if isinstance(p.eyes, tuple) else (p.eyes, p.eyes)
        lids = p.lids if isinstance(p.lids, tuple) else (p.lids, p.lids)
        gaze = np.array(p.gaze) * SIDE
        for i, (name, shut) in enumerate(zip(names, lids, strict=True)):
            if name == "none":
                continue
            shut = min(max(shut, 0.0), 1.0)
            eye, bar = self.eyes[name][i], self.eyes["bar"][i]
            line = ease(shut, 0.7, 0.95)
            # All sets meet in one line at the middle of the open eye.
            home = np.array([EYES[i][0] - MID, EYES[i][1] - BASE + 8])
            at = base + eye.at + (home - eye.at) * ease(shut, 0, 1) + shift + gaze * (1 if name != "wide" else 0.4)
            high = 1 + (10 / eye.high - 1) * shut
            wide = 1 + (62 / eye.wide - 1) * line
            other = (bar.px, (62 / bar.wide, 10 / bar.high + (1 - shut)), line) if line else None
            px = eye.px
            if name == "wide":
                move = (np.array(p.pupil) * SIDE).round(1)
                y, x = np.mgrid[0 : px.shape[0], 0 : px.shape[1]]
                px = over(sample(self.pupils[i], x - move[0], y - move[1]), px)
            self.stick(out, p, px, at, (wide, high), other)

    # ---- what it holds ----

    def end(self, p: Pose) -> np.ndarray:
        return self.line(p, "right")[0][-1]

    def place(self, p: Pose, prop: Prop) -> np.ndarray:
        free = np.array([prop.x, prop.y]) * SIDE
        held = self.end(p) + free * (1 if prop.hold >= 1 else 0)
        # In the air places are of the picture, not of the hopping body.
        return held * prop.hold + (free - [p.x * SIDE, -p.hop * SIDE]) * (1 - prop.hold)

    def gold(self, out: np.ndarray, p: Pose, points: np.ndarray, thick: np.ndarray, soft: float = 2.0) -> None:
        box = self.near(points + [p.x * SIDE, -p.hop * SIDE], thick.max() + 16)
        x, y = self.x[box] - p.x * SIDE, self.y[box] + p.hop * SIDE
        if x.size == 0:
            return
        far, nx, ny, _ = tube(points, thick, x, y, soft)
        under = out[box]
        under[..., :3] *= 1 - 0.13 * np.exp(-np.clip(tube(points + 4, thick, x, y, soft)[0], 0, None) / 8)[..., None]
        rgb = np.clip(_facing(nx, ny, np.full_like(nx, 1e3)) @ GOLD, 0, 1)
        alpha = np.clip(0.5 - far / UNIT, 0, 1)[..., None]
        out[box] = over(np.concatenate([rgb * alpha, alpha], 2), under)

    def draw_props(self, out: np.ndarray, p: Pose) -> None:
        def turned(points: list[tuple[float, float]], prop: Prop) -> np.ndarray:
            a = math.radians(prop.turn + p.lean / 2 * prop.hold)
            q = np.array(points, float) * prop.size
            return self.place(p, prop) + np.stack([q[:, 0] * math.cos(a) - q[:, 1] * math.sin(a), q[:, 0] * math.sin(a) + q[:, 1] * math.cos(a)], 1)

        for c in (p.coin, *p.coins):
            if not c or c.size <= 0.02:
                continue
            at = self.place(p, c) + np.array([0.0, -96.0]) * c.hold * c.size
            r = 85 * c.size
            box = self.near(at[None] + [p.x * SIDE, -p.hop * SIDE], r)
            dx, dy = self.x[box] - p.x * SIDE - at[0], self.y[box] + p.hop * SIDE - at[1]
            a, thin = math.radians(c.turn), max(abs(math.cos(math.radians(c.flip))), 0.16)
            u, v = (dx * math.cos(a) + dy * math.sin(a)) / c.size / thin, (-dx * math.sin(a) + dy * math.cos(a)) / c.size
            if dx.size:
                out[box] = over(sample(self.coin, u + self.coin_mid[0], v + self.coin_mid[1]), out[box])
        if p.pen and p.pen.size > 0.02:
            far = np.array([0, 0.3, 0.6, 0.79, 0.8, 0.83, 1.0])
            line = turned([(4 - 29 * f, -98 + 232 * f) for f in far], p.pen)
            self.gold(out, p, line, np.array([24.5, 24.5, 24.5, 25, 26.5, 23.5, 5]) * p.pen.size)
        if p.glass and p.glass.size > 0.02:
            g = p.glass
            ring, r = turned([(-55, -204)], g)[0], 123 * g.size
            box = self.near(ring[None] + [p.x * SIDE, -p.hop * SIDE], r + 4)
            dx, dy = self.x[box] - p.x * SIDE - ring[0], self.y[box] + p.hop * SIDE - ring[1]
            if dx.size:
                seen = sample(out, (ring[0] + p.x * SIDE + dx / 1.12 - 0.5) / UNIT, (ring[1] - p.hop * SIDE + dy / 1.12 - 0.5) / UNIT)
                far = np.hypot(dx, dy) / r
                # Glass: a little lighter, a sheen along the upper left, as on the still.
                sheen = 0.10 + 0.42 * np.clip(1 - np.abs(far - 0.86) / 0.16, 0, 1) * np.clip((-dx * 0.62 - dy * 0.78) / r / np.maximum(far, 0.1) * 2.4 - 1.4, 0, 1)
                lens = seen * (1 - sheen[..., None])
                lens[..., :3] += sheen[..., None] * np.array([0.86, 0.96, 1.0])
                lens[..., 3] += sheen
                inside = np.clip((r - np.hypot(dx, dy)) / UNIT + 0.5, 0, 1)[..., None]
                out[box] = lens * inside + out[box] * (1 - inside)
            self.gold(out, p, turned([(-24, -84), (-12, -36), (13, 66)], g), np.array([15.0, 16.5, 17.5]) * g.size)
            round_ = np.linspace(0, 2 * np.pi, 49)
            self.gold(out, p, ring + r * np.stack([np.cos(round_), np.sin(round_)], 1), np.full(49, 13.5 * g.size), 1.0)

    # ---- a picture ----

    def at(self, p: Pose) -> np.ndarray:
        """The whole of it, WORK x WORK, alpha multiplied in."""
        out = np.zeros((WORK, WORK, 4), np.float32)
        for side in ("left", "right", "inner_left", "inner_right"):
            self.draw_limb(out, p, side, front=False)
        head = self.heads[0]
        for much, other in ((p.pale, self.heads[1]), (p.night, self.heads[2])):
            head = head + (other - head) * much if much else head
        x, y = self.back(p, self.x - p.x * SIDE, self.y + p.hop * SIDE)
        out = over(sample(head, (x - 0.5) / UNIT, (y - 0.5) / UNIT), out)
        self.draw_face(out, p)
        self.draw_props(out, p)
        for side in ("left", "right"):
            self.draw_limb(out, p, side, front=True)
        return out

    def picture(self, p: Pose, side: int = WORK) -> Image.Image:
        out = self.at(p)
        alpha = out[..., 3:]
        out[..., :3] = np.where(alpha > 0.002, out[..., :3] / np.maximum(alpha, 1e-6), 0)
        img = Image.fromarray((np.clip(out, 0, 1) * 255).round().astype(np.uint8), "RGBA")
        return img if side == WORK else img.resize((side, side), Image.LANCZOS)


def toned(rgb: np.ndarray, tone: np.ndarray) -> np.ndarray:
    return rgb @ tone[:3] + tone[3]


@cache
def puppet() -> Puppet:
    from cut import still

    return Puppet(still)


def hand(p: Pose, side: str = "right") -> tuple[float, float]:
    """Where this tentacle's end is in the picture: a thrown coin starts there."""
    x, y = puppet().line(p, side)[0][-1] / SIDE
    return float(x) + p.x, float(y) - p.hop


# ---- the films ----


def moods() -> list[str]:
    return sorted(f.stem for f in (HERE / "films").glob("*.py") if f.stem != "__init__")


def film(mood: str) -> ModuleType:
    return importlib.import_module(f"films.{mood}")


def frames(mood: str, side: int) -> list[Image.Image]:
    """All pictures of a film. One that goes round leaves out its last, which is its first."""
    f = film(mood)
    return [puppet().picture(f.pose(i / FPS), side) for i in range(round(FPS * f.SECONDS) + (not f.LOOP))]


def still_picture(mood: str, side: int) -> Image.Image:
    f = film(mood)
    return puppet().picture(f.pose(f.STILL_AT), side)
