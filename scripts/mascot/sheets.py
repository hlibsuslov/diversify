"""The mascot at the panel's small sizes: one sheet with every mood's picture, and a sheet of pictures for every film.

    py -3 scripts/mascot/sheets.py [mood ...]     # without names, all of them (about 2 minutes)

apps/web/src/assets/mascot/stills.webp       a picture of every mood, STILL px each, in the table's order
apps/web/src/assets/mascot/<mood>.webp       its film, SIDE px a picture, COLUMNS to a row
apps/web/src/components/common/mascot-films.ts  the table: how many pictures, whether it goes round, which one is its still

A film as a sheet and not as an animated picture: the panel starts it, stops it at its still, puts one after another, and picks a picture of `gaze` by where the pointer is.
"""

from __future__ import annotations

import sys
from concurrent.futures import ProcessPoolExecutor

from PIL import Image

from cut import MEDIA, ROOT
from rig import FPS, film, frames, moods, still_picture

STILL = 208  # shown at up to 104 px, two pixels to one
SIDE = 144  # shown at 44 to 80 px
COLUMNS = 8
OUT = ROOT / "apps" / "web" / "src" / "assets" / "mascot"
TABLE = ROOT / "apps" / "web" / "src" / "components" / "common" / "mascot-films.ts"


def sheet(images: list[Image.Image], side: int) -> Image.Image:
    out = Image.new("RGBA", (COLUMNS * side, -(-len(images) // COLUMNS) * side))
    for i, img in enumerate(images):
        out.paste(img, (i % COLUMNS * side, i // COLUMNS * side))
    return out


def still(mood: str) -> Image.Image:
    """The approved one where there is one; a mood only the panel has comes from its film."""
    made = MEDIA / f"{mood}.webp"
    return Image.open(made).convert("RGBA").resize((STILL, STILL), Image.LANCZOS) if made.exists() else still_picture(mood, STILL)


def make(mood: str) -> int:
    images = frames(mood, SIDE)
    path = OUT / f"{mood}.webp"
    sheet(images, SIDE).save(path, quality=62, alpha_quality=70, method=6)
    return path.stat().st_size


def table(names: list[str]) -> str:
    rows = []
    for mood in names:
        f = film(mood)
        count = round(FPS * f.SECONDS) + (not f.LOOP)
        rows.append(f"  {mood}: {{ count: {count}, loop: {str(f.LOOP).lower()}, still: {min(round(f.STILL_AT * FPS), count - 1)} }},")
    return f"""/** Made by scripts/mascot/sheets.py together with src/assets/mascot; don't edit. */
export const SHEETS = {{ still: {STILL}, side: {SIDE}, columns: {COLUMNS}, fps: {FPS} }} as const;

/** Every film: its pictures, whether it goes round, and the picture it stands as. The order is that of stills.webp. */
export const FILMS = {{
{chr(10).join(rows)}
}} as const;
"""


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    names = moods()
    asked = sys.argv[1:] or names
    with ProcessPoolExecutor(8) as pool:
        for mood, size in zip(asked, pool.map(make, asked), strict=True):
            print(f"{mood}: {size / 1024:.0f} KB")
    stills = [still(mood) for mood in names]
    sheet(stills, STILL).save(OUT / "stills.webp", quality=80, alpha_quality=85, method=6)
    TABLE.write_text(table(names), encoding="utf8", newline="\n")
    print(f"stills: {(OUT / 'stills.webp').stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
