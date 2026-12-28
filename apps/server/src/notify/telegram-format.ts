/**
 * What the Telegram bot says on its own: alerts and security notices, in HTML parse mode, with the pieces every text is made of.
 * What it shows in place (the panel, the day's card) is in telegram-screens.ts. Pure functions over plain data, so the wording can
 * be tested without a bot.
 *
 * Message grammar (one per bot): bold header with one icon and 2-5 words, subject line, blank line,
 * body facts, blank line, italic footer with the time or the next step. Paper-mode trading messages
 * carry "PAPER" in the header so they can never be mistaken for real fills.
 */

import { CHAINS, formatUnits, type BooksMismatch, type StuckOperation, type StuckReason } from "@diversify/shared";

/** One action each: `callback_data`, or `copy_text` that puts its text on the clipboard. */
export interface InlineButton {
  text: string;
  callback_data?: string;
  copy_text?: { text: string };
  style?: "primary" | "success" | "danger";
}
export type InlineKeyboard = { inline_keyboard: InlineButton[][] };
export interface OutMessage {
  text: string;
  /** Pings only when the owner should look now (failures, low gas, emergency stop, vault). */
  silent: boolean;
  keyboard?: InlineKeyboard;
}

const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** Control, direction and blank characters, line ends included; the joiner inside an emoji stays. */
const UNSEEN = /(?:(?!\u200d)[\p{C}\p{Z}\u115f\u1160\u2800\u3164\uffa0]|\u034f)+/gu;
/** Where Telegram would see a link, a mention, a command or a tag by itself. */
const LINKED = /[@#$](?=[\p{L}_])|(?<!<)\/(?=[\p{L}_])|:(?=\/\/)|\.(?=\p{L})/gu;

/**
 * The one escaping function for HTML parse mode. Every interpolated value goes through it, because anyone can name a token and an API key
 * can name a strategy: the value stays on one line and is never a link (an invisible joiner breaks what Telegram would make one of).
 */
export function esc(value: unknown): string {
  return html(oneLine(value).replace(LINKED, "$&\u2060"));
}
/** For a rich message, whose text is not markup and is told to find no links. */
export const oneLine = (value: unknown): string => String(value).replace(UNSEEN, " ");

/** Only real web links become anchors; simulator explorers ("#tx/…") stay plain text. */
export function link(url: string | null | undefined, label: string): string {
  if (!url || !/^https:\/\//.test(url)) return "";
  return `<a href="${html(url)}">${esc(label)}</a>`;
}

export function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "n/a";
  const abs = Math.abs(v);
  const s = abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${v < 0 ? "-" : ""}$${s}`;
}

export function signedUsd(v: number): string {
  return `${v >= 0 ? "+" : ""}${usd(v)}`;
}

export function hhmm(d: Date): string {
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

export const paper = (isPaper: boolean) => (isPaper ? " · PAPER" : "");
/**
 * The mascot in place of a plain emoji: ids of the set t.me/addemoji/kit_629e24c4a2_by_hlixli_mosaic_bot (read back 2026-12-27). Telegram shows it when
 * the bot's owner has Premium and otherwise drops the tag by itself, which leaves the plain emoji.
 */
const mascot = (id: string, plain: string) => `<tg-emoji emoji-id="${id}">${plain}</tg-emoji>`;
const HELLO = mascot("5301122002801703234", "👋");
const LOCKED = mascot("5299022137456113333", "🔒");

export const header = (icon: string, title: string, tag = "") => `<b>${icon} ${title}${tag}</b>`;
export const footer = (text: string) => `<i>${text}</i>`;
export const join = (...blocks: (string | null | undefined | false)[]) => blocks.filter((b): b is string => typeof b === "string" && b.length > 0).join("\n\n");
const MAX_LIST = 12;
const MAX_NAME = 60;
const listed = (items: string[]) => esc(items.slice(0, MAX_LIST).join(", ")) + (items.length > MAX_LIST ? ` and ${items.length - MAX_LIST} more` : "");

export function capped<T>(items: T[], render: (item: T) => string): string {
  const lines = items.slice(0, MAX_LIST).map(render);
  if (items.length > MAX_LIST) lines.push(`… and ${items.length - MAX_LIST} more`);
  return lines.join("\n");
}

// ------------------------------------------------------------------ notifications

// callback_data: short, versioned by prefix, ≤ 64 bytes (UUID ids fit). Confirms carry the target state
// and the time they were issued, so a stale or repeated tap can't flip something the other way.
export const CB = {
  home: "hm",
  /** Home, read anew. */
  refresh: "s:r",
  portfolio: "p",
  wholePortfolio: "pa",
  activity: (page: number) => `ac:${page}`,
  strategies: "st:l",
  strategiesPage: (page: number) => `st:l:${page}`,
  strategy: (id: string) => `st:o:${id}`,
  toggleAsk: (id: string) => `st:t:${id}`,
  toggleDo: (id: string, enabled: boolean, issuedSec: number) => `st:y:${id}:${enabled ? 1 : 0}:${issuedSec.toString(36)}`,
  addresses: "a:l",
  addressesPage: (page: number) => `a:l:${page}`,
  needs: "nd",
  agents: "ag",
  reports: "r",
  reportSet: (key: string, on: boolean) => `r:${key}:${on ? 1 : 0}`,
  killAsk: (on: boolean) => `ks:a:${on ? 1 : 0}`,
  killDo: (on: boolean, issuedSec: number) => `ks:${on ? 1 : 0}:${issuedSec.toString(36)}`,
  cancel: "x",
  dismiss: "al:x",
  answer: (questionId: string, option: number) => `q:${questionId}:${option}`,
  /** The same screen from an alert: it opens in a panel of its own and the alert stays. */
  open: (screen: string) => `o:${screen}`,
  /** The same screen, read anew. */
  again: (screen: string) => `f:${screen}`,
};

const opens = (text: string, screen: string): InlineKeyboard => ({ inline_keyboard: [[{ text, callback_data: CB.open(screen) }]] });

export interface DepositItem {
  amount: string;
  symbol: string;
  usdValue: number | null;
  walletLabel: string;
  chainName: string;
  txUrl: string | null;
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

export interface FailureItem {
  what: string;
  reason: string;
  paper: boolean;
  txUrl: string | null;
}

/** incident, ping. A skip (a guard said no) is no news: it is only on the day's card. */
export function failuresMessage(strategy: string | null, chainName: string, items: FailureItem[], now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      `${header("❌", items.length === 1 ? "Trade failed" : `${items.length} trades failed`, paper(items.every((i) => i.paper)))}\n${strategy ? `${esc(strategy)} · ` : ""}${esc(chainName)}`,
      capped(items, (i) => `• ${esc(i.what)}: ${esc(truncate(i.reason, 300))}${i.txUrl ? ` · ${link(i.txUrl, "tx")}` : ""}`),
      footer(esc(hhmm(now))),
    ),
    keyboard: opens("Activity", CB.activity(0)),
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

export const transferRoute = (t: TransferItem) =>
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

export const mismatchLine = (m: BooksMismatch) => `• ${esc(m.strategyName ?? CHAINS[m.chain].name)}: ${coins(m)}${MISMATCH_TEXT[m.kind]}`;

/** One line per reason and strategy, however many wait. */
export function stuckLines(items: StuckOperation[]): string[] {
  const groups = new Map<string, StuckOperation[]>();
  for (const s of items) {
    const key = `${s.reason}:${s.strategyId ?? s.chain}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups.values()].map((g) => {
    const s = g[0]!; // no group is made empty
    return `• ${esc(s.strategyName ?? CHAINS[s.chain].name)}: ${g.length === 1 ? coins(s) : `${g.length} × `}${STUCK_TEXT[s.reason]}`;
  });
}

/** incident, ping: the scheduled check found books that don't agree. Said once, until they agree again. */
export function booksMismatchMessage(items: BooksMismatch[], now: Date): OutMessage {
  return {
    silent: false,
    text: join(header("🚨", "Books don't agree"), capped(items, mismatchLine), footer(`Look at it in the admin panel → Home · ${esc(hhmm(now))}`)),
    keyboard: opens("What needs me", CB.needs),
  };
}

/** action-needed: operations past their normal age. */
export function stuckMessage(items: StuckOperation[], now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("🟡", items.length === 1 ? "An operation needs you" : `${items.length} operations need you`),
      capped(stuckLines(items), (line) => line),
      footer(`Look at it in the admin panel → Home · ${esc(hhmm(now))}`),
    ),
    keyboard: opens("What needs me", CB.needs),
  };
}

/** An alert whose cause is gone is edited into one of these, and leaves the chat with the day. */
export const resolved = {
  vault: "🔓 Vault unlocked: buying goes on.",
  gas: (wallet: string) => `⛽ Gas is back on <b>${esc(wallet)}</b>.`,
  books: "✅ Books agree again.",
  stuck: "✅ Nothing is stuck any more.",
  transfer: "✅ The transfer no longer waits for you.",
  killSwitch: (on: boolean) => (on ? "🛑 Emergency stop is on." : "▶️ Trading runs again."),
};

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
    keyboard: opens("Deposit addresses", CB.addresses),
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
      `${header("📤", "API key sends funds", paper(s.paper))}\n${listed(s.items.map((i) => `${i.amount} ${i.symbol}`))} · ${esc(usd(s.usd))}`,
      `${esc(truncate(s.wallet, MAX_NAME))} → ${esc(s.recipient)}\nKey: ${esc(truncate(s.key, MAX_NAME))}`,
      footer(`${esc(usd(s.usedUsd))} of ${esc(usd(s.dailyUsd))} in 24 h. Not you? Send /stop · ${esc(hhmm(now))}`),
    ),
    keyboard: opens("Emergency stop…", CB.killAsk(true)),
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
      `${esc(truncate(f.wallet, MAX_NAME))} → ${esc(truncate(f.strategy, MAX_NAME))}\n${f.to.length ? `What it buys goes to ${listed(f.to)}\n` : ""}Key: ${esc(truncate(f.key, MAX_NAME))}`,
      footer(`Not in the daily limit. Not you? Send /stop · ${esc(hhmm(now))}`),
    ),
    keyboard: opens("Emergency stop…", CB.killAsk(true)),
  };
}

export function killSwitchMessage(on: boolean, by: string, now: Date): OutMessage {
  return on
    ? {
        silent: false,
        text: join(
          `${header("🛑", "Emergency stop is ON")}\nBy ${esc(by)}`,
          "No new trades run. Transactions already sent are still tracked.",
          footer(esc(hhmm(now))),
        ),
        keyboard: opens("Resume trading…", CB.killAsk(false)),
      }
    : {
        silent: false,
        text: join(`${header("▶️", "Trading resumed")}\nBy ${esc(by)}`, footer(esc(hhmm(now)))),
      };
}

export function vaultLockedMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(`${header(LOCKED, "Vault locked")}`, "Live signing is paused until you unlock the vault in the admin panel.", footer(esc(hhmm(now)))),
  };
}

/** The vault is locked and nobody locked it by hand: the server restarted. */
export function buyingWaitsMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(header(LOCKED, "Vault locked"), "Buying waits until you unlock it in the admin panel. Deposits are still counted.", footer(esc(hhmm(now)))),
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

/** A key that works from anywhere on the internet: the owner hears of each one the moment it exists. */
export function remoteKeyMessage(name: string, scope: string, now: Date): OutMessage {
  return {
    silent: false,
    text: join(
      header("🔑", "AI app connected over the internet"),
      `API key <b>${esc(name)}</b> (${esc(scope)}) was made. It works from any network.`,
      "Not you? Revoke it in the admin panel and press Emergency stop.",
      footer(esc(hhmm(now))),
    ),
  };
}

/** Coin that arrived with no visible transfer: it sits there until the owner invests it. */
export function unexplainedMessage(message: string, now: Date): OutMessage {
  return { silent: true, text: join(`${header("⚠️", "Unexplained arrival")}\n${esc(message)}`, footer(esc(hhmm(now)))) };
}

/** Telegram refused the text of a security notice: the owner hears that there was one. */
export function noticeLostMessage(now: Date): OutMessage {
  return {
    silent: false,
    text: join(header("🔑", "Security notice"), "It could not be shown here. Look at the events in the admin panel now.", footer(esc(hhmm(now)))),
  };
}

export function testMessage(now: Date): OutMessage {
  return { silent: false, text: join(header(HELLO, "Test message"), "Reports from diversify will arrive in this chat.", footer(esc(hhmm(now)))) };
}

// ------------------------------------------------------------------ commands

/** A valid bind code from an account whose username isn't the configured owner: say how to fix it, bind nothing. */
export function bindWrongAccountMessage(ownerUsername: string): OutMessage {
  return {
    silent: true,
    text: `This link is for ${/^\d+$/.test(ownerUsername) ? "the account with id " : "@"}${esc(ownerUsername)}. Open it from that account, or change the owner username in the admin panel → Integrations and get a new link.`,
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
    keyboard: opens("Emergency stop…", CB.killAsk(true)),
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

export function shortAddress(a: string): string {
  return a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

export function truncate(s: string, max: number): string {
  const chars = [...s]; // by character, so an emoji is never cut in half
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}
