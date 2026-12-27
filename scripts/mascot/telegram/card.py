"""Writes apps/server/src/notify/mascot.json, the mascot beside the name on the bot's portfolio picture: py -3 scripts/mascot/telegram/card.py

The server draws that picture without an image library, so it gets plain pixels: red, green, blue and alpha, deflated, in base64.
"""

import base64
import json
import zlib

import make
import numpy as np
from moods import MOODS
from PIL import Image

HIGH = 96

mood = MOODS["hello"]
look = mood.look(mood.still)
page = make.picture(look, make.character(look))
rows, cols = np.nonzero(page[..., 3].max(1) > 0.02)[0], np.nonzero(page[..., 3].max(0) > 0.02)[0]
cut = page[rows[0] : rows[-1] + 1, cols[0] : cols[-1] + 1]
size = (round(cut.shape[1] * HIGH / cut.shape[0]), HIGH)
small = np.stack([np.asarray(Image.fromarray(cut[..., c]).resize(size, Image.LANCZOS)) for c in range(4)], 2).clip(0, 1)
pixels = make.bytes_of(small, False)
to = make.HERE.parents[2] / "apps/server/src/notify/mascot.json"
to.write_text(json.dumps({"width": size[0], "height": size[1], "rgba": base64.b64encode(zlib.compress(pixels.tobytes(), 9)).decode()}, indent=2) + "\n", encoding="utf8", newline="\n")
print(to, size, to.stat().st_size)
