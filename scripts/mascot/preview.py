"""See a film before it is made: py -3 scripts/mascot/preview.py <mood> [--out <folder>] [--slow] [--side 360]

<mood>.webp       the film (--slow: also <mood>-slow.webp, four times slower)
<mood>-sheet.png  16 pictures of it with their numbers, on the light and on the dark page
<mood>-zoom.png   the six pictures with the biggest change before them, enlarged, with the one before and the difference
Prints what is wrong with it.
"""

from __future__ import annotations

import argparse
import tempfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from cut import save_film
from rig import FPS, film, puppet

LIGHT, DARK = "#F8FAFD", "#070E1B"
JUMP = 20.0  # mean change of a picture from one to the next, of 255; a hop of 0.085 makes about 16


def draw(mood: str, t: float) -> Image.Image:
    return puppet().picture(film(mood).pose(t))


def on(img: Image.Image, colour: str, side: int) -> Image.Image:
    page = Image.new("RGBA", img.size, colour)
    page.alpha_composite(img)
    return page.convert("RGB").resize((side, side), Image.LANCZOS)


def loose(img: Image.Image) -> int:
    """How many places are not grown on to the biggest piece, at 128 px, leaving out what is big enough to be a coin."""
    solid = Image.fromarray((np.asarray(img.resize((128, 128), Image.BOX))[..., 3] > 20).astype(np.uint8) * 255)
    left, pieces = np.asarray(solid).copy(), []
    while left.any():
        seed = np.zeros_like(left)
        seed[tuple(np.argwhere(left)[len(np.argwhere(left)) // 2])] = 255
        while True:
            more = np.minimum(np.asarray(Image.fromarray(seed).filter(ImageFilter.MaxFilter(3))), left)
            if (more == seed).all():
                break
            seed = more
        pieces.append(int((seed > 0).sum()))
        left[seed > 0] = 0
    return sum(p for p in pieces if p < 40)


def main() -> None:
    ask = argparse.ArgumentParser()
    ask.add_argument("mood")
    ask.add_argument("--out", type=Path, default=Path(tempfile.gettempdir()) / "mascot")
    ask.add_argument("--slow", action="store_true")
    ask.add_argument("--side", type=int, default=360)
    args = ask.parse_args()
    mood, out = args.mood, args.out
    out.mkdir(parents=True, exist_ok=True)
    f = film(mood)
    count = round(FPS * f.SECONDS) + 1
    times = [i / FPS for i in range(count - 1)] + [f.SECONDS]
    with ProcessPoolExecutor(4) as pool:
        big = list(pool.map(draw, [mood] * count, times, chunksize=4))
    shown = big[:-1] if f.LOOP else big

    path = out / f"{mood}.webp"
    small = [p.resize((args.side, args.side), Image.LANCZOS) for p in shown]
    save_film(small, path, 0 if f.LOOP else 1)
    if args.slow:
        small[0].save(out / f"{mood}-slow.webp", save_all=True, append_images=small[1:], duration=round(4000 / FPS), loop=0, quality=80, method=2)

    picks = np.unique(np.linspace(0, len(shown) - 1, 16).round().astype(int))
    side = 240
    sheet = Image.new("RGB", (8 * side, 4 * side), LIGHT)
    pen = ImageDraw.Draw(sheet)
    for n, i in enumerate(picks):
        for page, colour in enumerate((LIGHT, DARK)):
            at = (n % 8 * side, (n // 8 + 2 * page) * side)
            sheet.paste(on(big[i], colour, side), at)
            pen.text((at[0] + 6, at[1] + 4), f"{i}  {i / FPS:.2f}s", fill="#777777")
    sheet.save(out / f"{mood}-sheet.png")

    flat = [np.asarray(on(p, LIGHT, 256)).astype(np.float32) for p in big]
    change = np.array([np.abs(b - a).mean() for a, b in zip(flat, flat[1:], strict=False)])
    side = 420
    zoom = Image.new("RGB", (6 * side, 3 * side), LIGHT)
    pen = ImageDraw.Draw(zoom)
    for n, i in enumerate(sorted(np.argsort(change)[-6:])):
        a, b = on(big[i], LIGHT, 840), on(big[i + 1], LIGHT, 840)
        gap = np.abs(np.asarray(a).astype(int) - np.asarray(b).astype(int)).max(axis=2)
        ys, xs = np.nonzero(gap > 40)
        x, y = (int(np.clip(np.median(v) - side / 2, 0, 840 - side)) if len(v) else side // 2 for v in (xs, ys))
        for row, img in enumerate((a, b, Image.fromarray((255 - np.clip(gap * 2, 0, 255)).astype(np.uint8)).convert("RGB"))):
            zoom.paste(img.crop((x, y, x + side, y + side)), (n * side, row * side))
        pen.text((n * side + 6, 4), f"{i} -> {i + 1}: {change[i]:.1f}", fill="#777777")
    zoom.save(out / f"{mood}-zoom.png")

    wrong = []
    ends = float(np.abs(flat[0] - flat[-1]).max())
    if f.LOOP and ends > 2:
        wrong.append(f"doesn't close: the last picture differs from the first by up to {ends:.0f} of 255")
    for i, c in enumerate(change):
        around = [change[j] for j in (i - 1, i + 1) if 0 <= j < len(change)]
        if c > JUMP or (c > 4 and c > 3.5 * max(around)):
            wrong.append(f"jump {i} -> {i + 1} ({i / FPS:.2f}s): {c:.1f}, beside it {max(around):.1f}")
    for i, p in enumerate(big):
        alpha = np.asarray(p)[..., 3]
        if max(alpha[0].max(), alpha[-1].max(), alpha[:, 0].max(), alpha[:, -1].max()) > 8:
            wrong.append(f"cut by the edge: {i} ({i / FPS:.2f}s)")
        if specks := loose(p):
            wrong.append(f"loose specks: {i} ({i / FPS:.2f}s), {specks} places")
    print(f"{mood}: {len(shown)} pictures, {f.SECONDS} s, {'goes round' if f.LOOP else 'once'}, {path.stat().st_size / 1024:.0f} KB at {args.side} px")
    print(f"change from picture to picture: middle {np.median(change):.1f}, most {change.max():.1f} (limit {JUMP})")
    print("\n".join(wrong) if wrong else "checks: all right")


if __name__ == "__main__":
    main()
