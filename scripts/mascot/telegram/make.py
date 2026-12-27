"""The mascot's packs for Telegram: py -3 scripts/mascot/telegram/make.py --ffmpeg <file> [--out <folder>] [--draft] [mood ...]

stickers/static, stickers/video     512 x 512, a white edge round the character
emoji/static, emoji/video           100 x 100, close up, no edge; emoji.json beside them has the plain emoji of each file
--draft: only a sheet with eight pictures of each mood, to look at.

Telegram's limits (core.telegram.org/stickers, read 2026-12-27): PNG or WebP; WebM with VP9, up to 3 s, up to 30 pictures a second, no sound,
up to 256 KB; stickers have a side of exactly 512, custom emoji are exactly 100 x 100. Video emoji are kept
under 64 KB, which is what the server takes for them.
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE)]

import numpy as np  # noqa: E402
from moods import MOODS, SECONDS, Look  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402
from props import Thing, put  # noqa: E402
from rig import UNIT, blur, over, puppet  # noqa: E402

FPS = 30
LEFT, ABOVE, BELOW = 300, 420, 160  # room round the still for what flies about
STICKER, EMOJI = 512, 100
STICKER_KB, EMOJI_KB = 256, 64

_high, _wide = round((1024 + ABOVE + BELOW) / UNIT), round((1024 + 2 * LEFT) / UNIT)
GY, GX = np.mgrid[0:_high, 0:_wide].astype(np.float32) * UNIT + (UNIT - 1) / 2
GX, GY = GX - LEFT, GY - ABOVE


#: An emoji is read at 20 pixels: what flies about is larger there and stays within this square round the character (left, top, side).
CLOSE = (-0.013, -0.115, 1.0)
LOOSE = {"paper0", "paper1", "paper2", "paper3", "zed", "note", "question", "bang", "puff", "star"}


def closer(thing: Thing, behind: bool) -> Thing:
    grown = thing.size * (1.35 if thing.shape in LOOSE or (behind and thing.shape in ("heart", "coin")) else 1)
    size = min(grown, CLOSE[2] / 2)
    room = size * 0.92
    # Confetti comes nearer as a whole: stopped at the edge one by one, its pieces would pile up there.
    x = 0.487 + (thing.x - 0.487) * 0.74 if thing.shape.startswith("paper") else thing.x
    x = min(max(x, CLOSE[0] + room), CLOSE[0] + CLOSE[2] - room)
    # Wide things are less high than their square.
    high = room * {"rays": 0.4, "gem": 0.72, "cloud": 0.7, "up": 0.95, "down": 0.95}.get(thing.shape, 1)
    return replace(thing, x=x, y=max(thing.y, CLOSE[1] + high), size=size)


def character(look: Look) -> np.ndarray:
    body = puppet().at(look.pose)
    if look.angry:
        # The blood goes to its head: most at the peak, none at the feet.
        high = np.clip((0.86 - np.arange(body.shape[0]) * UNIT / 1024) / 0.45, 0, 1)[:, None, None] * look.angry
        red = body[..., [2, 1, 0]] * np.array([1.0, 0.52, 0.86])
        blue = (body[..., 2:3] > body[..., 0:1] * 1.25) * 1.0
        body[..., :3] = body[..., :3] * (1 - high * blue) + red * high * blue
    return body


def picture(look: Look, body: np.ndarray, close: bool = False) -> np.ndarray:
    """All of it, alpha multiplied in."""
    page = np.zeros((*GX.shape, 4), np.float32)
    for thing in look.back:
        put(page, GX, GY, closer(thing, True) if close else thing)
    y, x = round(ABOVE / UNIT), round(LEFT / UNIT)
    box = (slice(y, y + body.shape[0]), slice(x, x + body.shape[1]))
    page[box] = over(body, page[box])
    for thing in look.front:
        put(page, GX, GY, closer(thing, False) if close else thing)
    if look.floor is not None:
        page *= np.clip((look.floor * 1024 - GY) / UNIT + 0.5, 0, 1)[..., None]
    return page


def frame(solid: list[np.ndarray]) -> tuple[float, float, float]:
    """The square that holds every picture of the film: left, top, side."""
    seen = np.max([p[..., 3] for p in solid], axis=0) > 0.06
    rows, cols = np.nonzero(seen.any(1))[0], np.nonzero(seen.any(0))[0]
    x0, x1, y0, y1 = cols[0], cols[-1] + 1, rows[0], rows[-1] + 1
    side = max(x1 - x0, y1 - y0)
    return (x0 + x1 - side) / 2, (y0 + y1 - side) / 2, side


def fitted(page: np.ndarray, square: tuple[float, float, float], size: int, margin: float) -> np.ndarray:
    """That square at this size, `margin` pixels free round it, alpha multiplied in."""
    x, y, side = square
    free = margin * side / (size - 2 * margin)
    box = (x - free, y - free, x + side + free, y + side + free)
    more = max(0, math.ceil(max(-box[0], -box[1], box[2] - page.shape[1], box[3] - page.shape[0])))
    page = np.pad(page, ((more, more), (more, more), (0, 0)))
    box = tuple(v + more for v in box)
    return np.stack([np.asarray(Image.fromarray(page[..., c]).resize((size, size), Image.LANCZOS, box=box)) for c in range(4)], 2).clip(0, 1)


def edged(px: np.ndarray, wide: float = 7.0) -> np.ndarray:
    """A white edge round it."""
    grown = np.clip((blur(px[..., 3:], wide * 0.62) - 0.045) * 9, 0, 1)
    return over(px, np.concatenate([grown.repeat(3, 2), grown], 2))


def bytes_of(px: np.ndarray, edge: bool) -> np.ndarray:
    """Alpha apart, and the colour goes on outside of it, so that no dark line comes of the encoding."""
    a = px[..., 3:]
    if edge:
        around = np.ones_like(px[..., :3])
    else:
        soft = blur(px, 3.0)
        around = soft[..., :3] / np.maximum(soft[..., 3:], 1e-3)
    rgb = np.where(a > 0.02, px[..., :3] / np.maximum(a, 1e-3), around)
    return (np.concatenate([rgb, a], 2).clip(0, 1) * 255).round().astype(np.uint8)


def film(ffmpeg: str, frames: list[np.ndarray], to: Path, most_kb: int) -> int:
    """VP9 in two passes, as good as fits into the limit."""
    side, raw = frames[0].shape[0], b"".join(f.tobytes() for f in frames)
    rate = most_kb * 8 * 0.90 / (len(frames) / FPS)
    for _ in range(6):
        with tempfile.TemporaryDirectory() as tmp:
            for turn in (1, 2):
                subprocess.run(
                    [ffmpeg, "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{side}x{side}", "-r", str(FPS), "-i", "-", "-an", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p"]
                    + ["-b:v", f"{rate:.0f}k", "-crf", "18", "-auto-alt-ref", "0", "-deadline", "good", "-cpu-used", "2", "-g", "300", "-pass", str(turn), "-passlogfile", f"{tmp}/log"]
                    + (["-f", "null", "-"] if turn == 1 else [str(to)]),
                    input=raw, check=True,
                )
        size = to.stat().st_size
        if size <= most_kb * 1024 * 0.98:
            return size
        rate *= min(0.92, most_kb * 1024 * 0.93 / size)
    raise SystemExit(f"{to.name} doesn't fit into {most_kb} KB")


def make(job: tuple[str, str, Path]) -> dict[str, object]:
    name, ffmpeg, out = job
    mood = MOODS[name]
    file = f"{list(MOODS).index(name):03}-{name}"
    looks = [mood.look(n / FPS) for n in range(round(SECONDS * FPS))]
    bodies = [character(look) for look in looks]
    one = mood.look(mood.still)
    sizes = {}
    for kind, size, margin, edge, most in (("stickers", STICKER, 14, True, STICKER_KB), ("emoji", EMOJI, 1, False, EMOJI_KB)):
        close = kind == "emoji"
        pages = [picture(look, body, close) for look, body in zip(looks, bodies, strict=True)]
        square, still = frame(pages), picture(one, character(one), close)
        done = [fitted(p, square, size, margin) for p in pages]
        done = [bytes_of(edged(p) if edge else p, edge) for p in done]
        sizes[f"{kind}/video"] = film(ffmpeg, done, out / kind / "video" / f"{file}.webm", most)
        alone = fitted(still, frame([still]), size, margin)
        to = out / kind / "static" / f"{file}.png"
        Image.fromarray(bytes_of(edged(alone) if edge else alone, edge), "RGBA").save(to, optimize=True)
        sizes[f"{kind}/static"] = to.stat().st_size
    return {"file": file, "emoji": mood.emoji, "words": mood.words.split(), "bytes": sizes}


def draft(name: str) -> Image.Image:
    """Eight moments as stickers on a light and a dark chat, then the emoji: moving, and in the sizes of a chat."""
    mood = MOODS[name]
    looks = [mood.look(SECONDS * n / 8) for n in range(8)]
    bodies = [character(look) for look in looks]
    moments = [picture(look, body) for look, body in zip(looks, bodies, strict=True)]
    near = [picture(look, body, True) for look, body in zip(looks, bodies, strict=True)]
    one = mood.look(mood.still)
    square, still = frame(moments), picture(one, character(one), True)
    row = Image.new("RGB", (9 * 200 + 120, 200), "#e6ebf2")
    ImageDraw.Draw(row).rectangle((800, 0, 1600, 200), fill="#17212b")

    def paste(px: np.ndarray, at: tuple[int, int], edge: bool) -> None:
        img = Image.fromarray(bytes_of(px, edge), "RGBA")
        row.paste(img, at, img)

    for n, page in enumerate(moments):
        paste(edged(fitted(page, square, 200, 6), 3.0), (n * 200, 0), True)
    for n in range(4):
        paste(fitted(near[2 * n], frame(near), 100, 1), (1600 + 100 * (n % 2), 100 * (n // 2)), False)
    for n, size in enumerate((64, 36, 22)):
        paste(fitted(still, frame([still]), size, 0.5), (1820, 10 + 70 * n), False)
    ImageDraw.Draw(row).text((4, 4), name, fill="#b00020")
    return row


def main() -> None:
    ask = argparse.ArgumentParser()
    ask.add_argument("moods", nargs="*", default=list(MOODS))
    ask.add_argument("--ffmpeg", default="ffmpeg")
    ask.add_argument("--out", type=Path, default=HERE / "out")
    ask.add_argument("--draft", action="store_true")
    args = ask.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(10) as pool:
        if args.draft:
            rows = list(pool.map(draft, args.moods))
            sheet = Image.new("RGB", (rows[0].width, 202 * len(rows)), "white")
            for n, row in enumerate(rows):
                sheet.paste(row, (0, 202 * n))
            sheet.save(args.out / "draft.png")
            return
        for kind in ("stickers", "emoji"):
            for way in ("static", "video"):
                (args.out / kind / way).mkdir(parents=True, exist_ok=True)
        done = list(pool.map(make, [(name, args.ffmpeg, args.out) for name in args.moods]))
    if len(args.moods) == len(MOODS):
        (args.out / "packs.json").write_text(json.dumps(done, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
        for way, end in (("static", "png"), ("video", "webm")):
            plain = {f"{one['file']}.{end}": MOODS[str(one["file"])[4:]].emoji[0] for one in done}
            (args.out / "emoji" / way / "emoji.json").write_text(json.dumps(plain, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    for one in done:
        print(one["file"], {k: f"{v / 1024:.0f} KB" for k, v in one["bytes"].items()})


if __name__ == "__main__":
    main()
