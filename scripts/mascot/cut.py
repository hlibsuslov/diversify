"""Make the mascot's pictures for the panel and the README from the originals in raw/ (1024 px, not in git) and the films.

    py -3 scripts/mascot/cut.py [mood ...]     # without names, all of them
    py -3 scripts/mascot/cut.py --icons        # favicon.ico, apple-touch-icon.png

apps/web/public/mascot/<mood>.webp       stills the panel shows (PANEL)
apps/web/public/mascot/hello-once.webp   the greeting, played once
apps/web/public/mascot/loading.webp      the look, going round while the panel starts
docs/media/mascot/<mood>.webp            stills for the README and documents; <mood>-loop.webp, the same moving, <mood>-once.webp, moving
                                         and then still. A film is films/<mood>.py; a mood without a still of its own takes it from its film
Requires Pillow and numpy.
"""

from __future__ import annotations

import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from PIL import Image

from rig import FPS, film, frames, moods, still_picture

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
RAW = HERE / "raw"
PUBLIC = ROOT / "apps" / "web" / "public" / "mascot"
MEDIA = ROOT / "docs" / "media" / "mascot"

PANEL = ("rest", "hello", "sleep", "shy", "happy", "away", "wait")
PANEL_SIDE = 288  # shown at 136 px, two pixels to one; the films in docs, too
MEDIA_SIDE = 512


def still(mood: str) -> Image.Image:
    """The still without the faint dust around it; on a computer without raw/, the one that is in git."""
    if not (RAW / f"{mood}.png").exists():
        return Image.open(MEDIA / f"{mood}.webp").convert("RGBA")
    img = Image.open(RAW / f"{mood}.png").convert("RGBA")
    px = np.array(img)
    alpha = px[..., 3].astype(float)
    px[..., 3] = np.clip((alpha - 24) * 255 / (250 - 24), 0, 255).astype(np.uint8)
    px[px[..., 3] == 0] = 0
    return Image.fromarray(px, "RGBA")


def save_film(frames: list[Image.Image], path: Path, loop: int) -> None:
    # The panel shows it at half its size, and the first page waits for it: a third lighter, and no difference to be seen.
    quality, alpha = (25, 40) if path.parent == PUBLIC else (60, 70)
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=round(1000 / FPS), loop=loop, quality=quality, alpha_quality=alpha, method=4)


def make_film(mood: str, side: int, path: Path, loops: int) -> None:
    save_film(frames(mood, side), path, loops)


def icons() -> None:
    rest = still("rest")
    left, top, right, bottom = rest.getbbox()
    side = max(right - left, bottom - top)
    x, y = (left + right - side) // 2, bottom - side
    whole = rest.crop((x, y, x + side, y + side))  # Edge to edge: a tab gives it 16 px.
    sizes = [whole.resize((n, n), Image.LANCZOS) for n in (256, 16, 32, 48, 64, 128)]
    sizes[0].save(PUBLIC.parent / "favicon.ico", sizes=[i.size for i in sizes], append_images=sizes[1:])
    # The phone's home screen gives it a rounded tile: the big form on the panel's light page.
    tile = Image.new("RGBA", (180, 180), "#F8FAFD")
    tile.alpha_composite(rest.resize((196, 196), Image.LANCZOS), (0, 0), (8, 8, 188, 188))
    tile.convert("RGB").save(PUBLIC.parent / "apple-touch-icon.png", optimize=True)


def main() -> None:
    if sys.argv[1:] == ["--icons"]:
        icons()
        return
    asked = set(sys.argv[1:])
    PUBLIC.mkdir(parents=True, exist_ok=True)
    MEDIA.mkdir(parents=True, exist_ok=True)
    drawn, filmed = {file.stem for file in RAW.glob("*.png")}, moods()
    for mood in sorted(drawn | set(filmed)):
        if asked and mood not in asked:
            continue
        if mood in drawn:
            img = still(mood)
        elif drawn:
            img = still_picture(mood, MEDIA_SIDE)
        else:
            continue  # Without raw/ the approved stills in git are all there is.
        img.resize((MEDIA_SIDE, MEDIA_SIDE), Image.LANCZOS).save(MEDIA / f"{mood}.webp", quality=88, method=6)
        if mood in PANEL:
            img.resize((PANEL_SIDE, PANEL_SIDE), Image.LANCZOS).save(PUBLIC / f"{mood}.webp", quality=86, method=6)
    films = [
        (mood, PANEL_SIDE, MEDIA / f"{mood}-{'loop' if film(mood).LOOP else 'once'}.webp", 0 if film(mood).LOOP else 1)
        for mood in filmed
        if not asked or mood in asked
    ]
    if not asked or "hello" in asked:
        films.append(("hello", PANEL_SIDE, PUBLIC / "hello-once.webp", 1))
    if not asked or "look" in asked:
        films.append(("look", PANEL_SIDE, PUBLIC / "loading.webp", 0))
    with ProcessPoolExecutor(8) as pool:
        list(pool.map(make_film, *zip(*films, strict=True)))


if __name__ == "__main__":
    main()
