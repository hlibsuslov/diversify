"""The mascot over a password field: one sheet of pictures the panel walks along, forwards and backwards.

    py -3 scripts/mascot/cover.py [--out <folder>] [--check <folder>]

<out>/cover.webp             the pictures, SIDE px each, COLUMNS to a row
<out>/mascot-cover-sheet.ts  which pictures make up each way
--check                      also check.png (each way on the light and on the dark page), and what is wrong with it

Not a film: what happens next is up to the owner. There are six places it can stay in (PLACES) and ways between them (WAYS). A way is a function
from the time to a `Pose`; at its two ends it is exactly the two places, so ways meet without a jump and can be turned round half way.
"""

from __future__ import annotations

import argparse
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from cut import PUBLIC
from rig import STILLS, Limb, Pose, bump, ease, puppet, replace, track

SIDE = 288  # shown at 136 px, two pixels to one
COLUMNS = 8
FPS = 24
QUALITY, ALPHA_QUALITY = 66, 75
FIELD = (0.0, 0.03)  # The gaze at the field under it.

SHY = Limb("over", lift=1, curl=3)
#: Where it can stay. `kind`: it wasn't that; it looks at you, its head on one side.
PLACES: dict[str, Pose] = {
    "asleep": STILLS["sleep"],
    "awake": Pose(gaze=FIELD),
    "covered": Pose(left=SHY, right=SHY, lids=1.0, rise=-0.02, drop=0.01),
    "peek": Pose(left=SHY, right=Limb("over", lift=-23, bend=-11, curl=-11), lids=(1.0, 0.0), gaze=(-0.018, 0.0), rise=-0.005, drop=0.004, lean=-3, tip=-0.012),
    "kind": Pose(lean=4, tip=0.01, face=(0.008, 0.0)),
    "opened": STILLS["happy"],
}


def wake(t: float) -> Pose:
    """0.46 s. Presses down for a moment, the head rises too far, the peak after it; the eyes open when it is half up."""
    up = ease(t, 0.05, 0.34)
    feet = ease(t, 0.08, 0.4)
    stands = Limb("flat", "down", feet)
    return Pose(
        low=1 - up,
        night=1 - ease(t, 0.06, 0.32),
        rise=-0.035 * bump(t, 0, 0.13) + 0.045 * bump(t, 0.2, 0.46),
        tip=-0.02 * bump(t, 0.08, 0.3) + 0.012 * bump(t, 0.28, 0.46),
        eyes="asleep" if t < 0.17 else "open",
        lids=track(t, (0.06, 0.0), (0.16, 1.0), (0.19, 1.0), (0.32, 0.0)),
        gaze=(0.0, FIELD[1] * ease(t, 0.26, 0.42)),
        left=stands,
        inner_left=stands,
        inner_right=stands,
        right=stands,
    )


def cover(t: float) -> Pose:
    """0.42 s. A small crouch, the arms swing out and up round the head, the right one a little later; they land, press, and the head dips."""

    def arm(late: float) -> Limb:
        t0 = t - late
        k = ease(t0, 0.03, 0.29)
        air = bump(t0, 0.05, 0.31)
        press = bump(t0, 0.25, 0.42 - late)
        return Limb("down", "over", k, lift=k + 2.5 * press, curl=3 * k - 14 * air + 5 * press, bend=-5 * air)

    dip = track(t, (0.24, 0.0), (0.33, 1.6), (0.417, 1.0))
    return Pose(
        left=arm(0.0),
        right=arm(0.03),
        eyes="open" if t < 0.27 else "none",  # The shut lids are wider than the arm that is still landing.
        lids=ease(t, 0.12, 0.25),
        gaze=(0.0, FIELD[1] * (1 - ease(t, 0.12, 0.3))),
        rise=-0.03 * bump(t, 0, 0.14) + 0.03 * bump(t, 0.1, 0.28) - 0.02 * dip,
        drop=0.012 * bump(t, 0, 0.14) + 0.01 * dip,
        tip=0.008 * bump(t, 0.3, 0.417),
    )


def peek(t: float) -> Pose:
    """0.33 s. The right arm gives way, its end after its root, and one eye looks at you from under it."""
    gone, end = ease(t, 0.02, 0.27), ease(t, 0.06, 0.32)
    a, b = PLACES["covered"], PLACES["peek"]
    return Pose(
        left=replace(SHY, lift=1 + 2 * bump(t, 0, 0.2)),
        right=Limb("over", lift=1 - 24 * gone, bend=-11 * end, curl=3 - 14 * end),
        lids=(1.0, 1 - ease(t, 0.12, 0.29)),
        gaze=(-0.018 * gone, 0.0),
        rise=a.rise + (b.rise - a.rise) * gone,
        drop=a.drop + (b.drop - a.drop) * gone,
        lean=-3 * gone,
        tip=-0.012 * end,
    )


def shake(t: float) -> Pose:
    """0.58 s. No: left, right, a little left; then the head goes over to one side and it looks at you."""

    def turn(t: float) -> float:
        return track(t, (0, 0.0), (0.11, -1.0), (0.25, 0.9), (0.38, -0.5), (0.5, 0.0))

    side = ease(t, 0.36, 0.56)
    now, late = turn(t), turn(t - 0.035)
    return Pose(
        face=(0.026 * now + 0.008 * side, 0.0),
        x=0.014 * now,
        lean=2.4 * now + 4 * side,
        tip=-0.02 * (now - late) + 0.01 * ease(t, 0.42, 0.58),
        gaze=(0.0, FIELD[1] * (1 - ease(t, 0.3, 0.5))),
        lids=0.75 * bump(t, 0.02, 0.2) + 0.9 * bump(t, 0.3, 0.44),
    )


def again(t: float) -> Pose:
    """0.17 s. Upright, back to the field."""
    k = ease(t, 0, 0.167)
    a = PLACES["kind"]
    return Pose(lean=a.lean * (1 - k), tip=a.tip * (1 - k), face=(a.face[0] * (1 - k), 0.0), gaze=(0.0, FIELD[1] * k))


def found(t: float) -> Pose:
    """0.67 s. Ducks behind its arms, leaps, the arms fly open; lands with a crouch, arms and peak after it."""
    air = min(max((t - 0.13) / 0.29, 0.0), 1.0)
    hop = 0.075 * 4 * air * (1 - air)
    low = track(t, (0, 0.0), (0.1, 1.0), (0.17, 0.0), (0.4, 0.0), (0.49, 0.8), (0.6, -0.15), (0.667, 0.0))
    fly = ease(t, 0.09, 0.3)
    drag = track(t, (0.1, 0.0), (0.22, -0.6), (0.4, 0.9), (0.52, -0.7), (0.667, 0.0))
    a = PLACES["covered"]
    rest = 1 - ease(t, 0, 0.13)
    arm = Limb("over", "up", fly, lift=(1 - fly) + 5 * drag, curl=3 * (1 - fly) + 9 * drag)
    leg = Limb("down", "trail", 0.5 * bump(t, 0.13, 0.42))
    return Pose(
        left=arm,
        right=arm,
        inner_left=leg,
        inner_right=leg,
        hop=hop,
        rise=a.rise * rest - 0.07 * low + 0.035 * bump(t, 0.12, 0.28),
        drop=a.drop * rest + 0.03 * low,
        tip=0.008 * drag,
        eyes="none" if t < 0.13 else "happy",
        lids=1 - ease(t, 0.14, 0.24),
        mouth="open",
        smile=ease(t, 0.12, 0.26),
        cheeks=ease(t, 0.14, 0.32),
    )


#: from, to, the pictures from one to the other (both counted), can it also be walked from its end.
WAYS: tuple[tuple[str, str, Callable[[float], Pose], int, bool], ...] = (
    ("asleep", "awake", wake, 12, True),
    ("awake", "covered", cover, 11, True),
    ("covered", "peek", peek, 9, True),
    ("awake", "kind", shake, 15, False),
    ("kind", "awake", again, 5, False),
    ("covered", "opened", found, 17, False),
)


def pictures() -> tuple[list[Pose], list[list[int]]]:
    """Every picture once: the places first, then what lies between them."""
    poses, cells = list(PLACES.values()), []
    names = list(PLACES)
    for start, end, way, count, _ in WAYS:
        between = [way(i / FPS) for i in range(1, count - 1)]
        cells.append([names.index(start), *range(len(poses), len(poses) + len(between)), names.index(end)])
        poses += between
    return poses, cells


def draw(pose: Pose) -> Image.Image:
    return puppet().picture(pose, SIDE)


def table(cells: list[list[int]], count: int) -> str:
    rows = "\n".join(
        f'  {{ from: "{start}", to: "{end}", back: {str(back).lower()}, cells: {row} }},'
        for (start, end, _, _, back), row in zip(WAYS, cells, strict=True)
    )
    places = "\n".join(f"  {name}: {i}," for i, name in enumerate(PLACES))
    return f"""/** Made by scripts/mascot/cover.py together with cover.webp; don't edit. */
export const SHEET = {{ side: {SIDE}, columns: {COLUMNS}, count: {count}, fps: {FPS} }} as const;

/** Where the mascot can stay, and the picture of it. */
export const PLACES = {{
{places}
}} as const;
export type Place = keyof typeof PLACES;

/** The ways between them, picture by picture. `back`: it may also be walked from its end. */
export const WAYS: readonly {{ from: Place; to: Place; back: boolean; cells: readonly number[] }}[] = [
{rows}
];
"""


def check(images: list[Image.Image], cells: list[list[int]], out: Path) -> None:
    side = 200
    strip = Image.new("RGB", (max(map(len, cells)) * side, 2 * len(cells) * side))
    pen = ImageDraw.Draw(strip)
    for r, row in enumerate(cells):
        flat = []
        for page, colour in enumerate(("#F8FAFD", "#070E1B")):
            strip.paste(colour, (0, (2 * r + page) * side, strip.width, (2 * r + page + 1) * side))
            for n, i in enumerate(row):
                on = Image.new("RGBA", (SIDE, SIDE), colour)
                on.alpha_composite(images[i])
                strip.paste(on.convert("RGB").resize((side, side), Image.LANCZOS), (n * side, (2 * r + page) * side))
                pen.text((n * side + 5, (2 * r + page) * side + 3), str(i), fill="#777777")
                if page == 0:
                    flat.append(np.asarray(on.convert("RGB")).astype(np.float32))
        change = [float(np.abs(b - a).mean()) for a, b in zip(flat, flat[1:], strict=False)]
        print(f"{WAYS[r][0]} > {WAYS[r][1]}: change", " ".join(f"{c:.1f}" for c in change))
    for i, img in enumerate(images):
        alpha = np.asarray(img)[..., 3]
        if max(alpha[0].max(), alpha[-1].max(), alpha[:, 0].max(), alpha[:, -1].max()) > 8:
            print(f"cut by the edge: {i}")
    out.mkdir(parents=True, exist_ok=True)
    strip.save(out / "check.png")


def main() -> None:
    ask = argparse.ArgumentParser()
    ask.add_argument("--out", type=Path, default=PUBLIC)
    ask.add_argument("--check", type=Path)
    args = ask.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    poses, cells = pictures()
    with ProcessPoolExecutor(4) as pool:
        images = list(pool.map(draw, poses, chunksize=4))
    sheet = Image.new("RGBA", (COLUMNS * SIDE, -(-len(images) // COLUMNS) * SIDE))
    for i, img in enumerate(images):
        sheet.paste(img, (i % COLUMNS * SIDE, i // COLUMNS * SIDE))
    path = args.out / "cover.webp"
    sheet.save(path, quality=QUALITY, alpha_quality=ALPHA_QUALITY, method=6)
    (args.out / "mascot-cover-sheet.ts").write_text(table(cells, len(images)), encoding="utf8", newline="\n")
    print(f"{len(images)} pictures, {sheet.width} x {sheet.height}, {path.stat().st_size / 1024:.0f} KB")
    if args.check:
        check(images, cells, args.check)


if __name__ == "__main__":
    main()
