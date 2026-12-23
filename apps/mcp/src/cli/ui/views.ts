import { UNTRUSTED_NOTE, safeText, usd } from "../../format.ts";
import { spoken, words } from "./form.ts";
import type { Who } from "../perform.ts";
import type { Question } from "../perform.ts";
import { bar, box, cut, pad, sparkline, width, wrap, type Theme } from "./text.ts";
import pkg from "../../../package.json" with { type: "json" };

/** What the welcome box and the line under the prompt are drawn from; null is "not known", never zero. */
export interface State {
  url: string;
  who: Who | null;
  /** Why there is no answer, in a word. */
  problem: string | null;
}

export const host = (url: string): string => new URL(url).host;

/** The mode in one coloured word: the thing to know before anything else. */
export function modeText(t: Theme, who: Who): string {
  if (who.killSwitch) return t.bad(t.bold("STOPPED"));
  return who.tradingMode === "live" ? t.bad(t.bold("LIVE")) : t.good("TEST");
}

export function statusText(t: Theme, s: State): string {
  if (!s.who) return t.dim(`${s.problem ?? "not connected"} · ${host(s.url)}`);
  const parts = [s.who.vaultUnlocked ? "vault open" : "vault locked", s.who.kind === "owner" ? "owner" : `${s.who.scope} key`, host(s.url)];
  return `${modeText(t, s.who)}${t.dim(` · ${parts.join(" · ")}`)}`;
}

export interface Summary {
  walletsUsd: number | null;
  investedUsd: number | null;
  valueUsd: number | null;
  pnlUsd: number | null;
  paper: boolean;
  strategiesOn: number | null;
  strategies: number | null;
  /** What waits for the owner, most urgent first. */
  waiting: string[];
}

const signed = (t: Theme, n: number): string => (n >= 0 ? t.good(`+${usd(n)}`) : t.bad(`-${usd(-n)}`));

export function welcome(t: Theme, s: State, sum: Summary | null, columns: number): string[] {
  const outer = Math.min(columns, 100);
  const inner = outer - 4;
  const left = [
    "",
    t.bold(s.who ? "Welcome back" : "Welcome"),
    "",
    ...(s.who
      ? [
          `${modeText(t, s.who)} ${s.who.tradingMode === "live" ? "real money" : "trading, nothing real is spent"}`,
          t.dim(`Vault ${s.who.vaultUnlocked ? "open" : "locked"} · ${s.who.kind === "owner" ? "signed in as the owner" : `${s.who.scope} key`}`),
        ]
      : [t.dim(s.problem ?? "Not signed in: /login")]),
    t.dim(host(s.url)),
    "",
  ];
  const money = sum
    ? [
        t.accent(t.bold("Your money")),
        `In wallets   ${sum.walletsUsd === null ? t.dim("not known yet") : t.bold(usd(sum.walletsUsd))}`,
        ...(sum.investedUsd
          ? [
              `Bought       ${sum.valueUsd === null ? t.dim("no price") : usd(sum.valueUsd)}${sum.pnlUsd === null ? "" : `  ${signed(t, sum.pnlUsd)}`}${sum.paper ? t.dim("  test") : ""}`,
            ]
          : []),
        ...(sum.strategies === null ? [] : [`Strategies   ${sum.strategiesOn} of ${sum.strategies} on`]),
        "",
        t.accent(t.bold(sum.waiting.length > 0 ? "Waits for you" : "Tips")),
        ...(sum.waiting.length > 0 ? sum.waiting.slice(0, 3) : ["Type / for commands, ? for shortcuts", "Shift+Tab: see what would happen, send nothing"]),
      ]
    : [t.accent(t.bold("Tips")), "Type / for commands, ? for shortcuts", "/login to sign in, /status to check"];
  const title = `${t.bold("diversify")} ${t.dim(`v${pkg.version}`)}`;
  if (inner < 70) return box([...left.slice(1, -1), "", ...money], outer, t.accent, title);
  const wide = Math.floor(inner * 0.42);
  const rows = Math.max(left.length, money.length);
  return box(
    Array.from({ length: rows }, (_, i) => `${pad(cut(left[i] ?? "", wide), wide)} ${t.accent("│")} ${money[i] ?? ""}`),
    outer,
    t.accent,
    title,
  );
}

/** What the tools add for a model; a person sees whose words they are by the « ». */
export const forPeople = (text: string): string => text.replaceAll(UNTRUSTED_NOTE, "").trimEnd();

interface Holding {
  symbol: string | null;
  token: string;
  valueUsd: number | null;
  investedUsd: number | null;
}
interface Portfolio {
  walletsUsd: number | null;
  totals: { mode: string; investedUsd: number | null; currentValueUsd: number | null; pnlUsd: number | null } | null;
  strategies: {
    name: string;
    chain: string;
    mode: string;
    investedUsd: number | null;
    currentValueUsd: number | null;
    pnlUsd: number | null;
    pnlPct: number | null;
    holdings: Holding[];
  }[];
}

/** Pieces of one line, going on in the next where the window is too narrow for them. */
function flow(parts: readonly string[], gap: string, columns: number): string[] {
  const lines: string[] = [];
  for (const part of parts.filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && width(last + gap + part) <= columns) lines[lines.length - 1] = last + gap + part;
    else lines.push(last === undefined ? part : `  ${part}`);
  }
  return lines;
}

/** The portfolio as bars: per strategy, its assets by value, with the part of the strategy each one is. */
export function portfolioView(t: Theme, data: Record<string, unknown>, columns: number): string[] {
  const p = data as unknown as Portfolio;
  const known = (n: number | null | undefined): string => (n === null || n === undefined ? t.dim("no price") : usd(n));
  const totals = p.totals;
  const lines = flow(
    [
      `${t.bold(known(p.walletsUsd))} in wallets`,
      totals?.investedUsd ? `${known(totals.currentValueUsd)} of it bought for ${known(totals.investedUsd)}` : "",
      totals?.mode === "paper" ? t.warn("test money") : "",
    ],
    "  ",
    columns,
  );
  const size = Math.max(8, Math.min(30, columns - 52));
  for (const s of p.strategies ?? []) {
    const worth = s.holdings.reduce((n, h) => n + (h.valueUsd ?? 0), 0);
    const pct = s.pnlPct === null ? "" : t.dim(` ${s.pnlPct >= 0 ? "+" : ""}${s.pnlPct.toFixed(2)}%`);
    lines.push(
      "",
      ...flow(
        [
          `${t.bold(safeText(s.name, 40))} ${t.dim(s.chain)}`,
          known(s.currentValueUsd),
          s.pnlUsd === null ? "" : signed(t, s.pnlUsd) + pct,
          s.mode === "paper" ? t.dim("test") : "",
        ],
        "  ",
        columns,
      ),
    );
    for (const h of [...s.holdings].sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1))) {
      const share = h.valueUsd === null || worth === 0 ? null : h.valueUsd / worth;
      const name = pad(cut(safeText(h.symbol ?? h.token, 20), 10), 10);
      lines.push(`  ${name} ${pad(known(h.valueUsd), 12)} ${share === null ? "" : `${pad(`${(share * 100).toFixed(1)}%`, 6)} ${t.accent(bar(share, size))}`}`);
    }
  }
  return lines;
}

/** The engine's own words on the history, under its curve. */
export function historyView(t: Theme, data: Record<string, unknown>, text: string, columns: number): string[] {
  const series = ((data.series as { valueUsd: number | null }[] | undefined) ?? []).map((p) => p.valueUsd);
  const known = series.filter((v) => v !== null);
  if (known.length < 2) return wrap(text, columns);
  return [
    `${t.dim(usd(Math.min(...known)))} ${t.accent(sparkline(series, Math.min(60, columns - 26)))} ${t.dim(usd(Math.max(...known)))}`,
    t.dim("lowest and highest value of what was bought, not the profit"),
    "",
    ...wrap(text, columns),
  ];
}

const plain = (v: unknown): string => (typeof v === "string" ? safeText(v, 2_000) : safeText(JSON.stringify(v) ?? "not set", 2_000));

/** What the owner agrees to: what was asked for, then the request itself. Nothing is cut: an address is read to its end. */
export function consentBody(t: Theme, q: Question, args: Record<string, unknown>, names: Record<string, string>, detail: string | null): string[] {
  const own = Object.entries(args).filter(([k, v]) => v !== undefined && k !== "confirm" && k !== "idempotencyKey");
  const label = (k: string) => words(k.replace(/Id$/, ""));
  const column = Math.max(0, ...own.map(([k]) => width(label(k))));
  const lines: string[] = [];
  if (q.write?.changes) {
    lines.push(
      ...(q.write.changes.length === 0
        ? ["Nothing would change."]
        : q.write.changes.map((c) => `${c.field}: ${plain(c.from)} -> ${c.reset ? "the engine's default" : plain(c.to)}`)),
    );
  } else lines.push(...own.map(([k, v]) => `${pad(label(k), column)}  ${names[k] ?? spoken(k, v)}`));
  if (detail) lines.push("", ...detail.split("\n"));
  if (q.write)
    lines.push("", `Sends ${q.write.method} ${safeText(q.write.path, 300)}${q.write.body === undefined || q.write.changes ? "" : ` ${plain(q.write.body)}`}`);
  if (q.level === "spend") {
    lines.push("");
    if (q.command.name === "set_trading_mode") lines.push("REAL MONEY: from now on the engine buys with it.");
    else if (q.who === null) lines.push("This moves money, or lets it move.");
    else if (q.who.tradingMode === "live") lines.push("REAL MONEY: live trading is on.");
    else lines.push("Test mode: simulated, nothing real is sent.");
  }
  return lines.map((l) => (l.startsWith("REAL MONEY") ? t.bad(t.bold(l)) : l));
}

export const SHORTCUTS: [string, string][] = [
  ["/", "commands"],
  ["@", "a strategy, basket or wallet"],
  ["tab", "complete"],
  ["shift + tab", "plan mode: send nothing"],
  ["ctrl + o", "the last answer in full"],
  ["ctrl + r", "search what you typed"],
  ["↑ ↓", "earlier lines"],
  ["\\ + enter", "new line"],
  ["esc", "stop, close, clear"],
  ["ctrl + l", "redraw"],
  ["ctrl + z", "suspend"],
  ["ctrl + c twice", "leave"],
];

export function shortcuts(t: Theme, columns: number): string[] {
  const each = 42;
  const across = Math.max(1, Math.min(3, Math.floor(columns / each)));
  const rows = Math.ceil(SHORTCUTS.length / across);
  return Array.from({ length: rows }, (_, r) =>
    Array.from({ length: across }, (_c, c) => SHORTCUTS[r + c * rows])
      .filter((x) => x !== undefined)
      .map(([key, what]) => pad(`  ${key} ${t.dim(`for ${what}`)}`, each))
      .join("")
      .trimEnd(),
  );
}
