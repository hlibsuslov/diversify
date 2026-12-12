"""Frame the panel screenshots in docs/media for the README.

    py -3 scripts/frame-screenshots.py     # docs/media/framed/<name>.png and <name>-dark.png

Raw captures live in docs/media/screens/<name>.png and <name>-dark.png (1440x900 viewport, device scale 2, from the
mock UI), taken by `node apps/web/scripts/capture-screens.mjs` while `pnpm --filter @diversify/web dev:mock` runs. Each one gets rounded corners, a hairline border and a faint shadow on a transparent canvas, so it sits on
GitHub's light or dark page without a background of its own. The Home capture doubles as the README hero.
Requires Pillow.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MEDIA = ROOT / "docs" / "media"
SHOTS = ["home", "strategies", "strategy", "baskets", "tokens", "activity", "wallets", "settings", "integrations"]

THEMES = {
    "light": {"border": (15, 23, 42, 28), "shadow": (15, 30, 70, 34)},
    "dark": {"border": (255, 255, 255, 30), "shadow": (0, 0, 0, 90)},
}

WIDTH = 1600  # output width of the screenshot itself
RADIUS = 14
MARGIN = 24  # room for the shadow
SHADOW_BLUR = 10
SHADOW_OFFSET = 4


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


def main() -> None:
    src, out_dir = MEDIA / "screens", MEDIA / "framed"
    out_dir.mkdir(exist_ok=True)
    for name in SHOTS:
        for suffix, theme in (("", "light"), ("-dark", "dark")):
            frame(Image.open(src / f"{name}{suffix}.png"), theme).save(out_dir / f"{name}{suffix}.png", optimize=True)
        print(f"framed/{name}.png, framed/{name}-dark.png")


if __name__ == "__main__":
    main()
