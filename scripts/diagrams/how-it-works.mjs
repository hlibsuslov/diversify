import { badge, box, chips, icon, line, page, sign, text } from "./kit.mjs";
import { chains, keyScopes } from "./facts.mjs";

const W = 840;
const GAP = 20;
const PEOPLE = [
  { sign: "person", name: "You", by: "panel · terminal", may: "everything, live mode too" },
  { sign: "spark", name: "AI agents", by: "MCP · terminal", may: "what their key allows" },
  { sign: "telegram", name: "Telegram", by: "bot", may: "news, answers, stop" },
];
const STEPS = [
  { icon: "deposit", name: "Deposit", lines: ["to the strategy's", "own address"] },
  { icon: "basket", name: "Basket", lines: ["split by your", "target weights"] },
  { icon: "shield", name: "Checks", lines: ["price, fee, limits,", "simulation"] },
  { icon: "key", name: "Signature", lines: ["here, then stored", "and sent"] },
];

export const alt = `How diversify works. You (panel, terminal), AI agents (MCP, terminal, each with its own key) and a Telegram bot are held to the same rules. The engine runs on your server: 1, a deposit arrives at the strategy's own address; 2, it is split by the basket's weights; 3, every buy is checked for price, fee and limits and simulated; 4, it is signed on the server, stored and sent. 5, the swap runs on ${chains.map((c) => `${c.name} (${c.exchanges})`).join(", ")}. 6, the swap pays your wallet itself, or the tokens are bought and then sent; without a destination they stay on the strategy's address.`;

/** `n` equal columns over the width between `from` and `to`. */
function columns(n, from, to, gap = GAP) {
  const w = (to - from - gap * (n - 1)) / n;
  return Array.from({ length: n }, (_, i) => ({ x: from + i * (w + gap), w, mid: from + i * (w + gap) + w / 2 }));
}

export function draw(t) {
  const out = [];
  const middle = (c, y, s, opts) => text(t, c.mid, y, s, { anchor: "middle", max: c.w - 20, ...opts });

  // Who runs it.
  const people = columns(PEOPLE.length, 1, W - 1);
  PEOPLE.forEach((p, i) => {
    const c = people[i];
    out.push(
      box(t, c.x, 1, c.w, 122),
      sign(t, p.sign, c.x + 38, 40),
      text(t, c.x + 67, 47, p.name, { size: 21, bold: true, max: c.w - 80 }),
      text(t, c.x + 20, 82, p.by, { size: 16, max: c.w - 30 }),
      text(t, c.x + 20, 106, p.may, { size: 16, color: "mute", max: c.w - 30 }),
      line(t, [
        [c.mid, 129],
        [c.mid, 152],
      ]),
    );
  });

  // What everyone passes: a key's scope and its bounds.
  const scopes = chips(t, 332, 175, keyScopes, { max: 640 });
  out.push(
    box(t, 1, 158, W - 2, 62, { fill: "card" }),
    text(t, 22, 195, "The same rules for all", { size: 18, bold: true, max: 300 }),
    scopes.svg,
    text(t, scopes.end + 14, 194, "+ bounds of each key", { size: 15, color: "mute", max: W - 16 - scopes.end - 14 }),
    line(t, [
      [W / 2, 226],
      [W / 2, 250],
    ]),
  );

  // The engine: the money's way, inside your own server.
  out.push(
    box(t, 1.5, 257, W - 3, 250, { fill: "accentSoft", edge: "accent", width: 2, r: 18 }),
    text(t, 22, 290, "The engine, on your server", { size: 18, bold: true }),
    text(t, W - 22, 290, "your keys never leave it", { size: 16, color: "mute", anchor: "end" }),
  );
  const steps = columns(STEPS.length, 20, W - 20, 26);
  STEPS.forEach((s, i) => {
    const c = steps[i];
    out.push(
      box(t, c.x, 310, c.w, 178),
      badge(t, c.x + 22, 332, i + 1),
      icon(t, s.icon, c.mid, 354, { scale: 1.15 }),
      middle(c, 412, s.name, { size: 20, bold: true }),
      s.lines.map((l, n) => middle(c, 438 + n * 21, l, { size: 15.5, color: "mute", max: c.w - 12 })),
      i > 0 &&
        line(t, [
          [c.x - 23, 399],
          [c.x - 5, 399],
        ]),
    );
  });

  // The chains, as many as there are.
  const rows = Math.ceil(chains.length / 3);
  out.push(
    line(t, [
      [W / 2, 513],
      [W / 2, 537],
    ]),
    badge(t, 15, 561, STEPS.length + 1),
    text(t, 38, 567, "Swap on a DEX", { size: 18, bold: true }),
    text(t, W - 2, 567, "only USDT and USDC ever move between chains", { size: 16, color: "mute", anchor: "end", max: 480 }),
  );
  for (let row = 0; row < rows; row++) {
    const here = chains.slice(row * 3, row * 3 + 3);
    columns(here.length, 1, W - 1).forEach((c, i) => {
      const y = 585 + row * 98;
      out.push(
        box(t, c.x, y, c.w, 82),
        middle(c, y + 35, here[i].name, { size: 19, bold: true }),
        middle(c, y + 61, here[i].exchanges, { size: 16, color: "mute" }),
      );
    });
  }
  const y = 585 + rows * 98 - 16;

  // Where the bought tokens go.
  const last = y + 40;
  out.push(
    line(t, [
      [270, y + 6],
      [270, last - 7],
    ]),
    line(
      t,
      [
        [700, y + 6],
        [700, last - 7],
      ],
      { color: "mute", dash: "2 7" },
    ),
    box(t, 1.5, last, 537, 96, { edge: "accent", width: 2 }),
    badge(t, 24, last + 23, STEPS.length + 2),
    icon(t, "wallet", 72, last + 50, { scale: 1.2 }),
    text(t, 118, last + 42, "Your wallet", { size: 21, bold: true }),
    text(t, 118, last + 69, "paid by the swap itself, or bought and then sent", { size: 16, color: "mute", max: 410 }),
    box(t, 559, last, W - 560, 96, { dash: "6 5" }),
    text(t, 579, last + 42, "No destination?", { size: 18, bold: true, max: 250 }),
    text(t, 579, last + 69, "stays on the address", { size: 16, color: "mute", max: 250 }),
  );
  return page(t, W, last + 98, "How diversify works", out);
}
