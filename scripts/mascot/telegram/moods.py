"""The mascot's stickers. Each is a loop of `SECONDS`: a function from the time to its pose and to what is behind and before it.

Everything repeats after `SECONDS`, so the last picture runs into the first one. A thing's place is measured on the still, as in rig.py.
"""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, field

from props import Thing
from rig import SIDE, STILLS, Limb, Pose, Prop, bump, ease, eyes, hand, jump, puppet, replace, swing, total, track

SECONDS = 2.8


@dataclass(frozen=True)
class Look:
    pose: Pose
    back: list[Thing] = field(default_factory=list)
    front: list[Thing] = field(default_factory=list)
    angry: float = 0.0  # how red its head is
    floor: float | None = None  # hidden below this line


@dataclass(frozen=True)
class Mood:
    look: Callable[[float], Look]
    emoji: tuple[str, ...]  # the first one is what the sticker answers to
    words: str  # what it is found by
    still: float  # the moment of the picture that doesn't move


def wave(t: float, times: float = 1, late: float = 0.0) -> float:
    return math.sin(2 * math.pi * times * (t - late) / SECONDS)


def goes(t: float, n: float, times: int = 1) -> float:
    """0 to 1 again and again; `n` is where in it this one starts."""
    return (t / SECONDS * times + n) % 1.0


def pops(k: float) -> float:
    """Grows, stays, shrinks: how large at this part of its way."""
    return ease(k, 0.0, 0.16) * (1 - ease(k, 0.78, 1.0))


def head(p: Pose, x: float, y: float) -> tuple[float, float]:
    """Where this place of the resting head is now."""
    a, b = puppet().there(p, x * SIDE, y * SIDE)
    return float(a) / SIDE + p.x, float(b) / SIDE - p.hop


def dance(t: float) -> Pose:
    """From foot to foot, four beats, the arms up."""
    s, late, dip = wave(t, 2), wave(t, 2, 0.1), abs(wave(t, 2)) ** 2
    foot = lambda side: Limb(reach=(-0.011 * s, -0.035 * max(-side * s, 0)), curl=12 * max(-side * s, 0))  # noqa: E731
    return replace(
        STILLS["happy"],
        x=0.011 * s,
        lean=7 * s,
        tip=0.022 * late,
        rise=0.03 * dip - 0.02,
        drop=0.016 * (1 - dip),
        left=Limb("up", lift=2 + 9 * late, curl=11 * wave(t, 2, 0.18)),
        right=Limb("up", lift=2 - 9 * late, curl=-11 * wave(t, 2, 0.18)),
        inner_left=foot(-1),
        inner_right=foot(1),
    )


def breathes(t: float, much: float = 0.014) -> dict[str, float]:
    return {"rise": much * wave(t), "tip": 0.006 * wave(t, 1, 0.3)}


def hello(t: float) -> Look:
    w, bob = wave(t, 3), abs(wave(t, 1.5))
    return Look(replace(STILLS["hello"], right=Limb("up", lift=-3 - 6 * w, bend=-9 * wave(t, 3, 0.05), curl=-20 * wave(t, 3, 0.11)), lean=-4 - 2.5 * wave(t, 3, 0.06), tip=-0.014 * wave(t, 3, 0.18), rise=0.03 * bob, hop=0.012 * bob, mouth="open"))


def love(t: float) -> Look:
    beat = bump(goes(t, 0, 2), 0.0, 0.32) + 0.55 * bump(goes(t, 0, 2), 0.26, 0.56)
    p = Pose(eyes="none", mouth="open", smile=1, cheeks=1, lean=4 * wave(t), tip=0.012 * wave(t, 1, 0.2), rise=0.02 * beat, left=Limb("half", lift=5 * wave(t)), right=Limb("half", lift=-5 * wave(t)))
    size = 0.105 * (0.92 + 0.22 * beat)
    face = [Thing("heart", *head(p, x, 0.50), size, p.lean + turn) for x, turn in ((0.335, -6), (0.638, 6))]
    air = []
    for n, (x, side) in enumerate(((0.10, -1), (0.90, 1), (0.30, -1), (0.74, 1))):
        k = goes(t, n / 4)
        air.append(Thing("heart", x + side * 0.05 * math.sin(5 * k + n), 0.34 - 0.40 * k, 0.078 * pops(k), 14 * math.sin(5 * k + n)))
    return Look(p, back=air, front=face)


def laugh(t: float) -> Look:
    ha, back = wave(t, 8), 0.5 - 0.5 * math.cos(2 * math.pi * t / SECONDS)
    p = Pose(eyes="happy", mouth="open", smile=1, cheeks=1, lean=-5 + 5 * back + 1.2 * ha, rise=-0.03 + 0.028 * ha, drop=0.012 - 0.012 * ha, tip=0.012 * wave(t, 8, 0.05), face=(0, -0.012 * back), left=Limb("half", lift=7 * wave(t, 8, 0.04)), right=Limb("half", lift=7 * wave(t, 8, 0.04)))
    tears = []
    for side in (-1, 1):
        for n in range(3):
            k = goes(t, n / 3 + 0.12 * side, 2)
            x, y = head(p, 0.487 + side * 0.255, 0.50)
            tears.append(Thing("drop", x + side * (0.03 + 0.22 * k), y - 0.12 * math.sin(math.pi * min(k * 1.25, 1)) + 0.13 * k * k, 0.066 * pops(k), -side * (75 + 60 * k)))
    return Look(p, front=tears)


def party(t: float) -> Look:
    p = dance(t)
    x, y = head(p, 0.487, 0.165)
    papers = []
    for n in range(14):
        k, a = goes(t, n * 0.619 % 1), n * 2.4
        papers.append(Thing(f"paper{n % 4}", 0.487 + 0.60 * math.cos(a) + 0.03 * math.sin(9 * k + n), -0.14 + 0.98 * k, 0.045 * pops(k), 360 * k + 50 * n, math.cos(2 * math.pi * (2 * k) + n)))
    return Look(p, back=papers[::2], front=[Thing("hat", x + 0.0035 * p.lean, y - 0.075, 0.135, 1.5 * p.lean), *papers[1::2]])


def _badge(t: float, shape: str, p: Pose) -> Thing:
    x, y = hand(p, "right")
    return Thing(shape, x + 0.005, y - 0.13, 0.135 * (1 + 0.07 * wave(t, 2)), 6 * wave(t, 1, 0.1))


def yes(t: float) -> Look:
    n = bump(goes(t, 0, 2), 0.05, 0.6)
    p = Pose(eyes="happy", mouth="open", smile=1, cheeks=1, rise=-0.075 * n, drop=0.03 * n, face=(0, 0.02 * n), lean=-3, tip=0.01 * wave(t, 2, 0.15), right=Limb("up", lift=2 * wave(t, 2, 0.1)))
    return Look(p, front=[_badge(t, "yes", p)])


def no(t: float) -> Look:
    s = wave(t, 3) * (0.55 + 0.45 * math.sin(math.pi * t / SECONDS))
    p = Pose(eyes="bar", face=(0.036 * s, 0.004), lean=2.5 * s - 2, tip=-0.022 * wave(t, 3, 0.09), smile=0.8, right=Limb("up", lift=2 * wave(t, 2, 0.1)))
    return Look(p, front=[_badge(t, "no", p)])


def cry(t: float) -> Look:
    sob = abs(wave(t, 3))
    p = Pose(eyes="sad", cheeks=0.8, rise=-0.03 - 0.035 * sob, drop=0.02 + 0.014 * sob, tip=0.014 * wave(t, 6, 0.05), lean=2 * wave(t), left=Limb("down", lift=4 * sob), right=Limb("down", lift=4 * sob))
    drops = [Thing("wail", *head(p, 0.487, 0.625 + 0.008 * sob), 0.088 + 0.014 * sob, p.lean)]
    for side in (-1, 1):
        x, y = head(p, 0.487 + side * 0.19, 0.56)
        for n in range(5):
            k = goes(t, n / 5 + 0.1 * side, 3)
            drops.append(Thing("drop", x + side * (0.02 + 0.30 * k), y - 0.07 * math.sin(math.pi * min(1.5 * k, 1)) + 0.34 * k * k, 0.068 * pops(k), -side * (50 - 40 * k)))
    return Look(p, front=drops)


def sad(t: float) -> Look:
    b = wave(t)
    p = replace(STILLS["sad"], rise=0.02 * b, tip=0.01 * wave(t, 1, 0.3), pale=0.75, lean=-1.5 * b)
    rain = []
    for n in range(9):
        k = goes(t, n * 0.37 % 1, 3)
        rain.append(Thing("drop", 0.26 + 0.0565 * ((n * 4) % 9), 0.16 + 0.34 * k, 0.027 * (1 - ease(k, 0.75, 1.0))))
    return Look(p, front=[Thing("frown", *head(p, 0.487, 0.66), 0.05), *rain, Thing("cloud", 0.49 + 0.02 * wave(t), 0.10, 0.31 + 0.006 * wave(t, 2))])


def angry(t: float) -> Look:
    shake, boil = wave(t, 14), 0.5 + 0.5 * wave(t, 2)
    p = Pose(eyes="half", x=0.006 * shake, rise=-0.035 + 0.012 * wave(t, 7), drop=0.02, smile=0.0, face=(0, 0.014), left=Limb("half", lift=-4 + 3 * shake, curl=8), right=Limb("half", lift=-4 - 3 * shake, curl=8), inner_right=Limb(reach=(0, -0.035 * abs(wave(t, 2)))))
    x0, y0 = head(p, 0.335, 0.455)
    x1, y1 = head(p, 0.640, 0.455)
    front = [Thing("brow", x0, y0, 0.115, 20), Thing("brow", x1, y1, 0.115, -20), Thing("frown", *head(p, 0.487, 0.645), 0.062)]
    puffs = []
    for side in (-1, 1):
        for n in range(2):
            k = goes(t, n / 2, 2)
            puffs.append(Thing("puff", 0.487 + side * (0.24 + 0.24 * k), 0.24 - 0.17 * k, 0.095 * pops(k) * (0.6 + 0.6 * k), -side * 12))
    return Look(p, back=puffs, front=front, angry=0.82 + 0.18 * boil)


def wow(t: float) -> Look:
    up = track(t, (0.0, 0.0), (0.18, -0.7), (0.42, 1.15), (0.6, 0.95), (2.25, 1.0), (2.75, 0.0))
    s = wave(t, 9) * max(up, 0) * 0.5
    p = Pose(eyes="wide", mouth="open", smile=0.55 + 0.45 * max(up, 0), rise=0.055 * up, drop=0.03 * max(-up, 0), hop=0.03 * bump(t, 0.2, 0.62), x=0.003 * s, pupil=(0, 0), face=(0, -0.012 * up), left=Limb("half", "up", max(up, 0) * 0.96, lift=3 * s), right=Limb("half", "up", max(up, 0) * 0.96, lift=-3 * s))
    much = max(up, 0)
    return Look(p, back=[Thing("bang", 0.93 + 0.004 * s, 0.10, 0.15 * much, 14), Thing("bang", 0.055 - 0.004 * s, 0.10, 0.15 * much, -14)])


def think(t: float) -> Look:
    s, tap = wave(t), max(wave(t, 4), 0) * ease(t, 0.5, 0.9) * (1 - ease(t, 2.0, 2.4))
    arm = Limb("down", "over", 1, lift=14 + 2 * s, bend=25 - 14 * tap, curl=38, stretch=-0.2, reach=(-0.055, 0.037))
    p = Pose(lean=-5 + 2.5 * s, tip=-0.012 + 0.012 * wave(t, 1, 0.25), rise=0.02, gaze=(-0.03 + 0.006 * s, -0.04), face=(-0.014, -0.012), right=arm, **eyes(t, (0, "open"), blinks=(1.75,)))
    marks = [Thing("question", 0.80 + 0.012 * s, 0.13 - 0.02 * wave(t, 1, 0.3), 0.165, 14 + 7 * s), Thing("question", 1.02 - 0.012 * s, 0.34 + 0.018 * wave(t, 1, 0.8), 0.095, 24 - 9 * s)]
    return Look(p, back=marks)


def idea(t: float) -> Look:
    on = track(t, (0.0, 0.0), (0.25, 0.0), (0.45, 1.18), (0.6, 0.95), (0.72, 1.0), (2.4, 1.0), (2.65, 0.0))
    face = eyes(t, (0, "open"), (0.38, "happy"), (2.5, "open"), half=0.1)
    p = Pose(right=Limb("down", "up", ease(t, 0.22, 0.5) - ease(t, 2.36, 2.72), lift=3 * wave(t, 3)), mouth="open", smile=min(max(on, 0), 1), cheeks=min(max(on, 0), 1), gaze=(0, -0.03 * (1 - min(on, 1))), lean=-3 * min(on, 1), **total(jump(t, 0.42, 0.05, crouch=0.03, takes=0.4), {"rise": 0.012 * wave(t, 2)}), **face)
    x, y = 0.487, -0.035 - 0.012 * wave(t, 2) - p.hop
    return Look(p, back=[Thing("rays", x, y - 0.045, 0.30 * max(on, 0) * (0.94 + 0.07 * wave(t, 4)))], front=[Thing("bulb", x, y, 0.155 * max(on, 0.0), 5 * wave(t))])


def shrug(t: float) -> Look:
    up = track(t, (0.15, 0.0), (0.55, 1.08), (0.72, 1.0), (1.85, 1.0), (2.3, 0.0))
    arm = lambda side: Limb("down", "half", max(up, 0), lift=8 * up + 2 * side * wave(t, 2), curl=-22 * up)  # noqa: E731
    p = Pose(left=arm(-1), right=arm(1), lean=7 * up, tip=0.02 * track(t, (0.25, 0.0), (0.7, 1.0), (1.95, 1.0), (2.45, 0.0)), rise=0.012 * wave(t) - 0.03 * up, face=(0.008 * up, -0.008 * up), gaze=(0, -0.016 * up), smile=0.9, **eyes(t, (0, "open"), blinks=(1.25,)))
    return Look(p, back=[Thing("question", 0.66, 0.02 - 0.012 * wave(t, 2), 0.13 * max(up, 0), 12)])


def shy(t: float) -> Look:
    peek = track(t, (0.5, 0.0), (0.9, 1.0), (1.75, 1.0), (1.95, 0.0))
    late = track(t, (0.6, 0.0), (1.05, 1.0), (1.8, 1.0), (2.1, 0.0))
    duck = bump(t, 1.8, 2.45)
    p = replace(STILLS["shy"], left=Limb("over", lift=2 * duck, curl=5 * duck), right=Limb("over", lift=2 * duck - 21 * peek, bend=-12 * late, curl=5 * duck - 12 * late, reach=(0.012 * late, 0)), eyes="open", lids=(1.0, 1 - ease(peek, 0.1, 0.8)), lean=-3 * peek, tip=-0.012 * late, rise=0.015 * peek - 0.05 * duck, drop=0.016 * duck, cheeks=0.0)
    return Look(p)


def sleep(t: float) -> Look:
    b = wave(t)
    p = replace(STILLS["sleep"], night=0.55, rise=0.035 * b, tip=0.014 * wave(t, 1, 0.3), smile=0.55 + 0.35 * b, cheeks=0.7)
    air = []
    for n in range(3):
        k = goes(t, n / 3)
        air.append(Thing("zed", 0.66 + 0.30 * k + 0.02 * math.sin(6 * k), 0.36 - 0.42 * k, (0.05 + 0.075 * k) * pops(k), 14 * math.sin(5 * k)))
    return Look(p, front=air)


def cool(t: float) -> Look:
    s = wave(t, 2)
    p = Pose(eyes="none", smile=0.0, lean=5 * s, tip=0.02 * wave(t, 2, 0.1), x=0.008 * s, rise=0.02 * abs(s) - 0.012, face=(0.006 * s, 0), left=Limb("down", lift=3 * s), right=Limb("half", lift=5 * wave(t, 2, 0.1), curl=8), inner_left=Limb(reach=(-0.008 * s, 0)), inner_right=Limb(reach=(-0.008 * s, -0.03 * max(-s, 0))))
    x, y = head(p, 0.487 + 0.006 * s, 0.505)
    shine = goes(t, 0.0)
    gx, gy = head(p, 0.70, 0.43)
    return Look(p, front=[Thing("glasses", x, y, 0.285, 0.85 * p.lean), Thing("smirk", *head(p, 0.50, 0.625), 0.075, p.lean), Thing("spark", gx, gy, 0.13 * bump(shine, 0.12, 0.5), 90 * shine)])


def moon(t: float) -> Look:
    b, f = wave(t), wave(t, 9)
    foot = lambda n: Limb("trail", bend=7 * wave(t, 2, 0.15 * n), curl=16 * wave(t, 2, 0.15 * n + 0.12))  # noqa: E731
    p = Pose(eyes="happy", mouth="open", smile=1, cheeks=1, hop=0.05 + 0.014 * b, lean=6 + 1.5 * wave(t, 2), tip=-0.02 + 0.006 * wave(t, 2), rise=0.045, left=foot(0), inner_left=foot(1), inner_right=foot(2), right=Limb("up", lift=-4, stretch=0.06))
    x, y = hand(p, "right")
    rx, ry = x + 0.045, y - 0.265
    streaks = [Thing("star", (0.02, 1.02, 0.16, 0.84)[n], -0.16 + 1.12 * goes(t, n / 4 + 0.1, 2), 0.055 * pops(goes(t, n / 4 + 0.1, 2))) for n in range(4)]
    flame = Thing("flame", rx - 0.035, ry + 0.225 + 0.008 * f, 0.105 * (1 + 0.14 * f), 10)
    return Look(p, back=[*streaks, flame, Thing("rocket", rx, ry, 0.215, 10 + 1.2 * f)])


def up(t: float) -> Look:
    k = ease(t, 0.1, 1.0)
    p = replace(dance(t), x=0.0)
    size = 0.66 * (1 - ease(t, 2.55, 2.8))
    return Look(p, back=[Thing("up", 0.50, 0.30 - 0.012 * wave(t, 2), size, 0, upto=max(k, 0.03))])


def down(t: float) -> Look:
    k, falls = ease(t, 0.1, 1.0), ease(t, 0.5, 1.0) * (1 - ease(t, 2.35, 2.75))
    p = Pose(pale=0.75 * falls, eyes="wide", lids=0, pupil=(0.012 * falls, 0.02 * falls), rise=-0.05 * falls + 0.006 * wave(t, 8) * falls, drop=0.02 * falls, mouth="small", smile=0.4 + 0.6 * falls, left=Limb("down", "half", 0.9 * falls, lift=2 * wave(t, 8)), right=Limb("down", "half", 0.9 * falls, lift=-2 * wave(t, 8)), lean=2 * wave(t))
    return Look(p, back=[Thing("down", 0.50, 0.27, 0.66 * (1 - ease(t, 2.55, 2.8)), 0, upto=max(k, 0.03))], front=[Thing("drop", *head(p, 0.76, 0.36 + 0.07 * goes(t, 0, 2)), 0.05 * pops(goes(t, 0, 2)) * falls)])


def lock(t: float) -> Look:
    shut = ease(t, 0.35, 0.55) * (1 - ease(t, 2.4, 2.7))
    click = bump(t, 0.45, 0.85)
    p = Pose(right=Limb("up", lift=2 * wave(t) - 5 * click), rise=0.012 * wave(t, 2) - 0.03 * click, lean=-3, tip=0.01 * wave(t, 1, 0.2), smile=1, cheeks=shut, **eyes(t, (0, "open"), (0.45, "happy"), (2.45, "open"), half=0.11))
    x, y = hand(p, "right")
    return Look(p, front=[Thing("lock", x + 0.005, y - 0.13, 0.165 * (1 + 0.1 * click), 5 * wave(t, 1, 0.1), upto=shut)])


def money(t: float) -> Look:
    p = replace(dance(t), eyes="happy")
    coins = tuple(Prop(0, x, -0.13 + 1.03 * goes(t, n), turn=40 * n, size=0.80 * pops(goes(t, n)), flip=360 * goes(t, n) * 2 + 90 * n) for x, n in ((0.09, 0.0), (0.93, 0.18), (0.27, 0.40), (0.74, 0.58), (0.04, 0.72), (0.98, 0.86)))
    return Look(p, back=[Thing("coin", c.x, c.y, 0.083 * c.size, c.turn, math.cos(math.radians(c.flip))) for c in coins])


def juggle(t: float) -> Look:
    s = wave(t, 1.5) if t < SECONDS else 0
    beat = goes(t, 0, 3)
    side = 1 if int(t / SECONDS * 6) % 2 else -1
    work = math.sin(2 * math.pi * 3 * t / SECONDS)
    p = Pose(left=Limb("half", lift=9 * work), right=Limb("half", lift=-9 * work), gaze=(0.022 * wave(t, 3, 0.1), -0.04), face=(0.006 * work, -0.012), rise=0.012 * abs(s) - 0.01, lean=2.5 * wave(t, 3), mouth="open", smile=1, cheeks=0.8, tip=0.012 * wave(t, 3, 0.12), inner_left=Limb(reach=(0, -0.015 * (beat < 0.5))), inner_right=Limb(reach=(0, -0.015 * (side > 0))))
    lx, ly = hand(p, "left")
    rx, ry = hand(p, "right")
    air, behind = [], []
    for n in range(3):
        k = goes(t, n / 3)
        if k < 0.62:  # High over the head to the other hand, and low behind it back.
            q = k / 0.62
            x, y = lx + (rx - lx) * q, ly + (ry - ly) * q - 0.09 - 0.62 * 4 * q * (1 - q) * 0.92
        else:
            q = (k - 0.62) / 0.38
            x, y = rx + (lx - rx) * q, ry + (ly - ry) * q - 0.09 - 0.10 * 4 * q * (1 - q)
        (air if k < 0.66 or k > 0.96 else behind).append(Thing("coin", x, y, 0.09, 300 * k, math.cos(2 * math.pi * 2 * k)))
    return Look(p, back=behind, front=air)


def search(t: float) -> Look:
    s = wave(t)
    p = replace(STILLS["check"], lean=6 * s, gaze=(0.012 * s, 0.004 * wave(t, 2)), face=(0.012 * s, 0), tip=-0.014 * wave(t, 1, 0.2), rise=0.018 * wave(t, 2), right=Limb("glass", lift=5 * wave(t, 1, 0.12), reach=(0.022 * s, -0.012 * wave(t, 2))), glass=Prop(turn=6 * wave(t, 1, 0.15)), smile=0.9)
    return Look(p)


def deal(t: float) -> Look:
    k = goes(t, 0) * (1 / 0.72)
    writes = min(k, 1.0)
    p = replace(STILLS["sign"], right=Limb("pen", lift=3 * wave(t, 8) * (k < 1), bend=5 * wave(t, 6, 0.1) * (k < 1), reach=(-0.03 + 0.055 * writes - 0.055 * ease(k, 1.05, 1.36), -0.01 * wave(t, 8) * (k < 1))), pen=Prop(turn=8 * wave(t, 8) * (k < 1)), lean=1.5 * wave(t), rise=0.01 * wave(t, 2), eyes="half" if k < 1 else "happy", smile=1, cheeks=ease(k, 1.0, 1.1) * (1 - ease(k, 1.28, 1.38)), mouth="open" if k >= 1 else "small")
    return Look(p, front=[Thing("line", 0.80, 0.905, 0.21 * (1 - ease(k, 1.25, 1.38)), -4, upto=writes)])


def wait(t: float) -> Look:
    turn = 180 * ease(t, 2.0, 2.65)
    s = wave(t)
    p = Pose(right=Limb("up", lift=1.5 * s), gaze=(0.036, -0.03), face=(0.012, -0.004), lean=-2 + 2 * s, tip=0.012 * wave(t, 1, 0.25), rise=0.012 * wave(t, 2), smile=0.7, inner_left=Limb(reach=(0, -0.03 * max(wave(t, 5), 0) * (t < 1.7))), **eyes(t, (0, "open"), blinks=(1.2, 2.45)))
    x, y = hand(p, "right")
    return Look(p, front=[Thing("hourglass", x + 0.01, y - 0.155 - 0.02 * bump(t, 2.0, 2.7), 0.175, turn)])


def dizzy(t: float) -> Look:
    a = 2 * math.pi * 2 * t / SECONDS
    p = Pose(eyes="wide", pupil=(0.013 * math.cos(2 * a), 0.022 * math.sin(2 * a)), lean=7 * math.sin(a), tip=0.03 * math.sin(a - 0.8), rise=0.02 * math.cos(a) - 0.03, x=0.012 * math.sin(a), face=(0.012 * math.sin(a), -0.01 * math.cos(a)), mouth="small", smile=1, cheeks=0.8, left=Limb("down", "half", 0.6, lift=7 * math.sin(a - 0.5), curl=12), right=Limb("down", "half", 0.6, lift=-7 * math.sin(a - 0.5), curl=12))
    x, y = head(p, 0.487, 0.20)
    stars = [(math.sin(b), Thing("star", x + 0.31 * math.cos(b), y + 0.075 * math.sin(b), 0.072 * (1 + 0.22 * math.sin(b)), 40 * math.sin(b))) for b in (a + 2 * math.pi * n / 4 for n in range(4))]
    return Look(p, back=[s for deep, s in stars if deep < 0], front=[s for deep, s in stars if deep >= 0])


def coffee(t: float) -> Look:
    sip = track(t, (0.35, 0.0), (0.8, 1.0), (1.45, 1.0), (1.95, 0.0))
    face = eyes(t, (0, "open"), (0.5, "happy"), (2.45, "open"), half=0.12)
    p = Pose(right=Limb("half", lift=6 * sip, curl=6 * sip, reach=(-0.2 * sip, 0.09 * sip)), lean=2.5 * sip, rise=0.014 * wave(t), face=(0.01 * sip, -0.01 * sip), tip=0.01 * wave(t, 1, 0.2), smile=1 - 0.4 * sip, cheeks=ease(t, 0.6, 1.0) * (1 - ease(t, 2.2, 2.6)), **face)
    x, y = hand(p, "right")
    mx, my = x - 0.03 - 0.03 * sip, y - 0.075 + 0.045 * sip
    steam = [Thing("steam", mx - 0.015 + 0.006 * wave(t, 2), my - 0.175 - 0.012 * wave(t, 1), 0.075 * (0.9 + 0.1 * wave(t, 2)) * (1 - ease(sip, 0.2, 0.7)), 4 * wave(t, 2))]
    return Look(p, front=[*steam, Thing("mug", mx, my, 0.125, -24 * sip)])


def gem(t: float) -> Look:
    b = abs(wave(t, 1))
    p = replace(STILLS["happy"], eyes="happy", left=Limb("up", lift=6 + 2 * b, curl=16), right=Limb("up", lift=6 + 2 * b, curl=16), rise=0.03 * b, drop=0.01 * (1 - b), lean=2.5 * wave(t), tip=0.01 * wave(t, 1, 0.2))
    x, y = 0.487 + 0.0045 * p.lean, 0.02 - 0.05 * b
    sparks = [Thing("spark", x + dx, y + dy, 0.085 * bump(goes(t, n / 4), 0.0, 0.45), 90 * goes(t, n / 4)) for n, (dx, dy) in enumerate(((-0.27, -0.12), (0.27, -0.05), (0.13, -0.20), (-0.22, 0.10)))]
    return Look(p, front=[Thing("gem", x, y, 0.215, 1.5 * p.lean), *sparks])


def thanks(t: float) -> Look:
    s = wave(t)
    p = Pose(eyes="happy", mouth="small", smile=1, cheeks=1, lean=-4 + 3 * s, tip=0.012 * wave(t, 1, 0.25), rise=0.016 * wave(t, 2), right=Limb("half", lift=4 * wave(t, 1, 0.1), curl=6))
    x, y = hand(p, "right")
    k = goes(t, 0.0)
    return Look(p, back=[Thing("heart", 0.66 + 0.02 * math.sin(6 * k), 0.12 - 0.16 * k, 0.06 * pops(k), 10)], front=[Thing("flower", x + 0.01, y - 0.10, 0.185, 8 + 7 * wave(t, 1, 0.2))])


def peek(t: float) -> Look:
    up_ = track(t, (0.0, 0.0), (0.4, 1.06), (0.55, 1.0), (2.35, 1.0), (2.75, 0.0))
    side = track(t, (0.65, 0.0), (0.85, -1.0), (1.3, -1.0), (1.5, 1.0), (1.95, 1.0), (2.15, 0.0))
    p = Pose(hop=-0.40 + 0.30 * up_, gaze=(0.036 * side, 0.0), face=(0.012 * side, 0), lean=2.5 * side, tip=0.012 * side, **eyes(t, (0, "open"), blinks=(1.4,), half=0.1))
    return Look(p, floor=0.72)


def salute(t: float) -> Look:
    there = track(t, (0.15, 0.0), (0.5, 1.06), (0.62, 1.0), (2.05, 1.0), (2.5, 0.0))
    way = min(max(there, 0), 1)
    face = eyes(t, (0, "open"), (0.4, "happy"), (2.3, "open"), half=0.11)
    arm = Limb("down", "over", there, lift=-38 * way, curl=45 * way + 4 * swing(t, 0.55, 1.1, 2), stretch=0.1 * way, reach=(0.02 * way, -0.04 * way)) if way > 0 else Limb()
    return Look(Pose(rise=0.03 * way + 0.006 * wave(t, 2), lean=-3 * way, tip=0.012 * way, right=arm, smile=1, cheeks=way, **face))


def music(t: float) -> Look:
    p = replace(dance(t), left=Limb("half", lift=8 * wave(t, 2, 0.1)), right=Limb("half", lift=-8 * wave(t, 2, 0.1)), mouth="small")
    notes = []
    for n, (x, side) in enumerate(((0.06, -1), (0.92, 1), (0.24, -1), (0.78, 1))):
        k = goes(t, n / 4)
        notes.append(Thing("note", x + side * 0.03 * math.sin(6 * k), 0.36 - 0.42 * k, 0.095 * pops(k), 14 * math.sin(6 * k + n)))
    return Look(p, back=notes)


#: In the order of the packs. Telegram shows custom emoji eight in a row, so each eight belong together.
MOODS: dict[str, Mood] = {
    # glad
    "hello": Mood(hello, ("👋", "😊"), "hello hi bye wave", 0.25),
    "love": Mood(love, ("😍", "❤️", "🥰"), "love heart like", 0.62),
    "laugh": Mood(laugh, ("😂", "🤣", "😆"), "laugh lol haha", 1.0),
    "party": Mood(party, ("🥳", "🎉"), "party congrats birthday", 0.35),
    "thanks": Mood(thanks, ("💐", "🌸", "🙏"), "thanks flower for you", 0.6),
    "cool": Mood(cool, ("😎",), "cool boss style", 1.9),
    "salute": Mood(salute, ("🫡",), "salute yes sir on it", 1.2),
    "yes": Mood(yes, ("👍", "✅", "👌"), "yes ok done agree", 1.4),
    # asking
    "no": Mood(no, ("👎", "❌", "🙅"), "no nope wrong", 0.0),
    "shrug": Mood(shrug, ("🤷",), "shrug dunno whatever", 1.1),
    "think": Mood(think, ("🤔", "❓"), "think hmm question", 0.6),
    "idea": Mood(idea, ("💡",), "idea got it eureka", 1.2),
    "wow": Mood(wow, ("😱", "😮", "❗️"), "wow omg shock", 1.1),
    "peek": Mood(peek, ("👀",), "eyes look watching", 1.0),
    "shy": Mood(shy, ("🙈", "🫣"), "shy peek secret", 1.4),
    "search": Mood(search, ("🔍", "🧐"), "search check research", 0.0),
    # tired or upset
    "sleep": Mood(sleep, ("😴", "💤"), "sleep night zzz", 0.9),
    "coffee": Mood(coffee, ("☕️",), "coffee morning gm", 0.1),
    "music": Mood(music, ("🎵", "🎶"), "music dance vibe", 0.4),
    "wait": Mood(wait, ("⏳",), "wait patience soon", 0.6),
    "dizzy": Mood(dizzy, ("😵‍💫", "🤯"), "dizzy stars tired", 0.5),
    "sad": Mood(sad, ("😞", "🌧"), "sad rain down", 0.7),
    "cry": Mood(cry, ("😭", "😢"), "cry tears", 0.5),
    "angry": Mood(angry, ("😡", "🤬"), "angry mad rage", 0.35),
    # the market
    "up": Mood(up, ("📈", "🟢"), "up pump green profit", 1.4),
    "down": Mood(down, ("📉", "🔴"), "down dump red loss", 1.6),
    "moon": Mood(moon, ("🚀", "🌙"), "moon rocket launch", 0.7),
    "money": Mood(money, ("🤑", "💰"), "money rich coins", 0.35),
    "gem": Mood(gem, ("💎", "🙌"), "diamond hands hodl gem", 0.6),
    "juggle": Mood(juggle, ("🪙", "🤹"), "coins juggle diversify", 0.5),
    "deal": Mood(deal, ("✍️", "🤝"), "deal sign contract", 1.2),
    "lock": Mood(lock, ("🔒", "🔐"), "lock safe secure", 1.2),
}
