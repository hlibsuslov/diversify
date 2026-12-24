import { badge, box, icon, line, page, text, wrap } from "./kit.mjs";

const W = 840;
const ROW = 80;
const TOP = 8;
const RAIL = 24;
const HOLD = { x: 500, w: 296 };

/**
 * The steps of one buy (`prepareBuy` and `signAndSend`, apps/server/src/engine/executor.ts). How it is delivered is chosen before the quote,
 * and known to work only once the swap is built. `back`: what a "no" does.
 */
const STEPS = [
  { name: "Deposit", what: "credited to the strategy's pot, once" },
  { name: "Time to buy", what: "on each deposit, at a pot size, or on a schedule" },
  { name: "Plan", what: "the pot split by weights, one buy per token" },
  { name: "Money", what: "balance, gas reserve, your USD limits", back: "No gas or a spent limit: the strategy pauses" },
  { name: "Price", what: "an independent price, impact, liquidity, stock rules", back: "Only this token waits, the rest goes on" },
  { name: "Fee", what: "network fee within the share you allow", back: "Too dear now: the strategy pauses" },
  { name: "Delivery", what: "can the swap pay your wallet itself?", back: "Neither directly nor by a transfer you allow: it waits" },
  { name: "Simulation", what: "must give at least the minimum output", back: "Fails again and again: the token is set aside" },
  { name: "Last look", what: "live mode, emergency stop, recipient", back: "Live mode off: back to the pot. Emergency stop: waits" },
  { name: "Sign, store, send", what: "sent again if needed, never signed twice" },
  { name: "Confirmed", what: "in your wallet, or on the strategy's address", done: true },
];
const PAPER_AFTER = "Simulation";

export const alt = `The path of one buy. ${STEPS.map((s, i) => `${i + 1}, ${s.name.toLowerCase()}: ${s.what}.${s.back ? ` If not: ${s.back[0].toLowerCase()}${s.back.slice(1)}.` : ""}${s.name === PAPER_AFTER ? " Paper mode ends here: recorded, nothing is signed." : ""}`).join(" ")} The money of a buy that is refused returns to the pot, which buys again by itself.`;

export function draw(t) {
  const out = [];
  const paperAt = STEPS.findIndex((s) => s.name === PAPER_AFTER);
  const yOf = (i) => TOP + i * ROW + (i > paperAt ? 44 : 0);
  const mid = (i) => yOf(i) + 28;
  const holds = STEPS.flatMap((s, i) => (s.back ? [i] : []));

  // The way back to the pot, behind everything else.
  const edge = W - 14;
  out.push(
    line(
      t,
      [
        [edge, mid(holds.at(-1))],
        [edge, mid(0)],
        [HOLD.x + 6, mid(0)],
      ],
      { color: "warn", dash: "2 7" },
    ),
    text(t, edge - 14, mid(0) + 28, "back to the pot, which buys again by itself", { size: 15.5, color: "warn", anchor: "end", max: 340 }),
    line(
      t,
      [
        [RAIL, mid(0)],
        [RAIL, mid(STEPS.length - 1) - 20],
      ],
      { width: 3 },
    ),
  );

  STEPS.forEach((s, i) => {
    const y = mid(i);
    out.push(
      badge(t, RAIL, y, i + 1, s.done ? "good" : "accent"),
      text(t, 58, y - 3, s.name, { size: 20, bold: true, max: 400 }),
      text(t, 58, y + 21, s.what, { size: 16, color: "mute", max: HOLD.x - 80 }),
    );
    if (!s.back) return;
    const lines = wrap(s.back, 15.5, HOLD.w - 62);
    if (lines.length > 2) throw new Error(`"${s.back}" takes ${lines.length} lines of 2`);
    out.push(
      box(t, HOLD.x, y - 28, HOLD.w, 58, { fill: "warnSoft", edge: "warnEdge", r: 12 }),
      icon(t, "hold", HOLD.x + 25, y + 1, { color: "warn", scale: 0.55 }),
      lines.map((l, n) => text(t, HOLD.x + 46, y + 6 + (n - (lines.length - 1) / 2) * 20, l, { size: 15.5 })),
      line(
        t,
        [
          [HOLD.x + HOLD.w + 4, y],
          [edge, y],
        ],
        { color: "warn", dash: "2 7", arrow: false },
      ),
    );
  });

  // Where paper mode stops.
  const cut = yOf(paperAt) + ROW + 6;
  const label = "Paper mode ends here: recorded, nothing is signed";
  out.push(
    box(t, 58, cut - 6, 430, 34, { fill: "accentSoft", edge: "accent", r: 17, width: 1 }),
    text(t, 273, cut + 16, label, { size: 15.5, color: "accent", bold: true, anchor: "middle", max: 414 }),
  );
  return page(t, W, mid(STEPS.length - 1) + 32, "The path of one buy", out);
}
