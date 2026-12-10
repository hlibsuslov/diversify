"""Renders docs/media/how-it-works{,-dark}.svg: the money path as five icon nodes and the delivery fork.

Run:  py -3 scripts/diagram.py   (or python3)
The image carries only short node labels; the README explains each numbered step in text.
"""
import math
from pathlib import Path

W, H = 1260, 650
FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

# Colours match GitHub's light and dark page backgrounds so the image blends in.
THEMES = {
    "": dict(bg="#FFFFFF", card="#F6F8FA", edge="#D0D7DE", ink="#1F2328", mute="#59636E", accent="#1D4ED8"),
    "-dark": dict(bg="#0D1117", card="#161B22", edge="#30363D", ink="#E6EDF3", mute="#9198A1", accent="#4C8DFF"),
}

CW, CH, M, GAP = 356, 220, 30, 66  # card size, outer margin, gap between cards
ROWS = (40, 380)
COLS = [M + i * (CW + GAP) for i in range(3)]

# Snake layout: row 1 left to right, row 2 from the DEX back to your wallet; the middle of row 2 is the fork.
NODES = [
    ("deposit", "Deposit", "any coin or token", COLS[0], ROWS[0]),
    ("address", "Strategy (A)", "own address · signs", COLS[1], ROWS[0]),
    ("engine", "Engine", "plan · batch · checks", COLS[2], ROWS[0]),
    ("dex", "DEX swap", "PancakeSwap · Uniswap · Jupiter", COLS[2], ROWS[1]),
    ("wallet", "Your wallet (B)", "cold wallet · address book", COLS[0], ROWS[1]),
]


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def icon(kind: str, cx: float, cy: float, c: str) -> str:
    """Line icons drawn on a ~56px grid centred at (cx, cy)."""
    g = f'<g transform="translate({cx} {cy})" fill="none" stroke="{c}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">'
    if kind == "deposit":
        body = '<path d="M0 -26 V6 M-11 -5 L0 6 L11 -5"/><path d="M-24 2 V20 H24 V2"/>'
    elif kind == "address":
        sq = lambda x, y: f'<rect x="{x}" y="{y}" width="16" height="16" rx="3"/><rect x="{x + 6}" y="{y + 6}" width="4" height="4" fill="{c}" stroke="none"/>'
        dots = "".join(f'<rect x="{x}" y="{y}" width="5" height="5" fill="{c}" stroke="none"/>' for x, y in ((6, 6), (16, 12), (8, 18), (19, 21)))
        body = sq(-24, -24) + sq(8, -24) + sq(-24, 8) + dots
    elif kind == "engine":
        teeth, ro, ri = 8, 24, 18
        pts = []
        for i in range(teeth * 4):
            a = math.pi * 2 * i / (teeth * 4)
            r = ro if i % 4 in (1, 2) else ri
            pts.append(f"{r * math.cos(a):.1f} {r * math.sin(a):.1f}")
        body = f'<path d="M{" L".join(pts)} Z"/><circle r="7"/>'
    elif kind == "dex":
        body = '<path d="M-22 -9 H20 M12 -17 L20 -9 L12 -1"/><path d="M22 9 H-20 M-12 1 L-20 9 L-12 17"/>'
    elif kind == "basket":
        ends = [(0, -23), (23 * math.cos(math.radians(40)), 23 * math.sin(math.radians(40))),
                (-23 * math.cos(math.radians(20)), 23 * math.sin(math.radians(20)))]
        spokes = "".join(f'<path d="M0 0 L{x:.1f} {y:.1f}"/>' for x, y in ends)
        body = f'<path d="M0 0 L0 -23 A23 23 0 0 1 {ends[1][0]:.1f} {ends[1][1]:.1f} Z" fill="{c}" fill-opacity="0.22" stroke="none"/><circle r="23"/>' + spokes
    elif kind == "wallet":
        body = '<rect x="-25" y="-17" width="50" height="36" rx="6"/><path d="M-19 -17 L12 -26 L15 -17"/><rect x="8" y="-4" width="17" height="11" rx="3"/>'
    else:
        raise ValueError(kind)
    return g + body + "</g>"


def node(i: int, kind: str, label: str, sub: str, x: float, y: float, t: dict) -> list[str]:
    cx = x + CW / 2
    edge, width = (t["accent"], 2.5) if kind == "wallet" else (t["edge"], 2)
    return [
        f'<rect x="{x}" y="{y}" width="{CW}" height="{CH}" rx="18" fill="{t["card"]}" stroke="{edge}" stroke-width="{width}"/>',
        f'<circle cx="{x + 30}" cy="{y + 30}" r="15" fill="{t["accent"]}"/>',
        f'<text x="{x + 30}" y="{y + 36}" text-anchor="middle" font-size="17" font-weight="700" fill="{t["bg"]}">{i}</text>',
        icon(kind, cx, y + 68, t["accent"]),
        f'<text x="{cx}" y="{y + 152}" text-anchor="middle" font-size="35" font-weight="600" fill="{t["ink"]}">{esc(label)}</text>',
        f'<text x="{cx}" y="{y + 190}" text-anchor="middle" font-size="21" fill="{t["mute"]}">{esc(sub)}</text>',
    ]


def arrow(x1, y1, x2, y2, t, colour="accent", width=3.5, dash="") -> str:
    d = f' stroke-dasharray="{dash}"' if dash else ""
    return (f'<path d="M{x1} {y1} L{x2} {y2}" stroke="{t[colour]}" stroke-width="{width}" stroke-linecap="round"{d}'
            f' marker-end="url(#head-{colour})"/>')


def pill(cx, cy, text, t, dash="") -> list[str]:
    w, h = 14 + len(text) * 10.6, 40
    d = f' stroke-dasharray="{dash}"' if dash else ""
    return [f'<rect x="{cx - w / 2:.1f}" y="{cy - h / 2}" width="{w:.1f}" height="{h}" rx="20" fill="{t["bg"]}" stroke="{t["mute"]}" stroke-width="2"{d}/>',
            f'<text x="{cx}" y="{cy + 7}" text-anchor="middle" font-size="20" font-weight="500" fill="{t["ink"]}">{esc(text)}</text>']


def caption(cx, y, text, t, colour="mute", weight=400) -> str:
    return f'<text x="{cx}" y="{y}" text-anchor="middle" font-size="19" font-weight="{weight}" fill="{t[colour]}">{esc(text)}</text>'


def render(t: dict) -> str:
    marker = lambda c: (f'<marker id="head-{c}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4.5" markerHeight="4.5" orient="auto">'
                        f'<path d="M0 0 L10 5 L0 10 z" fill="{t[c]}"/></marker>')
    s = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="{FONT}" role="img">',
         f'<defs>{marker("accent")}{marker("mute")}</defs>',
         f'<rect width="{W}" height="{H}" fill="{t["bg"]}"/>']
    for i, (kind, label, sub, x, y) in enumerate(NODES, 1):
        s += node(i, kind, label, sub, x, y, t)
    pad = 12
    r1 = ROWS[0] + CH / 2
    s.append(arrow(COLS[0] + CW + pad, r1, COLS[1] - pad, r1, t))
    s.append(arrow(COLS[1] + CW + pad, r1, COLS[2] - pad, r1, t))
    s.append(arrow(COLS[2] + CW / 2, ROWS[0] + CH + pad, COLS[2] + CW / 2, ROWS[1] - pad, t))

    # The fork between the swap (right) and your wallet (left): three lanes.
    left, right = COLS[0] + CW + pad, COLS[2] - pad
    mid = COLS[1] + CW / 2
    keep_y, direct_y, fwd_y = ROWS[1] + 32, ROWS[1] + CH / 2, ROWS[1] + CH - 32
    # Primary: the swap pays B directly.
    s.append(arrow(right, direct_y, left, direct_y, t, width=4.5))
    s.append(caption(mid, direct_y - 14, "paid by the swap", t, "accent", 600))
    # Hold: no destination, the asset stays on A.
    s += pill(mid, keep_y, "Keep on A", t)
    s.append(arrow(right, keep_y, mid + 66 + pad, keep_y, t, "mute", 2.5))
    # Fallback: buy to A, then a separate transfer to B.
    s += pill(mid, fwd_y, "buy to A → transfer", t, "6 5")
    s.append(arrow(right, fwd_y, mid + 115 + pad, fwd_y, t, "mute", 2.5, "7 7"))
    s.append(arrow(mid - 115 - pad, fwd_y, left, fwd_y, t, "mute", 2.5, "7 7"))
    s.append(caption(mid, fwd_y + 48, "fallback · one more transaction", t))
    s.append("</svg>")
    return "\n".join(s) + "\n"


def main() -> None:
    out = Path(__file__).resolve().parent.parent / "docs" / "media"
    out.mkdir(parents=True, exist_ok=True)
    for suffix, theme in THEMES.items():
        (out / f"how-it-works{suffix}.svg").write_text(render(theme), encoding="utf-8")
    print("written:", ", ".join(f"how-it-works{s}.svg" for s in THEMES))


if __name__ == "__main__":
    main()
