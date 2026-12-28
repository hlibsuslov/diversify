"""The pictures a bot can wear, from the mascot's masters: py -3 scripts/mascot/telegram/avatars.py [--raw scripts/mascot/raw]

Writes apps/server/src/notify/avatars/<id>.jpg and <id>-light.jpg (on a white ground), which is what Telegram takes, and the panel's small copies of them. The figure
stands above the middle: on a phone Telegram writes the bot's name over the lower part of its picture.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[3]
N = 1024
COBALT = np.array([0x63, 0x8A, 0xFF], float)
RAISE = 40
#: id -> the master it is made of. The ids are TELEGRAM_AVATARS in packages/shared.
AVATARS = {"calm": "rest", "hello": "hello", "happy": "happy", "send": "send", "look": "look", "sleep": "sleep"}
Y, X = np.mgrid[0:N, 0:N].astype(float)


def still(raw: Path, mood: str) -> Image.Image:
    """The master without the faint dust round it (as cut.py does)."""
    px = np.array(Image.open(raw / f"{mood}.png").convert("RGBA"))
    px[..., 3] = np.clip((px[..., 3].astype(float) - 24) * 255 / 226, 0, 255).astype(np.uint8)
    px[px[..., 3] == 0] = 0
    img = Image.fromarray(px, "RGBA")
    return img.crop(img.getbbox())


def glow(bg: np.ndarray, cx: float, cy: float, rx: float, ry: float, colour: np.ndarray, much: float) -> np.ndarray:
    k = (np.exp(-(((X - cx) / rx) ** 2 + ((Y - cy) / ry) ** 2) * 2.2) * much)[..., None]
    return bg * (1 - k) + colour * k


def picture(raw: Path, mood: str, light: bool) -> Image.Image:
    base = (244.0, 246.0, 250.0) if light else (6.0, 6.0, 8.0)
    bg = glow(np.full((N, N, 3), base), 512, 470, 520, 500, COBALT, 0.14 if light else 0.20)
    bg = glow(bg, 512, 800, 300, 34, np.array([40.0, 60.0, 110.0]) if light else np.zeros(3), 0.30 if light else 0.85)
    noise = np.random.default_rng(1).uniform(-0.5, 0.5, (N, N, 1))  # no banding in the dark gradient
    img = Image.fromarray(np.clip(bg + noise, 0, 255).round().astype(np.uint8), "RGB").convert("RGBA")

    figure = still(raw, mood)
    ys, xs = np.nonzero(np.array(figure.getchannel("A")) > 40)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    k = min(1.0, 420 / np.hypot(xs - cx, ys - cy).max())  # only ever made smaller, and inside Telegram's circle
    small = figure.convert("RGBa").resize((round(figure.width * k), round(figure.height * k)), Image.LANCZOS).convert("RGBA")
    img.alpha_composite(small, (round(N / 2 - cx * k), round(N / 2 - RAISE - cy * k)))
    return img.convert("RGB")


def main() -> None:
    ask = argparse.ArgumentParser()
    ask.add_argument("--raw", type=Path, default=ROOT / "scripts/mascot/raw")
    args = ask.parse_args()
    full, small = ROOT / "apps/server/src/notify/avatars", ROOT / "apps/web/public/telegram-avatars"
    full.mkdir(exist_ok=True)
    small.mkdir(exist_ok=True)
    for name, mood in AVATARS.items():
        for light, suffix in ((False, ""), (True, "-light")):
            img = picture(args.raw, mood, light)
            img.save(full / f"{name}{suffix}.jpg", quality=92)
            img.resize((240, 240), Image.LANCZOS).save(small / f"{name}{suffix}.webp", quality=88)
    print(full, small)


if __name__ == "__main__":
    main()
