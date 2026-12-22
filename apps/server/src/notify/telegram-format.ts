/**
 * Everything the Telegram bot shows: message texts (HTML parse mode) and inline keyboards.
 * Pure functions over plain data so the wording can be tested without a bot.
 *
 * Message grammar (one per bot): bold header with one icon and 2-5 words, subject line, blank line,
 * body facts, blank line, italic footer with the time or the next step. Paper-mode trading messages
 * carry "PAPER" in the header so they can never be mistaken for real fills.
 */

import { CHAINS, formatUnits, type BooksMismatch, type StuckOperation, type StuckReason } from "@diversify/shared";

export interface InlineButton {
  text: string;
  callback_data: string;
  style?: "primary" | "success" | "danger";
}
export type InlineKeyboard = { inline_keyboard: InlineButton[][] };
export interface OutMessage {
  text: string;
  /** Pings only when the owner should look now (failures, low gas, emergency stop, vault). */
  silent: boolean;
  keyboard?: InlineKeyboard;
}

/** The one escaping function for HTML parse mode. Every interpolated value goes through it. */
export function esc(value: unknown): string {
  return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Only real web links become anchors; simulator explorers ("#tx/…") stay plain text. */
export function link(url: string | null | undefined, label: string): string {
  if (!url || !/^https:\/\//.test(url)) return "";
  return `<a href="${esc(url)}">${esc(label)}</a>`;
}

export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  const s = abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${v < 0 ? "-" : ""}$${s}`;
}

function signedUsd(v: number): string {
  return `${v >= 0 ? "+" : ""}${usd(v)}`;
}

export function hhmm(d: Date): string {
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

const paper = (isPaper: boolean) => (isPaper ? " · PAPER" : "");
const header = (icon: string, title: string, tag = "") => `<b>${icon} ${title}${tag}</b>`;
const footer = (text: string) => `<i>${text}</i>`;
const join = (...blocks: (string | null | undefined | false)[]) => blocks.filter((b): b is string => typeof b === "string" && b.length > 0).join("\n\n");
const MAX_LIST = 12;

function capped<T>(items: T[], render: (item: T) => string): string {
  const lines = items.slice(0, MAX_LIST).map(render);
  if (items.length > MAX_LIST) lines.push(`… and ${items.length - MAX_LIST} more`);
  return lines.join("\n");
}

// ------------------------------------------------------------------ notifications

export interface DepositItem {
  amount: string;
  symbol: string;
  usdValue: number | null;
  walletLabel: string;
  chainName: string;
  txUrl: string | null;
  pending: boolean;
  simulated: boolean;
}

/** status-change, silent. Several deposits arriving together become one message. */
export function depositMessage(items: DepositItem[], now: Date): OutMessage {
  const simulated = items.every((d) => d.simulated);
  const tag = simulated ? " · SIMULATED" : "";
  if (items.length === 1) {
    const d = items[0]!;
    return {
      silent: true,
      text: join(
        `${header("💰", "Deposit received", tag)}\n<b>${esc(d.amount)} ${esc(d.symbol)}</b> · ${esc(usd(d.usdValue))}`,
        [`Wallet: <b>${esc(d.walletLabel)}</b>`, `Chain: ${esc(d.chainName)}`, d.pending ? "Status: waiting for confirmations" : null]
          .filter(Boolean)
          .join("\n"),
        footer([link(d.txUrl, "Transaction"), esc(hhmm(now))].filter(Boolean).join(" · ")),
      ),
    };
  }
  const total = items.every((d) => d.usdValue !== null) ? items.reduce((s, d) => s + (d.usdValue ?? 0), 0) : null;
  return {
    silent: true,
    text: join(
      `${header("💰", `${items.length} deposits received`, tag)}\nTotal: <b>${esc(usd(total))}</b>`,
      capped(
        items,
        (d) => `• ${esc(d.amount)} ${esc(d.symbol)} (${esc(usd(d.usdValue))}) → ${esc(d.walletLabel)}${d.txUrl ? ` · ${link(d.txUrl, "tx")}` : ""}`,
      ),
      footer(esc(hhmm(now))),
    ),
  };
}

/** Deposits first seen too late to be invested by themselves: the owner has to act, so it is not silent. */
export function lateDepositMessage(items: DepositItem[], now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("⚠️", items.length === 1 ? "Late deposit: not invested" : `${items.length} late deposits: not invested`),
      capped(
        items,
        (d) =>
          `• <b>${esc(d.amount)} ${esc(d.symbol)}</b> (${esc(usd(d.usdValue))}) → ${esc(d.walletLabel)} · ${esc(d.chainName)}${d.txUrl ? ` · ${link(d.txUrl, "tx")}` : ""}`,
      ),
      "Seen too long after arriving, so nothing is bought with it by itself. To invest it: panel → Strategies → Use wallet balance.",
      footer(esc(hhmm(now))),
    ),
  };
}

export interface BatchLeg {
  symbol: string;
  weightPct: number | null;
  usdValue: number | null;
}
export interface BatchInfo {
  strategy: string;
  basket: string;
  chainName: string;
  totalUsd: number | null;
  legs: BatchLeg[];
  paper: boolean;
  simulated: boolean;
}

/** progress-card, silent: what the scheduler just queued. */
export function batchMessage(b: BatchInfo, now: Date): OutMessage {
  return {
    silent: true,
    text: join(
      `${header("🧺", "Batch planned", paper(b.paper))}\n${esc(b.strategy)} → ${esc(b.basket)} · ${esc(b.chainName)}`,
      `Total: <b>${esc(usd(b.totalUsd))}</b>\n${capped(b.legs, (l) => `• ${esc(l.symbol)}${l.weightPct !== null ? ` ${esc(l.weightPct)}%` : ""}${l.usdValue !== null ? ` · ${esc(usd(l.usdValue))}` : ""}`)}`,
      footer(`${b.paper ? "Paper mode: quotes only, no funds move" : "Swaps are being sent"}${b.simulated ? " (simulated deposit)" : ""} · ${esc(hhmm(now))}`),
    ),
  };
}

export interface BuyItem {
  amountIn: string;
  symbolIn: string;
  amountOut: string;
  symbolOut: string;
  route: string | null;
  feeUsd: number | null;
  txUrl: string | null;
  paper: boolean;
  /** The swap paid this recipient itself (no forward follows): its label or short address. */
  paidTo?: string | null;
  /** false: the receipt couldn't prove the amount, so amountOut is the guaranteed minimum. */
  measured?: boolean;
}

/** status-change, silent. All legs of one batch confirmed close together arrive as one message. */
export function buysMessage(strategy: string | null, chainName: string, items: BuyItem[], now: Date): OutMessage {
  const isPaper = items.every((i) => i.paper);
  const title = items.length === 1 ? "Buy confirmed" : `${items.length} buys confirmed`;
  const fees = items.every((i) => i.feeUsd !== null) ? items.reduce((s, i) => s + (i.feeUsd ?? 0), 0) : null;
  return {
    silent: true,
    text: join(
      `${header("✅", title, paper(isPaper))}\n${strategy ? `${esc(strategy)} · ` : ""}${esc(chainName)}`,
      capped(items, (i) => {
        const meta = [
          i.route ? esc(i.route) : null,
          i.paidTo ? `paid straight to ${esc(i.paidTo)}` : null,
          i.feeUsd !== null ? `fee ${esc(usd(i.feeUsd))}` : null,
          link(i.txUrl, "tx") || null,
        ]
          .filter(Boolean)
          .join(" · ");
        return `• ${esc(i.amountIn)} ${esc(i.symbolIn)} → <b>${i.measured === false ? "at least " : ""}${esc(i.amountOut)} ${esc(i.symbolOut)}</b>${meta ? `\n  ${meta}` : ""}`;
      }),
      footer(`${items.length > 1 && fees !== null ? `Fees ${esc(usd(fees))} · ` : ""}${esc(hhmm(now))}`),
    ),
  };
}

export interface FailureItem {
  what: string;
  reason: string;
  skipped: boolean;
  paper: boolean;
  txUrl: string | null;
}

/** incident: a failure pings; skips alone (a guard said no) stay silent. */
export function failuresMessage(strategy: string | null, chainName: string, items: FailureItem[], now: Date): OutMessage {
  const failed = items.filter((i) => !i.skipped).length;
  const isPaper = items.every((i) => i.paper);
  const title =
    failed === 0
      ? items.length === 1
        ? "Buy skipped"
        : `${items.length} buys skipped`
      : items.length === 1
        ? "Trade failed"
        : `${failed} of ${items.length} trades failed`;
  return {
    silent: failed === 0,
    text: join(
      `${header(failed === 0 ? "⚠️" : "❌", title, paper(isPaper))}\n${strategy ? `${esc(strategy)} · ` : ""}${esc(chainName)}`,
      capped(items, (i) => `• ${esc(i.what)}${i.skipped ? " (skipped)" : ""}: ${esc(truncate(i.reason, 300))}${i.txUrl ? ` · ${link(i.txUrl, "tx")}` : ""}`),
      footer(`${failed ? "Details in the admin panel → Activity" : "Nothing was spent on skipped legs"} · ${esc(hhmm(now))}`),
    ),
  };
}

/** What a bridge operation moves, read from its row. */
export interface TransferItem {
  /** The strategy whose money moves (a lane transfer); null for a bridge the owner made. */
  strategy: string | null;
  amount: string;
  symbol: string;
  /** The coin that arrives, when it is not the one that leaves. */
  destSymbol: string;
  fromChain: string;
  toChain: string;
}

const transferRoute = (t: TransferItem) =>
  `<b>${esc(t.amount)} ${esc(t.symbol)}</b> · ${esc(t.fromChain)} → ${esc(t.toChain)}${t.destSymbol !== t.symbol ? ` (as ${esc(t.destSymbol)})` : ""}`;

/** incident, ping: a bridge stopped with money possibly in transit and waits for the owner (lane transfer or manual). */
export function bridgeRecoveryMessage(t: TransferItem, reason: string, now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("🚨", t.strategy ? "Lane transfer needs you" : "Bridge needs you")}\n${t.strategy ? `${esc(t.strategy)} · ` : ""}${esc(t.fromChain)} → ${esc(t.toChain)}`,
      `Amount: <b>${esc(t.amount)} ${esc(t.symbol)}</b>\nWhy: ${esc(truncate(reason, 300))}`,
      "The money may be in transit. The engine has stopped moving it.",
      footer(`${t.strategy ? "Resolve it" : "Look at it"} in the admin panel → Activity › Transfers · ${esc(hhmm(now))}`),
    ),
  };
}

const STUCK_TEXT: Record<StuckReason, string> = {
  outcome_unknown: "sent, but nobody can tell whether it landed",
  unconfirmed: "sent, not confirmed for a long time",
  not_sent: "signed, not sent",
  vault_locked: "waits for the vault",
  needs_gas: "waits for network fees",
  waiting: "waits longer than usual",
  not_delivered: "bought, but not sent to its address",
  transfer_needs_owner: "a transfer waits for you",
  transfer_slow: "a transfer takes longer than usual",
  scan_failing: "deposits can't be read",
  scan_waits_transfer: "deposits wait until a transfer is over; if it has stopped, mark it as lost",
  scan_waits_own_transfer: "deposits wait until your transfer is over; if it has stopped, open it to see why",
  deposits_unchecked: "some blocks weren't checked for deposits",
  deposits_left: "deposits not added to a strategy",
};
const MISMATCH_TEXT: Record<BooksMismatch["kind"], string> = {
  unexplained: "the books can't place it",
  orphaned: "left out of the pot",
  shortfall: "missing on the wallet",
};
const coins = (x: { amount: string | null; decimals: number | null; symbol: string | null; asset: string | null }) =>
  x.amount === null
    ? ""
    : `<b>${esc(x.decimals === null ? x.amount : formatUnits(x.amount, x.decimals, 6))} ${esc(x.symbol ?? truncate(x.asset ?? "", 10))}</b> · `;

/** incident, ping: the scheduled check found books that don't agree. Said once, until they agree again. */
export function booksMismatchMessage(items: BooksMismatch[], now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("🚨", "Books don't agree"),
      capped(items, (m) => `• ${esc(m.strategyName ?? CHAINS[m.chain].name)}: ${coins(m)}${MISMATCH_TEXT[m.kind]}`),
      footer(`Look at it in the admin panel → Home · ${esc(hhmm(now))}`),
    ),
  };
}

export function booksAgreeMessage(now: Date): OutMessage {
  return { silent: true, text: join(header("✅", "Books agree again"), footer(esc(hhmm(now)))) };
}

/** action-needed: operations past their normal age. One line per reason and strategy, however many wait. */
export function stuckMessage(items: StuckOperation[], now: Date): OutMessage {
  const groups = new Map<string, StuckOperation[]>();
  for (const s of items) {
    const key = `${s.reason}:${s.strategyId ?? s.chain}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return {
    silent: false,
    text: join(
      header("🟡", items.length === 1 ? "An operation needs you" : `${items.length} operations need you`),
      capped([...groups.values()], (g) => {
        const s = g[0]!; // no group is made empty
        return `• ${esc(s.strategyName ?? CHAINS[s.chain].name)}: ${g.length === 1 ? coins(s) : `${g.length} × `}${STUCK_TEXT[s.reason]}`;
      }),
      footer(`Look at it in the admin panel → Home · ${esc(hhmm(now))}`),
    ),
  };
}

/** action-needed: a stretch of a chain no node keeps any more was never read for deposits. */
export function uncheckedRangeMessage(
  r: { wallet: string; address: string; chain: string; from: string; to: string; above?: string[] },
  now: Date,
): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("⚠️", "Deposits not checked")}\n${esc(r.wallet)} · ${esc(r.chain)}`,
      `<code>${esc(r.address)}</code>\nBlocks ${esc(r.from)} to ${esc(r.to)} are gone from every node.${r.above?.length ? `\nMore than the books know: <b>${esc(r.above.join(", "))}</b>` : ""}`,
      footer(`Sent money there meanwhile? Admin panel → Wallets → Use wallet balance · ${esc(hhmm(now))}`),
    ),
  };
}

/** action-needed: a strategy's first lane transfer waits for the owner's approval of its quote (ADR 0005). */
export function laneProposalMessage(t: TransferItem, now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("🟡", "Lane transfer waits for you")}
${esc(t.strategy ?? "Strategy")}`,
      transferRoute(t),
      footer(`Its first move between chains: approve it once in the admin panel → Home › Needs you · ${esc(hhmm(now))}`),
    ),
  };
}

/** status-change, silent. Lane transfers that start in the same moment arrive as one message. */
export function laneStartedMessage(items: TransferItem[], now: Date): OutMessage {
  if (items.length === 1) {
    const t = items[0]!;
    return {
      silent: true,
      text: join(
        `${header("🔀", "Lane transfer started")}\n${esc(t.strategy ?? "Strategy")}`,
        transferRoute(t),
        footer(`Between the strategy's own chains; nothing to do · ${esc(hhmm(now))}`),
      ),
    };
  }
  return {
    silent: true,
    text: join(
      header("🔀", `${items.length} lane transfers started`),
      capped(items, (t) => `• ${esc(t.strategy ?? "Strategy")}: ${transferRoute(t)}`),
      footer(`Between the strategies' own chains; nothing to do · ${esc(hhmm(now))}`),
    ),
  };
}

export type LaneEnd = "delivered" | "refunded" | "failed" | "retrying";
export interface LaneEndItem extends TransferItem {
  /** What was credited, in the coin it was credited in (delivered, refunded). */
  received?: string | null;
  receivedSymbol?: string | null;
  /** Why it failed. */
  reason?: string | null;
}

/** status-change, silent: how one lane transfer ended. */
export function laneFinishedMessage(end: LaneEnd, t: LaneEndItem, now: Date): OutMessage {
  const subject = esc(t.strategy ?? "Strategy");
  const got = t.received ? `<b>${esc(t.received)} ${esc(t.receivedSymbol ?? t.destSymbol)}</b>` : null;
  const time = esc(hhmm(now));
  switch (end) {
    case "delivered":
      return {
        silent: true,
        text: join(
          `${header("✅", "Lane transfer delivered")}\n${subject}`,
          [transferRoute(t), got ? `Arrived: ${got}` : null].filter(Boolean).join("\n"),
          footer(`Now in its pot on ${esc(t.toChain)} · ${time}`),
        ),
      };
    case "refunded":
      return {
        silent: true,
        text: join(
          `${header("↩️", "Lane transfer refunded")}\n${subject}`,
          [transferRoute(t), got ? `Back on ${esc(t.fromChain)}: ${got}` : null].filter(Boolean).join("\n"),
          footer(`The money is owed to the ${esc(t.toChain)} lane again · ${time}`),
        ),
      };
    case "failed":
      return {
        silent: true,
        text: join(
          `${header("⚠️", "Lane transfer failed")}\n${subject}`,
          [transferRoute(t), t.reason ? `Why: ${esc(truncate(t.reason, 300))}` : null].filter(Boolean).join("\n"),
          footer(`Its money is back in the pot · ${time}`),
        ),
      };
    case "retrying":
      return {
        silent: true,
        text: join(`${header("🔁", "Lane transfer didn't go through, trying again")}\n${subject}`, transferRoute(t), footer(`Nothing was lost · ${time}`)),
      };
  }
}

export interface LowGasInfo {
  walletLabel: string;
  chainName: string;
  address: string;
  balance: string;
  reserve: string;
  symbol: string;
  runway: number | null;
}

/** alert-threshold, ping. One alert per crossing; the caller holds the cool-down. */
export function lowGasMessage(g: LowGasInfo, now: Date): OutMessage {
  const runway = g.runway === null ? "unknown" : g.runway === 0 ? "not enough for one swap" : `about ${g.runway} swap${g.runway === 1 ? "" : "s"}`;
  return {
    silent: false,
    text: join(
      `${header("⛽", `Low gas on ${esc(g.walletLabel)}`)}\n${esc(g.chainName)} · <code>${esc(shortAddress(g.address))}</code>`,
      `Balance: <b>${esc(g.balance)} ${esc(g.symbol)}</b>\nReserve: ${esc(g.reserve)} ${esc(g.symbol)}\nRunway: ${esc(runway)}`,
      footer(`Top up ${esc(g.symbol)} so buys keep running · ${esc(hhmm(now))}`),
    ),
  };
}

/** action-needed: an API key moves money out. Always sent, always with sound: the owner can stop it (it waits its turn, or the next one does). */
export function keySendMessage(
  s: {
    key: string;
    wallet: string;
    recipient: string;
    items: { amount: string; symbol: string }[];
    usd: number;
    usedUsd: number;
    dailyUsd: number;
    paper: boolean;
  },
  now: Date,
): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("📤", "API key sends funds", paper(s.paper))}\n${esc(s.items.map((i) => `${i.amount} ${i.symbol}`).join(", "))} · ${esc(usd(s.usd))}`,
      `${esc(s.wallet)} → ${esc(s.recipient)}\nKey: ${esc(s.key)}`,
      footer(`${esc(usd(s.usedUsd))} of ${esc(usd(s.dailyUsd))} in 24 h. Not you? Send /stop · ${esc(hhmm(now))}`),
    ),
  };
}

/** action-needed: an API key puts free money into a strategy, outside the daily limit for sends. As loud as a send. */
export function keyFundMessage(
  f: { key: string; wallet: string; strategy: string; item: { amount: string; symbol: string }; to: string[]; paper: boolean },
  now: Date,
): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("📥", "API key funds a strategy", paper(f.paper))}\n${esc(`${f.item.amount} ${f.item.symbol}`)}`,
      `${esc(f.wallet)} → ${esc(f.strategy)}\n${f.to.length ? `What it buys goes to ${esc(f.to.join(", "))}\n` : ""}Key: ${esc(f.key)}`,
      footer(`Not in the daily limit. Not you? Send /stop · ${esc(hhmm(now))}`),
    ),
  };
}

export function killSwitchMessage(on: boolean, by: string, now: Date): OutMessage {
  return on
    ? {
        silent: false,
        text: join(
          `${header("🛑", "Emergency stop is ON")}\nBy ${esc(by)}`,
          "No new trades run. Transactions already sent are still tracked.",
          footer(`Send /resume to trade again · ${esc(hhmm(now))}`),
        ),
      }
    : {
        silent: false,
        text: join(`${header("▶️", "Trading resumed")}\nBy ${esc(by)}`, footer(esc(hhmm(now)))),
      };
}

export function vaultLockedMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(`${header("🔒", "Vault locked")}`, "Live signing is paused until you unlock the vault in the admin panel.", footer(esc(hhmm(now)))),
  };
}

/** The vault is locked and nobody locked it by hand: the server restarted. */
export function buyingWaitsMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(header("🔒", "Vault locked"), "Buying waits until you unlock it in the admin panel. Deposits are still counted.", footer(esc(hhmm(now)))),
  };
}

/** Security notice: a sign-in wallet was linked to or unlinked from the owner account. */
export function signInWalletMessage(linked: boolean, kind: string, address: string, now: Date): OutMessage {
  const chain = kind === "solana" ? "Solana" : "Ethereum";
  return {
    silent: false,
    text: join(
      header("🔑", linked ? "Sign-in wallet linked" : "Sign-in wallet removed"),
      `${chain} <code>${esc(shortAddress(address))}</code> ${linked ? "can now sign in to the admin panel." : "can no longer sign in."}`,
      linked ? "Not you? Remove it in the admin panel and press Emergency stop." : "",
      footer(esc(hhmm(now))),
    ),
  };
}

export interface DailySummary {
  paper: boolean;
  deposits: number;
  depositsUsd: number;
  buys: number;
  volumeUsd: number;
  feesUsd: number;
  failed: number;
  pnlUsd: number | null;
  pnlPct: number | null;
}

/** report-kpi, silent, one per day. */
export function dailySummaryMessage(s: DailySummary, now: Date): OutMessage {
  const conclusion =
    s.buys === 0 && s.deposits === 0 ? "A quiet day" : s.failed > 0 ? `${s.failed} failed trade${s.failed === 1 ? "" : "s"} need a look` : "Everything ran";
  const pnl = s.pnlUsd === null ? "n/a" : `${signedUsd(s.pnlUsd)}${s.pnlPct !== null ? ` (${s.pnlPct >= 0 ? "+" : ""}${s.pnlPct.toFixed(1)}%)` : ""}`;
  return {
    silent: true,
    text: join(
      `${header("📊", "Daily summary", paper(s.paper))}\n${esc(conclusion)}`,
      [
        `Deposits: <b>${s.deposits}</b> · ${esc(usd(s.depositsUsd))}`,
        `Buys: <b>${s.buys}</b> · ${esc(usd(s.volumeUsd))}`,
        `Fees: ${esc(usd(s.feesUsd))}`,
        `Failed: ${s.failed}`,
        `PnL, all time: <b>${esc(pnl)}</b>`,
      ].join("\n"),
      footer(`Last 24 hours, as of ${esc(now.toISOString().slice(0, 10))} ${esc(hhmm(now))}`),
    ),
  };
}

export function testMessage(now: Date): OutMessage {
  return { silent: false, text: join(header("👋", "Test message"), "Reports from diversify will arrive in this chat.", footer(esc(hhmm(now)))) };
}

// ------------------------------------------------------------------ commands

export const COMMANDS = [
  { command: "status", description: "Mode, emergency stop, chains, pots" },
  { command: "addresses", description: "Where to send money, with gas" },
  { command: "strategies", description: "Turn strategies on or off" },
  { command: "stop", description: "Emergency stop" },
  { command: "resume", description: "Resume trading" },
  { command: "help", description: "What this bot does" },
];

export function welcomeMessage(): OutMessage {
  return {
    silent: true,
    text: join(
      `${header("🤖", "diversify is connected")}\nReports go to this chat only.`,
      COMMANDS.map((c) => `/${c.command} — ${esc(c.description.toLowerCase())}`).join("\n"),
      footer("Choose which reports you get in the admin panel → Integrations."),
    ),
  };
}

export function helpMessage(): OutMessage {
  return {
    silent: true,
    text: join(
      header("ℹ️", "What this bot does"),
      "It reports deposits, batches, buys, transfers between chains, failures, low gas and a daily summary, and lets you pause things.\n\n" +
        COMMANDS.map((c) => `/${c.command} — ${esc(c.description.toLowerCase())}`).join("\n"),
      footer("It never moves funds, shows keys or switches to live mode."),
    ),
  };
}

/** A valid bind code from an account whose username isn't the configured owner: say how to fix it, bind nothing. */
export function bindWrongAccountMessage(ownerUsername: string): OutMessage {
  return {
    silent: true,
    text: `This link is for @${esc(ownerUsername)}. Open it from that account, or change the owner username in the admin panel → Integrations and get a new link.`,
  };
}

/** Security notice to the bound chat: the panel made a link that hands the bot to whoever opens it. */
export function bindLinkIssuedMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("🔑", "New bind link issued"),
      "Whoever opens it takes over this bot. Not you? Send /stop, then sign out other sessions in the admin panel.",
      footer(esc(hhmm(now))),
    ),
  };
}

/** Security notice to the chat that has just lost the bot. */
export function chatUnboundMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("🔑", "This chat is disconnected"),
      "Reports no longer come here. Not you? Check the admin panel now: sign out other sessions and change the master password.",
      footer(esc(hhmm(now))),
    ),
  };
}

export function unknownMessage(): OutMessage {
  return { silent: true, text: "I only understand commands. Send /help to see them." };
}

export interface StatusView {
  paper: boolean;
  killSwitch: boolean;
  vaultUnlocked: boolean;
  chains: { name: string; healthy: boolean; error: string | null }[];
  strategies: { name: string; enabled: boolean; potUsd: number | null; potEmpty: boolean; waiting: string | null }[];
  lastBuys: { at: Date; text: string; paper: boolean }[];
}

export function statusMessage(v: StatusView, now: Date): OutMessage {
  const chains = v.chains.length
    ? capped(v.chains, (c) => `• ${esc(c.name)}: ${c.healthy ? "ok" : `down${c.error ? ` (${esc(truncate(c.error, 80))})` : ""}`}`)
    : "No chains enabled";
  const pots = v.strategies.length
    ? capped(
        v.strategies,
        (s) =>
          `• ${esc(s.name)} (${s.enabled ? "on" : "off"}): ${s.potEmpty ? "pot empty" : `pot ${esc(usd(s.potUsd))}`}${s.waiting ? `, ${esc(truncate(s.waiting, 80))}` : ""}`,
      )
    : "No strategies yet";
  const buys = v.lastBuys.length ? v.lastBuys.map((b) => `• ${esc(hhmm(b.at))} ${esc(b.text)}${b.paper ? " (paper)" : ""}`).join("\n") : "None yet";
  return {
    silent: true,
    text: join(
      `${header("📟", "Status", v.paper ? " · PAPER" : " · LIVE")}\nEmergency stop: <b>${v.killSwitch ? "ON" : "off"}</b> · Vault: ${v.vaultUnlocked ? "unlocked" : "locked"}`,
      `<b>Chains</b>\n${chains}`,
      `<b>Pots</b>\n${pots}`,
      `<b>Last buys</b>\n${buys}`,
      footer(`as of ${esc(hhmm(now))}`),
    ),
    keyboard: {
      inline_keyboard: [
        [
          { text: "Refresh", callback_data: CB.statusRefresh },
          { text: "Strategies", callback_data: CB.strategies },
          { text: "Addresses", callback_data: CB.addresses },
        ],
      ],
    },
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

/** A message stays well under Telegram's 4096 characters; blocks are never split across messages. */
const ADDRESS_MESSAGE_BUDGET = 3500;
const MAX_STRATEGIES_PER_ADDRESS = 6;

function tokensLabel(n: number): string {
  return `${n} token${n === 1 ? "" : "s"}`;
}

function addressBlock(b: AddressBlock): string {
  const alone = b.strategies.length === 1 ? b.strategies[0]! : null;
  const running = b.strategies.some((s) => s.enabled);
  const title = `<b>${esc(truncate(alone?.name ?? b.walletLabel, 60))}</b> · ${esc(b.chainName)}`;
  const lines = [title, `<code>${esc(b.address)}</code>`];
  if (alone) {
    lines.push(`Buys: ${esc(truncate(alone.basket, 60))} · ${tokensLabel(alone.tokens)}`);
  } else if (b.strategies.length > 1) {
    lines.push(`Shared by ${b.strategies.length} strategies, each takes its share:`);
    for (const s of b.strategies.slice(0, MAX_STRATEGIES_PER_ADDRESS)) {
      lines.push(`• ${esc(truncate(s.name, 40))} → ${esc(truncate(s.basket, 40))} · ${tokensLabel(s.tokens)}${s.enabled ? "" : " (off)"}`);
    }
    if (b.strategies.length > MAX_STRATEGIES_PER_ADDRESS) lines.push(`… and ${b.strategies.length - MAX_STRATEGIES_PER_ADDRESS} more`);
  }
  if (b.strategies.length === 0) lines.push("⚠️ <b>No strategy — money sent here is not invested.</b>");
  else if (!running)
    lines.push(`⚠️ <b>${alone ? "Strategy is off" : "All strategies are off"} — money sent here is not invested</b> until you turn ${alone ? "it" : "one"} on.`);

  const g = b.gas;
  if (g === "unavailable") lines.push("Gas: couldn't check right now");
  else if (g) {
    const runway = g.runway === null ? "" : g.runway === 0 ? " · not enough for one swap" : ` · about ${g.runway} swap${g.runway === 1 ? "" : "s"}`;
    lines.push(`Gas: ${esc(g.balance)} ${esc(g.symbol)}${runway}`);
    if (g.topUp) {
      const why = g.newAccounts > 0 ? ` (fees and ${g.newAccounts} new token account${g.newAccounts === 1 ? "" : "s"})` : " (fee reserve)";
      lines.push(`⛽ <b>Send ~${esc(g.topUp)} ${esc(g.symbol)} here first</b>${why}`);
    }
  }
  const explorer = link(b.explorerUrl, "Explorer");
  if (explorer) lines.push(explorer);
  return lines.join("\n");
}

/**
 * /addresses: one block per deposit address, those that invest first. Long lists are split into
 * several messages at block boundaries, numbered in the header; the last one carries the footer.
 */
export function addressesMessages(blocks: AddressBlock[], v: { paper: boolean }, now: Date): OutMessage[] {
  const tag = paper(v.paper);
  if (blocks.length === 0) {
    return [
      {
        silent: true,
        text: join(header("📥", "Deposit addresses", tag), "No deposit addresses yet. Create a wallet in the admin panel → Wallets."),
        keyboard: { inline_keyboard: [[{ text: "Refresh", callback_data: CB.addresses }]] },
      },
    ];
  }
  const rank = (b: AddressBlock) => (b.strategies.some((s) => s.enabled) ? 0 : b.strategies.length ? 1 : 2);
  const ordered = [...blocks].sort((a, b) => rank(a) - rank(b));
  const intro = `Send only ${blocks.length === 1 ? "this chain's" : "each chain's"} coins and tokens to its address.${v.paper ? "\nPaper mode: buys are simulated, deposits stay in the wallet." : ""}`;
  const foot = footer(`Tap an address to copy it · ${esc(hhmm(now))}`);
  const pages: string[][] = [[]];
  let size = intro.length + foot.length + 80;
  for (const block of ordered.map(addressBlock)) {
    const page = pages[pages.length - 1]!;
    if (page.length > 0 && size + block.length + 2 > ADDRESS_MESSAGE_BUDGET) {
      pages.push([]);
      size = foot.length + 80;
    }
    pages[pages.length - 1]!.push(block);
    size += block.length + 2;
  }
  return pages.map((page, i) => {
    const last = i === pages.length - 1;
    const part = pages.length > 1 ? ` (${i + 1}/${pages.length})` : "";
    return {
      silent: true,
      text: join(`${header("📥", `Deposit addresses${part}`, tag)}${i === 0 ? `\n${intro}` : ""}`, ...page, last ? foot : null),
      ...(last ? { keyboard: { inline_keyboard: [[{ text: "Refresh", callback_data: CB.addresses }]] } } : {}),
    };
  });
}

// callback_data: short, versioned by prefix, ≤ 64 bytes (UUID ids fit). Confirms carry the target state
// and the time they were issued, so a stale or repeated tap can't flip something the other way.
export const CB = {
  statusRefresh: "s:r",
  strategies: "st:l",
  addresses: "a:l",
  toggleAsk: (id: string) => `st:t:${id}`,
  toggleDo: (id: string, enabled: boolean, issuedSec: number) => `st:y:${id}:${enabled ? 1 : 0}:${issuedSec.toString(36)}`,
  killDo: (on: boolean, issuedSec: number) => `ks:${on ? 1 : 0}:${issuedSec.toString(36)}`,
  cancel: "x",
};

export function strategiesMessage(list: { id: string; name: string; enabled: boolean; chainName: string }[], now: Date): OutMessage {
  if (list.length === 0) {
    return { silent: true, text: join(header("🧭", "Strategies"), "No strategies yet. Create one in the admin panel.") };
  }
  const shown = list.slice(0, 20);
  return {
    silent: true,
    text: join(
      header("🧭", "Strategies"),
      capped(list, (s) => `• <b>${esc(s.name)}</b> · ${esc(s.chainName)}: ${s.enabled ? "on" : "off"}`),
      footer(`Tap one to turn it on or off · ${esc(hhmm(now))}`),
    ),
    keyboard: {
      inline_keyboard: [
        ...shown.map((s) => [{ text: `${s.enabled ? "Turn off" : "Turn on"}: ${truncate(s.name, 40)}`, callback_data: CB.toggleAsk(s.id) }]),
        [{ text: "Refresh", callback_data: CB.strategies }],
      ],
    },
  };
}

export function toggleConfirmMessage(s: { id: string; name: string; enabled: boolean }, issuedSec: number): OutMessage {
  const next = !s.enabled;
  return {
    silent: true,
    text: join(
      header("❓", next ? "Turn this strategy on?" : "Turn this strategy off?"),
      `<b>${esc(s.name)}</b>\n${next ? "New deposits will fill its pot again and it will buy on schedule." : "New deposits stop filling its pot. Its open pot stays until you turn it back on."}`,
    ),
    keyboard: {
      inline_keyboard: [
        [
          { text: next ? "Turn on" : "Turn off", callback_data: CB.toggleDo(s.id, next, issuedSec), style: next ? "success" : "danger" },
          { text: "Cancel", callback_data: CB.strategies },
        ],
      ],
    },
  };
}

export function killConfirmMessage(on: boolean, issuedSec: number): OutMessage {
  return on
    ? {
        silent: true,
        text: join(
          header("🛑", "Emergency stop?"),
          "All new trades stop at once. Transactions already sent are still tracked.",
          footer("You can resume with /resume."),
        ),
        keyboard: {
          inline_keyboard: [
            [
              { text: "Stop trading", callback_data: CB.killDo(true, issuedSec), style: "danger" },
              { text: "Cancel", callback_data: CB.cancel },
            ],
          ],
        },
      }
    : {
        silent: true,
        text: join(header("▶️", "Resume trading?"), "Strategies that are on will buy again with the next deposits and pots."),
        keyboard: {
          inline_keyboard: [
            [
              { text: "Resume trading", callback_data: CB.killDo(false, issuedSec), style: "success" },
              { text: "Cancel", callback_data: CB.cancel },
            ],
          ],
        },
      };
}

/** Outcome lines: the confirm message is edited into one of these and loses its buttons. */
export const outcome = {
  killSwitch: (on: boolean, changed: boolean, now: Date) =>
    `${on ? "🛑 <b>Emergency stop is ON</b>" : "▶️ <b>Trading resumed</b>"}${changed ? "" : " (it already was)"}\n<i>${esc(hhmm(now))}</i>`,
  toggled: (name: string, enabled: boolean, changed: boolean, now: Date) =>
    `<b>${esc(name)}</b> is now ${enabled ? "on" : "off"}${changed ? "" : " (it already was)"}\n<i>${esc(hhmm(now))}</i>`,
  overAllocated: (name: string, others: string[], percent: number) =>
    `<b>${esc(name)}</b> stays off: with ${others.map((o) => `<b>${esc(o)}</b>`).join(", ")} it would take ${percent}% of the same deposits. Lower the shares in the panel, or turn one off first.`,
  closed: (name: string) => `<b>${esc(name)}</b> is closed: it can't be turned on again. Create a new strategy in the panel.`,
  cancelled: () => "Cancelled. Nothing changed.",
  expired: () => "This button has expired. Send the command again.",
  gone: () => "This strategy no longer exists.",
};

export function shortAddress(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
