import { UNTRUSTED_NOTE, safeText, usd } from "../../format.ts";
import { covered } from "../args.ts";
import { spoken, words } from "./form.ts";
import type { Who } from "../perform.ts";
import { weightLines } from "../preview.ts";
import type { Question } from "../perform.ts";
import { bar, cut, pad, sparkline, width, wrap, type Theme } from "./text.ts";
import type { Act, Mood } from "@diversify/shared/mascot";
import { beside, mascot, roomBeside } from "./mascot.ts";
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

/** Mode first, then what fits: the address goes first, then who it is; the mode and a locked vault stay. */
export function statusText(t: Theme, s: State, columns = 200): string {
  const said = (parts: string[]) => {
    while (parts.length > 1 && width(parts.join(" · ")) > columns) parts.pop();
    return parts;
  };
  if (!s.who) return t.dim(cut(said([s.problem ?? "not connected", host(s.url)]).join(" · "), columns));
  const mode = modeText(t, s.who);
  const [, ...rest] = said([
    " ".repeat(width(mode)),
    s.who.vaultUnlocked ? "vault open" : "vault locked",
    s.who.kind === "owner" ? "owner" : `${s.who.scope} key`,
    host(s.url),
  ]);
  return `${mode}${rest.length > 0 ? t.dim(` · ${rest.join(" · ")}`) : ""}`;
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

/** How things stand, on the mascot's face. None of these moves: at the prompt a command is waited for. */
export function moodOfState(s: State): Mood {
  if (!s.who) return s.problem && !/not signed in/i.test(s.problem) ? "away" : "guest";
  if (s.who.killSwitch) return "alarm";
  return s.who.vaultUnlocked ? "rest" : "sleep";
}

/**
 * What is seen before the first command: the mascot and four lines, no frame. A laptop's terminal has 24 rows, and this is a greeting, not
 * a fixture: the app takes it away once something is asked (docs/design/cli.md, "The first screen").
 */
export function header(t: Theme, s: State, sum: Summary | null, columns: number, act: Act = { mood: moodOfState(s), ms: 0 }): string[] {
  const dot = t.dim(" · ");
  const aside = roomBeside(columns);
  const room = aside ?? columns;
  const bought = (pnl: boolean): string =>
    `${sum?.valueUsd == null ? t.dim("no price for what was") : t.bold(usd(sum.valueUsd))} bought${pnl && sum?.pnlUsd != null ? ` ${signed(t, sum.pnlUsd)}` : ""}${sum?.paper ? t.dim(" test") : ""}`;
  const parts = sum
    ? [
        ...(sum.walletsUsd === null ? [] : [`${t.bold(usd(sum.walletsUsd))} in wallets`]),
        ...(sum.investedUsd ? [bought(true)] : []),
        ...(sum.strategies === null ? [] : [`${sum.strategiesOn} of ${sum.strategies} strategies on`]),
      ]
    : [];
  // A sum is never cut in the middle: what does not fit is left out, the last first.
  while (parts.length > 1 && width(parts.join(dot)) > room) parts.pop();
  if (parts[0] === bought(true) && width(parts[0]) > room) parts[0] = bought(false);
  if (parts[0] && width(parts[0]) > room) parts.pop();
  const money = parts.join(dot);
  const [first, ...rest] = sum?.waiting ?? [];
  const next = first ? `${t.warn("›")} ${first}${rest.length > 0 ? t.dim(` · ${rest.length} more: /status`) : ""}` : "";
  // Mode, vault, rights and address are under the prompt all the time: said here only while there is no prompt to say them.
  const about = s.who ? [money, next].filter(Boolean) : [`${s.problem ? `${s.problem}${dot}` : ""}${t.dim(host(s.url))}`];
  const lines = [`${t.bold("Diversify")} ${t.dim(`v${pkg.version}`)}`, ...(about.length > 0 ? about : [t.dim("Type / for commands")])];
  // Level with the face: the first row is the tip of the head. Where there is no room for the mascot, no gap for it either.
  return ["", ...beside(mascot(t, act), aside === null ? lines : ["", ...lines], columns)];
}

/** What the tools add for a model; a person sees whose words they are by the « ». */
export const forPeople = (text: string): string =>
  text
    .replaceAll(UNTRUSTED_NOTE, "")
    // Said to an agent: a person has the live screen for that.
    .replace(/ Follow (?:them|it) with list_executions\./g, "")
    .trimEnd();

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
          `${t.bold(safeText(s.name, 40))} ${t.dim(safeText(s.chain, 20))}`,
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

/** What the owner agrees to, in words. Nothing is cut, and no secret is in it, wherever it came from. */
export function consentBody(q: Question, args: Record<string, unknown>, names: Record<string, string>, detail: string | null): string[] {
  const secrets = q.command.owner?.secrets ?? [];
  const amount = sentAmount(q, args, names.amount);
  const own = Object.entries(covered(args) as Record<string, unknown>).filter(
    ([k, v]) => v !== undefined && !["confirm", "idempotencyKey", ...(amount === null ? [] : ["unit"]), ...secrets].includes(k),
  );
  const label = (k: string) => words(k.replace(/Id$/, ""));
  const lines: string[] = [];
  if (q.write?.changes) {
    const said = (field: string, v: unknown) => (v === undefined ? "not set" : spoken(field, v));
    lines.push(
      ...(q.write.changes.length === 0
        ? ["Nothing would change."]
        : q.write.changes.flatMap((c) => {
            const weights = c.reset ? null : weightLines(c.from, c.to);
            return weights?.length ? weights : [`${words(c.field)}: ${said(c.field, c.from)} -> ${c.reset ? "the engine's default" : said(c.field, c.to)}`];
          })),
    );
  } else {
    // What the request holds beside what was typed (a slippage limit, the exchange): the owner agrees to that too.
    const typed = new Set(own.flatMap(([, v]) => (typeof v === "object" ? [] : [String(v)])));
    const body = q.write?.body;
    const added = Object.entries((typeof body === "object" && body !== null && !Array.isArray(body) ? covered(body) : {}) as Record<string, unknown>).filter(
      ([k, v]) =>
        !(k in args) &&
        !["confirm", "idempotencyKey", "clientRequestId", "planHash", ...secrets].includes(k) &&
        ["string", "number", "boolean"].includes(typeof v) &&
        !typed.has(String(v)),
    );
    const column = Math.max(0, ...[...own, ...added].map(([k]) => width(label(k))));
    lines.push(...own.map(([k, v]) => `${pad(label(k), column)}  ${(k === "amount" ? amount : null) ?? names[k] ?? spoken(k, v)}`));
    if (added.length > 0) lines.push(q.command.name === "api" ? "" : "Set by itself:", ...added.map(([k, v]) => `${pad(label(k), column)}  ${spoken(k, v)}`));
  }
  if (detail) lines.push("", ...detail.split("\n"));
  return lines;
}

/** What the engine gets where an amount can be written in two units: base units, whatever was typed. Null: the command has one way. */
function sentAmount(q: Question, args: Record<string, unknown>, name: string | undefined): string | null {
  const sent = (q.write?.body as { amount?: unknown } | undefined)?.amount;
  if (!("unit" in q.command.inputSchema) || typeof sent !== "string") return null;
  if (sent === "max") return name ?? "all there is";
  const whole = name ?? (args.unit === "token" ? safeText(String(args.amount), 100) : null);
  return whole === null ? `${safeText(sent, 100)} base units` : `${whole} (${safeText(sent, 100)} base units)`;
}

/** The request behind it, word for word. */
export const requestLines = (q: Question): string[] =>
  q.write ? [`Sends ${q.write.method} ${safeText(q.write.path, 300)}${q.write.body === undefined || q.write.changes ? "" : ` ${plain(q.write.body)}`}`] : [];

export const SHORTCUTS: [string, string][] = [
  ["/", "commands"],
  ["@", "a strategy, basket or wallet"],
  ["tab, →", "take what is offered"],
  ["shift + tab", "plan mode: send nothing"],
  ["ctrl + o", "the last answer in full"],
  ["pgup, wheel", "what was said before"],
  ["pgdn, pgup", "the rest of a long question"],
  ["shift + drag", "select with the mouse"],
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
