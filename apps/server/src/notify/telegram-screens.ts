import type { BooksReport, OwnerQuestion, TelegramNotifications } from "@diversify/shared";
import {
  oneLine,
  capped,
  CB,
  esc,
  footer,
  header,
  hhmm,
  join,
  link,
  mismatchLine,
  paper,
  signedUsd,
  stuckLines,
  transferRoute,
  truncate,
  usd,
  type InlineButton,
  type InlineKeyboard,
  type OutMessage,
  type TransferItem,
} from "./telegram-format.ts";

/**
 * What the bot shows in place. The panel is one message with a picture that every command and button edits, and the day's card is one
 * message that grows as the day goes. Pure functions over plain data.
 */

export interface Screen {
  text: string;
  keyboard: InlineKeyboard;
  /** Shown as a rich message, without the picture; `text` stands in where Telegram refuses one. */
  rich?: RichBlock[];
  /** The picture is brought up to date with this screen; the others keep the one that is there. */
  freshPicture?: boolean;
}

type RichText = string | { type: "bold"; text: string };
interface RichCell {
  text: RichText;
  align: "left" | "right";
  valign: "middle";
  is_header?: true;
}
/** The blocks of a rich message (Bot API 10.1) the bot uses. */
export type RichBlock =
  | { type: "heading"; text: RichText; size: number }
  | { type: "paragraph" | "footer"; text: RichText }
  | { type: "table"; cells: RichCell[][]; is_compact: true; is_striped: true };

/** Telegram's limit for the text under a picture, counted without the markup. */
export const CAPTION_MAX = 1024;
/** The same for a message without one, with room to spare. */
const DAY_MAX = 3800;

export function visibleLength(html: string): number {
  return html.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot);/g, "x").length;
}

/** Lines over the limit go, from the end but above the footer. Every screen keeps its markup within a line, so none is left open. */
export function fitCaption(text: string): string {
  const lines = text.split("\n");
  while (visibleLength(lines.join("\n")) > CAPTION_MAX && lines.length > 2) lines.splice(-3, 1);
  return lines.join("\n");
}

const button = (text: string, callback_data: string, style?: InlineButton["style"]): InlineButton => ({ text, callback_data, ...(style ? { style } : {}) });
const back = (to: string = CB.home, text = "‹ Home") => button(text, to);
const keyboard = (...rows: InlineButton[][]): InlineKeyboard => ({ inline_keyboard: rows.filter((r) => r.length > 0) });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** What just happened, above the screen it leads to. */
export function withNotice(notice: string, screen: Screen): Screen {
  return { ...screen, text: join(notice, screen.text) };
}

function pager(page: number, pages: number, at: (page: number) => string): InlineButton[] {
  return [...(page > 0 ? [button("‹ Newer", at(page - 1))] : []), ...(page < pages - 1 ? [button("Older ›", at(page + 1))] : [])];
}
function nextPrevious(page: number, pages: number, at: (page: number) => string): InlineButton[] {
  return [...(page > 0 ? [button("‹ Previous", at(page - 1))] : []), ...(page < pages - 1 ? [button("Next ›", at(page + 1))] : [])];
}

// ------------------------------------------------------------------ home

export interface DayTotals {
  deposits: number;
  depositsUsd: number;
  buys: number;
  volumeUsd: number;
  feesUsd: number;
  failed: number;
}

export interface HomeView {
  paper: boolean;
  killSwitch: boolean;
  /** How many things wait for the owner. */
  needs: number;
  on: number;
  strategies: number;
  potUsd: number | null;
  next: { name: string; at: Date } | null;
  today: DayTotals;
}

export function homeScreen(v: HomeView, now: Date): Screen {
  const state = v.killSwitch
    ? "🛑 <b>Emergency stop is ON</b>: nothing new is bought"
    : v.needs > 0
      ? `🟡 <b>${plural(v.needs, "thing")} ${v.needs === 1 ? "needs" : "need"} you</b>`
      : v.on > 0
        ? "🟢 Everything runs"
        : "⚪ No strategy is on";
  return {
    freshPicture: true,
    text: join(
      `<b>diversify · ${v.paper ? "PAPER" : "LIVE"}</b>\n${state}`,
      [
        `Strategies: <b>${v.on} of ${v.strategies} on</b> · in pots ${esc(usd(v.potUsd))}`,
        v.next ? `Next buy: ${esc(truncate(v.next.name, 40))}, ${localTime(v.next.at)}` : null,
        `Today: ${plural(v.today.deposits, "deposit")} ${esc(usd(v.today.depositsUsd))} · ${plural(v.today.buys, "buy")} ${esc(usd(v.today.volumeUsd))}`,
      ]
        .filter(Boolean)
        .join("\n"),
      footer(`as of ${esc(hhmm(now))}`),
    ),
    keyboard: keyboard(
      v.needs > 0 ? [button(`What needs me · ${v.needs}`, CB.needs, "primary")] : [],
      [button("Portfolio", CB.portfolio), button("Activity", CB.activity(0))],
      [button("Strategies", CB.strategies), button("Deposit", CB.addresses)],
      [button("AI agents", CB.agents), button("Reports", CB.reports)],
      [button("Refresh", CB.refresh), v.killSwitch ? button("Resume trading…", CB.killAsk(false)) : button("Emergency stop…", CB.killAsk(true))],
    ),
  };
}

/** A moment in the reader's own time zone; clients that don't know the tag show UTC. */
const localTime = (d: Date) => `<tg-time unix="${Math.floor(d.getTime() / 1000)}" format="wDT">${esc(d.toISOString().slice(5, 10))} ${esc(hhmm(d))}</tg-time>`;

// ------------------------------------------------------------------ portfolio

/** An asset over every strategy and chain. What has no price now is kept apart: it can't be set against what is known. */
export interface Holding {
  symbol: string;
  /** null: no part of it has a price now. */
  valueUsd: number | null;
  /** Paid for the part that has a price. */
  paidUsd: number;
  unpricedPaidUsd: number;
}
export interface PortfolioView {
  paper: boolean;
  feesUsd: number;
  holdings: Holding[];
}
const MAX_HOLDINGS = 10;
/** A rich message holds 500 blocks, and a row is one. */
const MAX_ROWS = 400;
const TEXT_MAX = 4096;

const hasUnpriced = (h: Holding) => h.valueUsd === null || h.unpricedPaidUsd > 0;
const sumOf = (list: Holding[], of: (h: Holding) => number) => list.reduce((sum, h) => sum + of(h), 0);
const gainPct = (valueUsd: number | null, paidUsd: number) => (valueUsd !== null && paidUsd > 0 ? (valueUsd / paidUsd - 1) * 100 : null);

/** What it is worth and what was paid for exactly that: an asset without a price is in neither, and is counted by itself. */
export function portfolioTotals(holdings: Holding[]) {
  const priced = holdings.filter((h) => h.valueUsd !== null);
  const without = holdings.filter(hasUnpriced);
  const valueUsd = priced.length ? sumOf(priced, (h) => h.valueUsd ?? 0) : null;
  const paidUsd = sumOf(priced, (h) => h.paidUsd);
  return {
    valueUsd,
    paidUsd,
    pnlUsd: valueUsd !== null && paidUsd > 0 ? valueUsd - paidUsd : null,
    pnlPct: gainPct(valueUsd, paidUsd),
    unpriced: without.length,
    unpricedPaidUsd: sumOf(without, (h) => h.unpricedPaidUsd),
  };
}

const pctText = (pct: number) => `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
const pnlText = (usdValue: number | null, pct: number | null) =>
  usdValue === null ? "n/a" : `${signedUsd(usdValue)}${pct !== null ? ` (${pctText(pct)})` : ""}`;
const unpricedText = (t: ReturnType<typeof portfolioTotals>) =>
  t.unpriced ? `No price now for ${plural(t.unpriced, "asset")}, ${usd(t.unpricedPaidUsd)} paid: not counted here.` : "";

function holdingLine(h: Holding): string {
  const pct = gainPct(h.valueUsd, h.paidUsd);
  const known = h.valueUsd === null ? [] : [`${usd(h.valueUsd)}${pct === null ? "" : ` · ${pctText(pct)}`}`];
  const unknown = hasUnpriced(h) ? [`no price now, ${usd(h.unpricedPaidUsd)} paid`] : [];
  return `• <b>${esc(truncate(h.symbol, 16))}</b> ${esc([...known, ...unknown].join(" + "))}`;
}

/** As many of the assets as fit, and how many are left out. */
function fitHoldings(holdings: Holding[], most: number, max: number, text: (list: string) => string): string {
  for (let shown = Math.min(most, holdings.length); ; shown--) {
    const rest = holdings.slice(shown);
    const restUsd = portfolioTotals(rest).valueUsd;
    const more = rest.length ? [`… and ${rest.length} more${restUsd === null ? "" : `, ${esc(usd(restUsd))} together`}`] : [];
    const out = text([...holdings.slice(0, shown).map(holdingLine), ...more].join("\n"));
    if (shown === 0 || visibleLength(out) <= max) return out;
  }
}

const noPrices = (nav: InlineKeyboard): Screen => ({
  text: join(header("💼", "Portfolio"), "Prices can't be read right now. Try again in a minute."),
  keyboard: nav,
});

export function portfolioScreen(v: PortfolioView | null, now: Date): Screen {
  const nav = [button("Refresh", CB.again(CB.portfolio)), back()];
  if (!v) return noPrices(keyboard(nav));
  const totals = portfolioTotals(v.holdings);
  const worth = `Worth <b>${esc(usd(totals.valueUsd))}</b> for ${esc(usd(totals.paidUsd))} paid
PnL, all time: <b>${esc(pnlText(totals.pnlUsd, totals.pnlPct))}</b> · fees ${esc(usd(v.feesUsd))}`;
  return {
    freshPicture: true,
    text: fitHoldings(v.holdings, MAX_HOLDINGS, CAPTION_MAX, (list) =>
      join(
        header("💼", "Portfolio", paper(v.paper)),
        list && worth,
        totals.unpriced ? `⚠️ ${esc(unpricedText(totals))}` : null,
        list || "Nothing bought yet.",
        footer(`as of ${esc(hhmm(now))}`),
      ),
    ),
    keyboard: keyboard(v.holdings.length ? [button(v.holdings.length > 1 ? `All ${v.holdings.length} assets` : "In a table", CB.wholePortfolio)] : [], nav),
  };
}

/** Every asset in one table: what it is worth, what was paid and the result. The rows add up to the first one. */
export function wholePortfolioScreen(v: PortfolioView | null, now: Date): Screen {
  const nav = keyboard([button("Refresh", CB.again(CB.wholePortfolio)), back(CB.portfolio, "‹ Portfolio")]);
  if (!v) return noPrices(nav);
  const totals = portfolioTotals(v.holdings);
  const unpriced = unpricedText(totals);
  const row = (cells: RichText[], head = false): RichCell[] =>
    cells.map((text, i) => ({ text, align: i === 0 ? "left" : "right", valign: "middle", ...(head ? { is_header: true as const } : {}) }));
  const bold = (text: string): RichText => ({ type: "bold", text });
  const asset = (name: string, h: Pick<Holding, "valueUsd" | "paidUsd" | "unpricedPaidUsd">): RichText[] => {
    const pct = gainPct(h.valueUsd, h.paidUsd);
    return [
      name,
      h.valueUsd === null ? "no price" : usd(h.valueUsd),
      usd(h.valueUsd === null ? h.unpricedPaidUsd : h.paidUsd),
      pct === null ? "–" : pctText(pct),
    ];
  };
  // A part without a price gets a row of its own, so that each row compares like with like.
  const rows = v.holdings.flatMap((h) => {
    const name = oneLine(truncate(h.symbol, 16));
    return [
      ...(h.valueUsd !== null ? [asset(name, { ...h, unpricedPaidUsd: 0 })] : []),
      ...(hasUnpriced(h) ? [asset(name, { valueUsd: null, paidUsd: 0, unpricedPaidUsd: h.unpricedPaidUsd })] : []),
    ];
  });
  const left = rows.length - MAX_ROWS;
  const title = `Portfolio${paper(v.paper)}: ${plural(v.holdings.length, "asset")}`;
  const foot = `${left > 0 ? `The ${left} smallest are not listed. ` : ""}Fees ${usd(v.feesUsd)} · as of ${hhmm(now)}`;
  return {
    rich: [
      { type: "heading", text: title, size: 3 },
      ...(unpriced ? [{ type: "paragraph" as const, text: unpriced }] : []),
      {
        type: "table",
        is_compact: true,
        is_striped: true,
        cells: [
          row(["Asset", "Worth", "Paid", "Result"], true),
          row(["Total", usd(totals.valueUsd), usd(totals.paidUsd), totals.pnlPct === null ? "–" : pctText(totals.pnlPct)].map(bold)),
          ...rows.slice(0, MAX_ROWS).map((r) => row(r)),
        ],
      },
      { type: "footer", text: foot },
    ],
    text: fitHoldings(v.holdings, v.holdings.length, TEXT_MAX, (list) =>
      join(
        `<b>💼 ${esc(title)}</b>`,
        `Worth <b>${esc(usd(totals.valueUsd))}</b> for ${esc(usd(totals.paidUsd))} paid`,
        esc(unpriced),
        list,
        footer(`Fees ${esc(usd(v.feesUsd))} · as of ${esc(hhmm(now))}`),
      ),
    ),
    keyboard: nav,
  };
}

// ------------------------------------------------------------------ what happened: the activity screen and the day's card

export type TransferEnd = "moving" | "needs_owner" | "delivered" | "refunded" | "failed" | "retrying" | "settled";
export type JournalEntry = { at: Date } & (
  | { kind: "deposit"; amount: string; symbol: string; usdValue: number | null; wallet: string; txUrl: string | null; simulated: boolean; pending: boolean }
  | {
      kind: "buy";
      status: "confirmed" | "failed" | "skipped";
      strategy: string | null;
      amountIn: string;
      symbolIn: string;
      /** null: not known. `atLeast`: the receipt couldn't prove the amount, so this is the guaranteed minimum. */
      amountOut: string | null;
      atLeast: boolean;
      symbolOut: string;
      /** The swap paid this recipient itself. */
      paidTo: string | null;
      reason: string | null;
      txUrl: string | null;
      paper: boolean;
    }
  | { kind: "transfer"; end: TransferEnd; item: TransferItem; received: string | null; reason: string | null }
);

const TRANSFER_END: Record<TransferEnd, string> = {
  moving: "on its way",
  needs_owner: "waits for you",
  delivered: "arrived",
  refunded: "came back",
  failed: "failed, the money is back in the pot",
  retrying: "didn't go through, trying again",
  settled: "settled by you",
};

export function journalLine(e: JournalEntry, reasonMax = 120): string {
  const time = esc(e.at.toISOString().slice(11, 16));
  const tx = (url: string | null) => (link(url, "tx") ? ` · ${link(url, "tx")}` : "");
  if (e.kind === "deposit")
    return `${time} 💰 <b>${esc(e.amount)} ${esc(e.symbol)}</b>${e.usdValue === null ? "" : ` (${esc(usd(e.usdValue))})`} → ${esc(truncate(e.wallet, 30))}${e.simulated ? " (simulated)" : ""}${e.pending ? ", confirming" : ""}${tx(e.txUrl)}`;
  if (e.kind === "transfer") {
    const end = `${TRANSFER_END[e.end]}${e.received ? ` as ${esc(e.received)}` : ""}${e.reason && reasonMax ? `: ${esc(truncate(e.reason, reasonMax))}` : ""}`;
    return `${time} 🔀 ${transferRoute(e.item)} ${end}`;
  }
  const who = e.strategy ? ` · ${esc(truncate(e.strategy, 24))}` : "";
  const mark = e.paper ? " (paper)" : "";
  if (e.status !== "confirmed")
    return `${time} ${e.status === "failed" ? "❌" : "⏭"} ${esc(e.symbolIn)} → ${esc(e.symbolOut)} ${e.status}${mark}${e.reason && reasonMax ? `: ${esc(truncate(e.reason, reasonMax))}` : ""}${who}${tx(e.txUrl)}`;
  const got = e.amountOut === null ? esc(e.symbolOut) : `${e.atLeast ? "at least " : ""}${esc(e.amountOut)} ${esc(e.symbolOut)}`;
  return `${time} ✅ <b>${got}</b> for ${esc(e.amountIn)} ${esc(e.symbolIn)}${mark}${e.paidTo ? `, paid to ${esc(e.paidTo)}` : ""}${who}${tx(e.txUrl)}`;
}

const dayName = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** As many as fit under the picture whatever they say: a line cut away would be on no page. */
export const ACTIVITY_PAGE = 6;

export function activityScreen(entries: JournalEntry[], page: number, more: boolean, isPaper: boolean, now: Date): Screen {
  const texts = [120, 60, 30, 0].map((reasonMax) => activityText(entries, reasonMax, isPaper, now));
  return {
    text: texts.find((t) => visibleLength(t) <= CAPTION_MAX) ?? texts.at(-1) ?? "",
    keyboard: keyboard(pager(page, more ? page + 2 : page + 1, CB.activity), [back()]),
  };
}

function activityText(entries: JournalEntry[], reasonMax: number, isPaper: boolean, now: Date): string {
  const lines: string[] = [];
  let day = "";
  for (const e of entries) {
    if (dayName(e.at) !== day) {
      day = dayName(e.at);
      lines.push(`${lines.length ? "\n" : ""}<b>${esc(day)}</b>`);
    }
    lines.push(journalLine(e, reasonMax));
  }
  return join(
    header("🧾", "Activity", paper(isPaper)),
    lines.length ? lines.join("\n") : "Nothing yet. Deposits, buys and transfers show up here.",
    footer(`Times in UTC · ${esc(hhmm(now))}`),
  );
}

export interface DayView {
  /** The day the card is for. */
  day: Date;
  paper: boolean;
  totals: DayTotals;
  /** Newest first. */
  entries: JournalEntry[];
  /** Buys and transfers going on now; null on a day that is over, or when the owner doesn't want to hear of them. */
  running: { buys: number; transfers: number } | null;
  show: Pick<TelegramNotifications, "deposits" | "confirmations" | "failures">;
  /** The day before, for the owner who wants a daily summary. */
  summary: DailySummary | null;
}
export interface DailySummary extends DayTotals {
  pnlUsd: number | null;
  pnlPct: number | null;
}

export const isQuiet = (v: DayView) => v.entries.length === 0 && !v.running?.buys && !v.running?.transfers;

/** report, silent, one a day: every deposit, buy and transfer is a line in it instead of a message of its own. */
export function dayCard(v: DayView): string {
  const t = v.totals;
  const running = v.running
    ? [v.running.buys ? plural(v.running.buys, "buy") : null, v.running.transfers ? plural(v.running.transfers, "transfer") : null].filter(Boolean)
    : [];
  const facts = [
    v.show.deposits ? `Deposits: <b>${t.deposits}</b> · ${esc(usd(t.depositsUsd))}` : null,
    v.show.confirmations ? `Buys: <b>${t.buys}</b> · ${esc(usd(t.volumeUsd))} · fees ${esc(usd(t.feesUsd))}` : null,
    v.show.failures && t.failed > 0 ? `Failed: <b>${t.failed}</b>` : null,
    running.length ? `⏳ In progress: ${running.join(", ")}` : null,
  ].filter((x) => x !== null);
  const s = v.summary;
  const before = s
    ? join(
        `<b>Day before</b>\n${s.buys === 0 && s.deposits === 0 ? "Quiet" : `${plural(s.deposits, "deposit")} ${esc(usd(s.depositsUsd))} · ${plural(s.buys, "buy")} ${esc(usd(s.volumeUsd))} · fees ${esc(usd(s.feesUsd))}`}${s.failed ? ` · ${s.failed} failed` : ""}\nPnL, all time: <b>${esc(pnlText(s.pnlUsd, s.pnlPct))}</b>`,
      )
    : null;
  const top = join(header("📅", dayName(v.day), paper(v.paper)), isQuiet(v) ? "Nothing yet today." : facts.join("\n"));
  const lines: string[] = [];
  let room = DAY_MAX - visibleLength(top) - visibleLength(before ?? "");
  for (const [i, line] of v.entries.map((e) => journalLine(e)).entries()) {
    room -= visibleLength(line) + 1;
    if (room < 0) {
      lines.push(`… and ${v.entries.length - i} earlier`);
      break;
    }
    lines.push(line);
  }
  return join(top, lines.length ? `<blockquote expandable>${lines.join("\n")}</blockquote>` : null, before);
}

// ------------------------------------------------------------------ strategies

export interface StrategyItem {
  id: string;
  name: string;
  enabled: boolean;
  chainName: string;
}
const STRATEGIES_PAGE = 8;

export function strategiesScreen(list: StrategyItem[], page: number, now: Date): Screen {
  if (list.length === 0) return { text: join(header("🧭", "Strategies"), "No strategies yet. Create one in the admin panel."), keyboard: keyboard([back()]) };
  const pages = Math.ceil(list.length / STRATEGIES_PAGE);
  const at = Math.min(page, pages - 1);
  const shown = list.slice(at * STRATEGIES_PAGE, (at + 1) * STRATEGIES_PAGE);
  return {
    text: join(
      header("🧭", `Strategies${pages > 1 ? ` (${at + 1}/${pages})` : ""}`),
      shown.map((s) => `${s.enabled ? "🟢" : "⚪"} <b>${esc(truncate(s.name, 40))}</b> · ${esc(s.chainName)}: ${s.enabled ? "on" : "off"}`).join("\n"),
      footer(`Tap one to look at it or switch it · ${esc(hhmm(now))}`),
    ),
    keyboard: keyboard(
      ...shown.map((s) => [button(`${s.enabled ? "🟢" : "⚪"} ${truncate(s.name, 40)}`, CB.strategy(s.id))]),
      nextPrevious(at, pages, CB.strategiesPage),
      [back()],
    ),
  };
}

export interface StrategyView extends StrategyItem {
  basket: string;
  potUsd: number | null;
  potEmpty: boolean;
  waiting: string | null;
  next: Date | null;
  performance: { investedUsd: number; valueUsd: number | null; pnlUsd: number | null; pnlPct: number | null; buys: number } | null;
}

export function strategyScreen(s: StrategyView, now: Date): Screen {
  const p = s.performance;
  return {
    text: join(
      `<b>${s.enabled ? "🟢" : "⚪"} ${esc(truncate(s.name, 60))}</b>\n${esc(truncate(s.basket, 80))} · ${esc(s.chainName)}`,
      [
        `Now: <b>${s.enabled ? "on" : "off"}</b>`,
        `Pot: ${s.potEmpty ? "empty" : esc(usd(s.potUsd))}${s.waiting ? `, ${esc(truncate(s.waiting, 160))}` : ""}`,
        s.enabled && s.next ? `Next buy: ${localTime(s.next)}` : null,
      ]
        .filter(Boolean)
        .join("\n"),
      p && p.buys > 0
        ? `Worth <b>${esc(usd(p.valueUsd))}</b> for ${esc(usd(p.investedUsd))} paid\nPnL: <b>${esc(pnlText(p.pnlUsd, p.pnlPct))}</b> · ${plural(p.buys, "buy")}`
        : null,
      footer(`as of ${esc(hhmm(now))}`),
    ),
    keyboard: keyboard(
      [button(s.enabled ? "Turn off…" : "Turn on…", CB.toggleAsk(s.id))],
      [button("Refresh", CB.again(CB.strategy(s.id))), back(CB.strategies, "‹ Strategies")],
    ),
  };
}

export function toggleScreen(s: { id: string; name: string; enabled: boolean }, issuedSec: number): Screen {
  const next = !s.enabled;
  return {
    text: join(
      header("❓", next ? "Turn this strategy on?" : "Turn this strategy off?"),
      `<b>${esc(truncate(s.name, 80))}</b>\n${next ? "New deposits will fill its pot again and it will buy on schedule." : "New deposits stop filling its pot. Its open pot stays until you turn it back on."}`,
    ),
    keyboard: keyboard([
      button(next ? "Turn on" : "Turn off", CB.toggleDo(s.id, next, issuedSec), next ? "success" : "danger"),
      back(CB.strategy(s.id), "Cancel"),
    ]),
  };
}

export function killScreen(on: boolean, issuedSec: number): Screen {
  return on
    ? {
        text: join(
          header("🛑", "Emergency stop?"),
          "All new trades stop at once. Transactions already sent are still tracked.",
          footer("You can resume at any time."),
        ),
        keyboard: keyboard([button("Stop trading", CB.killDo(true, issuedSec), "danger"), button("Cancel", CB.cancel)]),
      }
    : {
        text: join(header("▶️", "Resume trading?"), "Strategies that are on will buy again with the next deposits and pots."),
        keyboard: keyboard([button("Resume trading", CB.killDo(false, issuedSec), "success"), button("Cancel", CB.cancel)]),
      };
}

// ------------------------------------------------------------------ deposit addresses

/**
 * Native coin a deposit address should hold before its first buy, the same rule as the admin panel:
 * on Solana every new token needs an account (about 0.003 SOL) on this wallet, and again at the
 * receiver when forwarding, plus about 0.005 SOL of fees; EVM chains need the configured reserve.
 * Never less than the reserve, so "low" here always agrees with the low-gas alert.
 */
export const SOL_ACCOUNT_LAMPORTS = 3_000_000n;
export const SOL_FEES_LAMPORTS = 5_000_000n;

export function gasNeed(p: { solana: boolean; native: bigint; reserve: bigint; tokens: number; forwarding: boolean }): { need: bigint; short: bigint } {
  const accounts = p.solana ? SOL_FEES_LAMPORTS + SOL_ACCOUNT_LAMPORTS * BigInt(p.tokens) * (p.forwarding ? 2n : 1n) : 0n;
  const need = accounts > p.reserve ? accounts : p.reserve;
  return { need, short: need > p.native ? need - p.native : 0n };
}

export interface AddressStrategy {
  name: string;
  enabled: boolean;
  /** Basket name, or "A → B" for a rotation. */
  basket: string;
  tokens: number;
}
export interface AddressGas {
  /** Formatted native balance. */
  balance: string;
  symbol: string;
  runway: number | null;
  /** Formatted amount to send first, or null when the address has enough. */
  topUp: string | null;
  /** New Solana token accounts the top-up pays for (0 on EVM). */
  newAccounts: number;
}
export interface AddressBlock {
  walletLabel: string;
  chainName: string;
  address: string;
  explorerUrl: string | null;
  strategies: AddressStrategy[];
  /** null: no key, the engine never pays gas from it; "unavailable": the RPC did not answer. */
  gas: AddressGas | "unavailable" | null;
}

const MAX_STRATEGIES_PER_ADDRESS = 4;

function addressLines(b: AddressBlock): string {
  const alone = b.strategies.length === 1 ? b.strategies[0]! : null;
  const running = b.strategies.some((s) => s.enabled);
  const lines = [
    `${alone ? "Strategy" : "Wallet"}: <b>${esc(truncate(alone?.name ?? b.walletLabel, 60))}</b> · ${esc(b.chainName)}`,
    `<code>${esc(b.address)}</code>`,
  ];
  if (alone) lines.push(`Buys: ${esc(truncate(alone.basket, 60))} · ${plural(alone.tokens, "token")}`);
  else if (b.strategies.length > 1) {
    lines.push(`Shared by ${b.strategies.length} strategies, each takes its share:`);
    for (const s of b.strategies.slice(0, MAX_STRATEGIES_PER_ADDRESS))
      lines.push(`• ${esc(truncate(s.name, 40))} → ${esc(truncate(s.basket, 40))} · ${plural(s.tokens, "token")}${s.enabled ? "" : " (off)"}`);
    if (b.strategies.length > MAX_STRATEGIES_PER_ADDRESS) lines.push(`… and ${b.strategies.length - MAX_STRATEGIES_PER_ADDRESS} more`);
  }
  if (b.strategies.length === 0) lines.push("⚠️ <b>No strategy — money sent here is not invested.</b>");
  else if (!running)
    lines.push(`⚠️ <b>${alone ? "Strategy is off" : "All strategies are off"} — money sent here is not invested</b> until you turn ${alone ? "it" : "one"} on.`);

  const g = b.gas;
  if (g === "unavailable") lines.push("Gas: couldn't check right now");
  else if (g) {
    const runway = g.runway === null ? "" : g.runway === 0 ? " · not enough for one swap" : ` · about ${plural(g.runway, "swap")}`;
    lines.push(`Gas: ${esc(g.balance)} ${esc(g.symbol)}${runway}`);
    if (g.topUp) {
      const why = g.newAccounts > 0 ? ` (fees and ${plural(g.newAccounts, "new token account")})` : " (fee reserve)";
      lines.push(`⛽ <b>Send ~${esc(g.topUp)} ${esc(g.symbol)} here first</b>${why}`);
    }
  }
  const explorer = link(b.explorerUrl, "Explorer");
  if (explorer) lines.push(explorer);
  return lines.join("\n");
}

/** One address a page, those that invest first: the address, what it buys and its gas, with a button that copies it. */
export function addressScreen(blocks: AddressBlock[], page: number, v: { paper: boolean }, now: Date): Screen {
  const tag = paper(v.paper);
  if (blocks.length === 0)
    return {
      text: join(header("📥", "Deposit addresses", tag), "No deposit addresses yet. Create a wallet in the admin panel → Wallets."),
      keyboard: keyboard([back()]),
    };
  const rank = (b: AddressBlock) => (b.strategies.some((s) => s.enabled) ? 0 : b.strategies.length ? 1 : 2);
  const ordered = [...blocks].sort((a, b) => rank(a) - rank(b));
  const at = Math.min(page, ordered.length - 1);
  const block = ordered[at]!; // `at` is within a list that is not empty
  return {
    text: join(
      `${header("📥", `Deposit address${ordered.length > 1 ? `es (${at + 1}/${ordered.length})` : ""}`, tag)}\nSend only this chain's coins and tokens to it.${v.paper ? "\nPaper mode: buys are simulated, deposits stay in the wallet." : ""}`,
      addressLines(block),
      footer(`as of ${esc(hhmm(now))}`),
    ),
    keyboard: keyboard([{ text: "Copy the address", copy_text: { text: block.address } }], nextPrevious(at, ordered.length, CB.addressesPage), [
      button("Refresh", CB.again(CB.addressesPage(at))),
      back(),
    ]),
  };
}

// ------------------------------------------------------------------ what needs the owner, agents, reports, help

export interface NeedsView {
  vaultLocked: boolean;
  books: Pick<BooksReport, "mismatches" | "stuck">;
  chainsDown: { name: string; error: string | null }[];
  /** Transfers between the owner's wallets that an agent asked for and only the owner may approve. */
  transferRequests: number;
}

function needsLines(v: NeedsView): string[] {
  return [
    ...(v.vaultLocked ? ["• The vault is locked: buying waits until you unlock it"] : []),
    ...v.books.mismatches.map(mismatchLine),
    ...stuckLines(v.books.stuck),
    ...(v.transferRequests ? [`• ${plural(v.transferRequests, "transfer")} between your wallets, asked for by an agent`] : []),
    ...v.chainsDown.map((c) => `• ${esc(c.name)} doesn't answer${c.error ? `: ${esc(truncate(c.error, 100))}` : ""}`),
  ];
}
export const countNeeds = (v: NeedsView) => needsLines(v).length;

export function needsScreen(v: NeedsView, now: Date): Screen {
  const lines = needsLines(v);
  return {
    text: join(
      header("🟡", "Needs you"),
      lines.length ? capped(lines, (l) => l) : "Nothing. Everything runs by itself.",
      footer(`${lines.length ? "Settle it in the admin panel → Home · " : "as of "}${esc(hhmm(now))}`),
    ),
    keyboard: keyboard([button("Refresh", CB.again(CB.needs)), back()]),
  };
}

export interface AgentsView {
  keys: { name: string; scope: string; lastUsedAt: Date | null }[];
  actions: { at: Date; key: string; what: string; ok: boolean }[];
}

export function agentsScreen(v: AgentsView, now: Date): Screen {
  const seen = (d: Date | null) => (d ? `last used ${dayName(d)} ${d.toISOString().slice(11, 16)}` : "never used");
  return {
    text: join(
      header("🤖", "AI agents"),
      v.keys.length
        ? v.keys
            .slice(0, 6)
            .map((k) => `• <b>${esc(truncate(k.name, 30))}</b> · ${esc(k.scope)}, ${esc(seen(k.lastUsedAt))}`)
            .join("\n")
        : "No API keys yet. An agent connects over MCP with a key from the admin panel → Settings.",
      v.actions.length
        ? `<b>What they changed last</b>\n${v.actions.map((a) => `${esc(dayName(a.at))} ${esc(a.at.toISOString().slice(11, 16))} ${a.ok ? "✅" : "⛔"} <code>${esc(truncate(a.what, 60))}</code> · ${esc(truncate(a.key, 20))}`).join("\n")}`
        : null,
      footer(`They can ask you here, and every send of theirs is told at once · ${esc(hhmm(now))}`),
    ),
    keyboard: keyboard([button("Refresh", CB.again(CB.agents)), back()]),
  };
}

export const REPORT_SWITCHES = {
  deposits: "Deposits",
  batches: "Work in progress",
  confirmations: "Buys and transfers",
  failures: "Problems",
  lowGas: "Low gas",
  dailySummary: "Daily summary",
} as const satisfies Partial<Record<keyof TelegramNotifications, string>>;
export type ReportSwitch = keyof typeof REPORT_SWITCHES;
export const isReportSwitch = (key: string): key is ReportSwitch => Object.hasOwn(REPORT_SWITCHES, key);

export function reportsScreen(n: TelegramNotifications): Screen {
  const keys = Object.keys(REPORT_SWITCHES).filter(isReportSwitch);
  const one = (k: ReportSwitch) => button(`${n[k] ? "✅" : "▫️"} ${REPORT_SWITCHES[k]}`, CB.reportSet(k, !n[k]));
  return {
    text: join(
      header("🔔", "Reports"),
      `Tap to switch. A new day starts at ${esc(n.dailySummaryAtUtc)} UTC.`,
      footer("Security notices, emergency stop and what agents send always come."),
    ),
    keyboard: keyboard(...[0, 2, 4].map((i) => keys.slice(i, i + 2).map(one)), [back()]),
  };
}

export const COMMANDS = [
  { command: "status", description: "The panel: state, pots, next buy" },
  { command: "portfolio", description: "What you hold and how it does" },
  { command: "activity", description: "Deposits, buys and transfers" },
  { command: "addresses", description: "Where to send money, with gas" },
  { command: "strategies", description: "Look at strategies, turn them on or off" },
  { command: "stop", description: "Emergency stop" },
  { command: "resume", description: "Resume trading" },
  { command: "help", description: "What this bot does" },
];

export function helpScreen(): Screen {
  return {
    text: join(
      header("ℹ️", "What this bot does"),
      "One panel, edited in place; one card a day with every deposit, buy and transfer; a message of its own only when something needs you.",
      COMMANDS.map((c) => `/${c.command} — ${esc(c.description)}`).join("\n"),
      footer("It never moves funds, shows keys or switches to live mode."),
    ),
    keyboard: keyboard([back()]),
  };
}

/** What a button or a command came to, shown above the screen that follows. */
export const outcome = {
  welcome: () => "🤖 <b>diversify is connected.</b> Reports go to this chat only.",
  unknown: () => "I only understand buttons and commands: /help",
  killSwitch: (on: boolean, changed: boolean) => `${on ? "🛑 <b>Emergency stop is ON</b>" : "▶️ <b>Trading resumed</b>"}${changed ? "" : " (it already was)"}`,
  killAlready: (on: boolean) => (on ? "Emergency stop is already on." : "Trading is already running."),
  toggled: (name: string, enabled: boolean, changed: boolean) =>
    `<b>${esc(truncate(name, 80))}</b> is now ${enabled ? "on" : "off"}${changed ? "" : " (it already was)"}`,
  overAllocated: (name: string, others: string[], percent: number) =>
    `<b>${esc(truncate(name, 80))}</b> stays off: with ${others.map((o) => `<b>${esc(truncate(o, 40))}</b>`).join(", ")} it would take ${percent}% of the same deposits. Lower the shares in the panel, or turn one off first.`,
  closed: (name: string) => `<b>${esc(truncate(name, 80))}</b> is closed: it can't be turned on again. Create a new strategy in the panel.`,
  cancelled: () => "Cancelled. Nothing changed.",
  expired: () => "This button has expired. Nothing changed.",
  gone: () => "This strategy no longer exists.",
};

// ------------------------------------------------------------------ an agent's question

/** An agent's words can't pass for the bot's: they stand in a quote under a header that names the key, and no number in them is one to call. */
const agentText = (text: string) => esc(text).replace(/(\+|\d{4})(?=\d)/g, "$1\u2060");

export function questionMessage(q: OwnerQuestion, key: string, now: Date): OutMessage {
  const minutes = Math.max(1, Math.round((Date.parse(q.expiresAt) - now.getTime()) / 60_000));
  return {
    silent: false,
    text: join(
      `<b>🤖 Agent “${esc(truncate(key, 40))}” asks</b>`,
      `<blockquote>${agentText(q.question)}</blockquote>`,
      footer(`Written by the agent, not by diversify. Your answer only goes back to it; never send it keys or passwords. Open for ${minutes} min`),
    ),
    keyboard: keyboard(...q.options.map((o, i) => [button(`💬 ${o}`, CB.answer(q.id, i))])),
  };
}

export function questionClosed(q: OwnerQuestion, key: string): string {
  return join(
    `<b>🤖 Agent “${esc(truncate(key, 40))}” asked</b>\n<blockquote>${agentText(q.question)}</blockquote>`,
    q.answer !== null ? `Your answer: <b>${agentText(q.answer)}</b>` : "Not answered in time.",
  );
}
