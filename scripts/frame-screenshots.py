"""Frame the panel screenshots in docs/media for the README.

    py -3 scripts/frame-screenshots.py [name ...]     # docs/media/framed/<name>.png and <name>-dark.png

Raw captures are docs/media/screens/<name>.png and <name>-dark.png (1440x900 viewport, device scale 2, not in git), taken from the mock
panel by `node apps/web/scripts/capture-screens.mjs`, which runs this script over them. Without names, every capture there is framed.
Each one gets rounded corners, a hairline border and a faint shadow on a transparent canvas, so it sits on GitHub's light or dark page
without a background of its own, and is stored with a palette of 256 colours. The Home capture doubles as the README hero.
Requires Pillow.
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MEDIA = ROOT / "docs" / "media"

THEMES = {
    "light": {"border": (15, 23, 42, 28), "shadow": (15, 30, 70, 34)},
    "dark": {"border": (255, 255, 255, 30), "shadow": (0, 0, 0, 90)},
}

WIDTH = 1600  # output width of the screenshot itself
RADIUS = 14
MARGIN = 24  # room for the shadow
SHADOW_BLUR = 10
SHADOW_OFFSET = 4
# A palette's 256 colours: the picture's most used ones as they are, the rest of it by the nearest of its own, the shadow.
EXACT_COLOURS = 64
PICTURE_COLOURS = 224


def rounded_mask(size: tuple[int, int], radius: int, scale: int = 4, outline: int = 0) -> Image.Image:
    big = Image.new("L", (size[0] * scale, size[1] * scale), 0)
    box = (0, 0, big.width - 1, big.height - 1)
    if outline:
        ImageDraw.Draw(big).rounded_rectangle(box, radius * scale, outline=255, width=outline * scale)
    else:
        ImageDraw.Draw(big).rounded_rectangle(box, radius * scale, fill=255)
    return big.resize(size, Image.LANCZOS)


def frame(shot: Image.Image, theme: str) -> Image.Image:
    t = THEMES[theme]
    shot = shot.convert("RGBA")
    shot = shot.resize((WIDTH, round(shot.height * WIDTH / shot.width)), Image.LANCZOS)
    w, h = shot.size
    mask = rounded_mask((w, h), RADIUS)
    canvas = Image.new("RGBA", (w + 2 * MARGIN, h + 2 * MARGIN), (0, 0, 0, 0))

    shadow_mask = Image.new("L", canvas.size, 0)
    shadow_mask.paste(mask, (MARGIN, MARGIN + SHADOW_OFFSET))
    shadow_mask = shadow_mask.filter(ImageFilter.GaussianBlur(SHADOW_BLUR))
    shadow_mask = ImageChops.multiply(shadow_mask, Image.new("L", canvas.size, t["shadow"][3]))
    shadow = Image.new("RGBA", canvas.size, t["shadow"][:3] + (0,))
    shadow.putalpha(shadow_mask)
    canvas = Image.alpha_composite(canvas, shadow)

    card = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    card.paste(shot, (0, 0), mask)
    canvas.alpha_composite(card, (MARGIN, MARGIN))

    ring = rounded_mask((w, h), RADIUS, outline=1)
    border = Image.new("RGBA", (w, h), t["border"][:3] + (0,))
    border.putalpha(ImageChops.multiply(ring, Image.new("L", (w, h), t["border"][3])))
    canvas.alpha_composite(border, (MARGIN, MARGIN))
    return canvas


def store(canvas: Image.Image, path: Path) -> None:
    """Save with a palette of 256 colours, a quarter of the size. The picture and the see-through rim (the shadow, the corners) get
    colours of their own: together, the shadow's many shades would take them from the picture."""
    alpha = canvas.getchannel("A")
    solid = alpha.point(lambda a: 255 if a == 255 else 0)
    box = solid.getbbox()
    picture = canvas.convert("RGB").crop(box)
    # Kept exactly, or a pale panel on a white card would take the card's colour.
    used = sorted(picture.getcolors(picture.width * picture.height), reverse=True)[:EXACT_COLOURS]
    exact = {colour: i for i, (_, colour) in enumerate(used)}
    rest = picture.quantize(PICTURE_COLOURS - EXACT_COLOURS, method=Image.Quantize.MAXCOVERAGE, kmeans=4, dither=Image.Dither.NONE)
    pixels = zip(zip(*(band.tobytes() for band in picture.split())), rest.tobytes())
    look = Image.frombytes("L", picture.size, bytes(exact.get(colour, EXACT_COLOURS + nearest) for colour, nearest in pixels))
    palette = [channel for colour in exact for channel in colour]
    palette += [0] * (EXACT_COLOURS * 3 - len(palette)) + (rest.getpalette() or [])
    palette = (palette + [0] * (PICTURE_COLOURS * 3))[: PICTURE_COLOURS * 3]

    # The rim: the shadow's colour at 32 strengths. Corner pixels, half picture and half shadow, take the nearest strength.
    levels = 256 - PICTURE_COLOURS
    top = max(alpha.crop((0, y, canvas.width, y + 1)).getextrema()[1] for y in (MARGIN - 1, canvas.height - MARGIN)) or 1
    out = alpha.point(lambda a: PICTURE_COLOURS + min(levels - 1, round(a * (levels - 1) / top)))
    shade = canvas.getpixel((canvas.width // 2, canvas.height - MARGIN))[:3]
    out.paste(look, box, solid.crop(box))
    out = Image.frombytes("P", canvas.size, out.tobytes())
    out.putpalette(palette + list(shade) * levels)
    out.save(path, optimize=True, transparency=bytes([255] * PICTURE_COLOURS + [round(i * top / (levels - 1)) for i in range(levels)]))


def main() -> None:
    src, out_dir = MEDIA / "screens", MEDIA / "framed"
    out_dir.mkdir(exist_ok=True)
    names = sys.argv[1:] or sorted(p.stem for p in src.glob("*.png") if not p.stem.endswith("-dark"))
    for name in names:
        for suffix, theme in (("", "light"), ("-dark", "dark")):
            store(frame(Image.open(src / f"{name}{suffix}.png"), theme), out_dir / f"{name}{suffix}.png")
        print(f"framed/{name}.png, framed/{name}-dark.png")


if __name__ == "__main__":
    main()
