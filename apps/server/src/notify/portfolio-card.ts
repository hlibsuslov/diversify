import { Canvas, hex, textWidth, type Rgb } from "./raster.ts";

/**
 * The picture at the top of the bot's panel: what the portfolio is worth, what was bought each day of the last month, and what it is
 * made of. The colors are the panel's dark theme (apps/web/src/index.css), so it reads the same over a light and a dark chat.
 */

export interface PortfolioCard {
  paper: boolean;
  valueUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  /** Assets without a price now: they are not in the value. */
  unpriced: number;
  /** USD bought per day, oldest first, today last. */
  daily: number[];
  /** What is held, largest first; shares of 1. */
  holdings: { symbol: string; share: number }[];
}

const WIDTH = 1280;
const HEIGHT = 600;
const PAD = 64;
const COLOR = {
  background: hex("#070e1b"),
  text: hex("#ecf1f7"),
  muted: hex("#99a6b8"),
  track: hex("#273042"),
  bar: hex("#488bfb"),
  up: hex("#71d790"),
  down: hex("#ff9189"),
  paper: hex("#ebbd57"),
  paperSoft: hex("#3d2a02"),
  live: hex("#71d790"),
  liveSoft: hex("#0d3119"),
};
const SHARES: Rgb[] = ["#488bfb", "#80ded7", "#d1b9ff", "#ebbd57", "#637389"].map(hex);
/** The legend has room for this many; what is left is one "Other". */
const MAX_SHARES = SHARES.length;

const money = (v: number) => `$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number, text: string) => `${v < 0 ? "−" : "+"}${text}`;

/** The largest holdings under names that fit, and the rest together. */
export function shares(holdings: PortfolioCard["holdings"]): PortfolioCard["holdings"] {
  const held = holdings.filter((h) => h.share > 0);
  if (held.length <= MAX_SHARES) return held;
  const top = held.slice(0, MAX_SHARES - 1);
  return [...top, { symbol: "Other", share: 1 - top.reduce((sum, h) => sum + h.share, 0) }];
}

export function portfolioPicture(card: PortfolioCard): Buffer {
  const c = new Canvas(WIDTH, HEIGHT, COLOR.background);
  const right = WIDTH - PAD;

  const logo = c.logo(PAD, 52, 44, COLOR.text);
  c.text("diversify", PAD + logo + 18, 88, 36, "bold", COLOR.text);
  const mode = card.paper ? "PAPER" : "LIVE";
  const modeWidth = textWidth(mode, 28, "bold");
  c.rect(right - modeWidth - 40, 50, modeWidth + 40, 50, 25, card.paper ? COLOR.paperSoft : COLOR.liveSoft);
  c.text(mode, right - 20, 85, 28, "bold", card.paper ? COLOR.paper : COLOR.live, "right");

  const value = card.valueUsd === null ? "$–" : money(card.valueUsd);
  const chartLeft = 760;
  // A long value gets smaller letters instead of running into the chart.
  const size = Math.min(112, (112 * (chartLeft - PAD - 48)) / textWidth(value, 112, "bold"));
  c.text(card.unpriced ? `Portfolio, ${card.unpriced} without a price` : "Portfolio", PAD, 178, 32, "medium", COLOR.muted);
  c.text(value, PAD, 294, size, "bold", COLOR.text);
  if (card.pnlUsd !== null) {
    const pct = card.pnlPct === null ? "" : ` (${signed(card.pnlUsd, `${Math.abs(card.pnlPct).toFixed(1)}%`)})`;
    const width = c.text(`${signed(card.pnlUsd, money(card.pnlUsd))}${pct}`, PAD, 362, 40, "bold", card.pnlUsd < 0 ? COLOR.down : COLOR.up);
    c.text("all time", PAD + width + 16, 362, 32, "medium", COLOR.muted);
  }

  const total = card.daily.reduce((sum, v) => sum + v, 0);
  c.text(`Bought, ${card.daily.length} days`, chartLeft, 178, 32, "medium", COLOR.muted);
  c.text(money(total), right, 178, 32, "bold", COLOR.text, "right");
  const step = (right - chartLeft + 5) / card.daily.length;
  const highest = Math.max(...card.daily);
  const [chartTop, chartBottom] = [212, 362];
  card.daily.forEach((v, i) => {
    const height = v > 0 ? Math.max(10, (v / highest) * (chartBottom - chartTop)) : 4;
    c.rect(chartLeft + i * step, chartBottom - height, step - 5, height, 4, v > 0 ? COLOR.bar : COLOR.track);
  });

  const parts = shares(card.holdings);
  const barTop = 430;
  if (parts.length === 0) {
    c.rect(PAD, barTop, right - PAD, 28, 14, COLOR.track);
    c.text("What you buy shows up here", PAD, 526, 34, "medium", COLOR.muted);
    return c.png();
  }
  const gap = 6;
  const room = right - PAD - gap * (parts.length - 1);
  let x = PAD;
  parts.forEach((p, i) => {
    const width = Math.max(8, p.share * room);
    c.rect(x, barTop, Math.min(width, right - x), 28, 8, SHARES[i]!);
    x += width + gap;
  });
  const column = (right - PAD) / Math.max(3, parts.length);
  parts.forEach((p, i) => {
    const left = PAD + i * column;
    c.rect(left, 500, 22, 22, 11, SHARES[i]!);
    c.text(shorten(p.symbol, 34, column - 60), left + 34, 523, 34, "bold", COLOR.text);
    c.text(`${(p.share * 100).toFixed(p.share < 0.1 ? 1 : 0)}%`, left + 34, 564, 30, "medium", COLOR.muted);
  });
  return c.png();
}

function shorten(text: string, size: number, room: number): string {
  if (textWidth(text, size, "bold") <= room) return text;
  let cut = text;
  while (cut.length > 1 && textWidth(`${cut}…`, size, "bold") > room) cut = cut.slice(0, -1);
  return `${cut}…`;
}
