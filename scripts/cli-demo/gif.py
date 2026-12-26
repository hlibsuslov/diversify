"""Put the frames of the terminal demo together: docs/media/cli.gif, cli-dark.gif and the still cli.png.

    py -3 scripts/cli-demo/gif.py <folder with the frames> <docs/media>     # record.mjs runs it

One palette for the whole film and no dithering, so nothing flickers and only what changed is stored. Requires Pillow.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image

COLOURS = 255


def palette_of(frames: list[Path]) -> Image.Image:
    """The colours of the film, from a dozen frames laid below each other."""
    some = [Image.open(p).convert("RGB") for p in frames[:: max(1, len(frames) // 12)]]
    sheet = Image.new("RGB", (some[0].width, some[0].height * len(some)))
    for i, frame in enumerate(some):
        sheet.paste(frame, (0, i * frame.height))
    return sheet.quantize(COLOURS, method=Image.Quantize.MAXCOVERAGE)


def main() -> None:
    folder, media = Path(sys.argv[1]), Path(sys.argv[2])
    times = json.loads((folder / "frames.json").read_text())
    for theme, name in (("light", "cli.gif"), ("dark", "cli-dark.gif")):
        paths = [folder / f"{theme}-{i:04}.png" for i in range(len(times))]
        palette = palette_of(paths)
        frames = [Image.open(p).convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE) for p in paths]
        out = media / name
        frames[0].save(out, save_all=True, append_images=frames[1:], duration=times, loop=0, disposal=1, optimize=False)
        print(f"{name}: {frames[0].width}x{frames[0].height}, {len(frames)} frames, {sum(times) / 1000:.1f} s, {out.stat().st_size / 1e6:.2f} MB")
    still = media / "cli.png"
    Image.open(folder / "still.png").convert("RGB").quantize(COLOURS, dither=Image.Dither.NONE).save(still, optimize=True)
    print(f"cli.png: {still.stat().st_size / 1e3:.0f} KB")


if __name__ == "__main__":
    main()
