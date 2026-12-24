import { badge, box, line, page, text } from "./kit.mjs";

const W = 840;
const SWITCHES = [
  { name: "On the server", what: "DIVERSIFY_ALLOW_LIVE=true", mono: true },
  { name: "In the panel", what: "your session and a typed phrase" },
];
const LOOKS = [
  {
    name: "Right before signing",
    no: [
      ["A switch is off", "not signed, the buy ends"],
      ["Emergency stop", "not signed, it waits"],
    ],
  },
  {
    name: "Before it is first sent",
    no: [
      ["A switch is off", "signed, kept, not sent"],
      ["Emergency stop", "the same, looked at again"],
    ],
  },
];

export const alt =
  "Live trading needs two switches: DIVERSIFY_ALLOW_LIVE=true on the server and yours in the panel, with your session and a typed phrase. With either one off everything is paper: quoted and simulated, nothing is signed. Both are looked at again right before every signature (off: not signed, the buy ends; emergency stop: not signed, it waits) and before a signed transaction is first sent (it is kept and not sent).";

const toggle = (t, x, y) =>
  `<rect x="${x}" y="${y}" width="50" height="28" rx="14" fill="${t.good}"/><circle cx="${x + 36}" cy="${y + 14}" r="10" fill="${t.onAccent}"/>`;

export function draw(t) {
  const out = [];
  SWITCHES.forEach((s, i) => {
    const y = 1 + i * 92;
    out.push(
      box(t, 1, y, 410, 76),
      toggle(t, 20, y + 24),
      text(t, 90, y + 32, s.name, { size: 19, bold: true, max: 310 }),
      text(t, 90, y + 57, s.what, { size: s.mono ? 15 : 16, color: "mute", mono: s.mono, max: 310 }),
    );
  });
  out.push(
    line(
      t,
      [
        [417, 39],
        [470, 39],
        [470, 85],
      ],
      { color: "good", arrow: false },
    ),
    line(
      t,
      [
        [417, 131],
        [470, 131],
        [470, 85],
      ],
      { color: "good", arrow: false },
    ),
    line(
      t,
      [
        [470, 85],
        [533, 85],
      ],
      { color: "good" },
    ),
    text(t, 500, 73, "both", { size: 15.5, color: "good", bold: true, anchor: "middle" }),
    box(t, 541, 1, W - 542, 90, { fill: "goodSoft", edge: "good" }),
    text(t, 561, 40, "Live", { size: 21, bold: true, color: "good" }),
    text(t, 561, 67, "real transactions, real money", { size: 16, max: 270 }),
    box(t, 541, 105, W - 542, 64, { dash: "6 5" }),
    text(t, 561, 132, "Either one off: paper", { size: 17, bold: true, max: 270 }),
    text(t, 561, 155, "simulated, nothing is signed", { size: 15.5, color: "mute", max: 270 }),
  );

  const top = 214;
  out.push(text(t, 1, top, "Looked at again for every transaction", { size: 18, bold: true }));
  LOOKS.forEach((l, i) => {
    const w = (W - 2 - 44) / 2;
    const x = 1 + i * (w + 44);
    const y = top + 18;
    out.push(box(t, x, y, w, 118), badge(t, x + 26, y + 27, i + 1), text(t, x + 50, y + 33, l.name, { size: 19, bold: true, max: w - 60 }));
    l.no.forEach(([when, then], n) => {
      out.push(
        text(t, x + 20, y + 68 + n * 27, when, { size: 15.5, color: "warn", bold: true, max: 140 }),
        text(t, x + 160, y + 68 + n * 27, then, { size: 15.5, color: "mute", max: w - 170 }),
      );
    });
    if (i > 0)
      out.push(
        line(t, [
          [x - 38, y + 59],
          [x - 7, y + 59],
        ]),
      );
  });
  return page(t, W, top + 138, "What live trading needs", out);
}
