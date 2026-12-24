import { fieldsOf, type Field } from "../args.ts";
import { commandOf } from "../names.ts";
import type { Command } from "../owner-commands.ts";
import type { Who } from "../perform.ts";
import { mayUse } from "../perform.ts";

/** What the interactive mode does itself. */
export type Own = "help" | "login" | "logout" | "status" | "clear" | "exit" | "news" | "watch";

/** One line of the "/" menu. */
export interface Entry {
  word: string;
  title: string;
  command?: Command | undefined;
  /** Arguments a short name stands for. */
  preset?: Record<string, unknown> | undefined;
  own?: Own | undefined;
}

const OWN: Entry[] = [
  { word: "watch", title: "See buys and sends step by step, as they happen", own: "watch" },
  { word: "help", title: "Shortcuts and every command", own: "help" },
  { word: "status", title: "Who you are, the engine, the mode, the vault", own: "status" },
  { word: "login", title: "Sign in: in the panel or with an API key", own: "login" },
  { word: "logout", title: "Sign out of this engine", own: "logout" },
  { word: "news", title: "Show or hide what happens on the engine", own: "news" },
  { word: "clear", title: "Clear the screen", own: "clear" },
  { word: "exit", title: "Leave", own: "exit" },
];

/** Short names for people. The full names are the contract; these may change (docs/design/cli.md, "Two layers of names"). */
const SHORT: [word: string, tool: string, title?: string, preset?: Record<string, unknown>][] = [
  ["portfolio", "get_portfolio", "What you hold, what it cost, what it is worth"],
  ["history", "get_portfolio_history", "Value over time, and what made the result"],
  ["overview", "get_overview", "The engine at a glance"],
  ["strategies", "list_strategies"],
  ["baskets", "list_baskets"],
  ["wallets", "list_wallets"],
  ["deposits", "list_deposits"],
  ["buys", "list_executions", "Recent buys and transfers"],
  ["events", "list_events"],
  ["problems", "get_error_report"],
  ["market", "get_market_status"],
  ["stop", "emergency_stop", "Stop buying now"],
  ["resume", "resume_trading"],
  ["unlock", "unlock_vault"],
  ["lock", "lock_vault"],
  ["send", "withdraw", "Send from a wallet to an address"],
  ["swap", "trade", "Buy or swap now from a wallet"],
  ["live", "set_trading_mode", "Switch to real trading", { mode: "live" }],
  ["paper", "set_trading_mode", "Switch to test trading", { mode: "paper" }],
  ["keys", "list_api_keys"],
  ["sessions", "list_sessions"],
];

/** The menu for whoever is signed in: what they may not do is left out. */
export function entriesFor(commands: readonly Command[], who: Who | null): Entry[] {
  const mine = commands.filter((c) => mayUse(who, c));
  const short = SHORT.flatMap(([word, tool, title, preset]) => {
    const command = mine.find((c) => c.name === tool);
    return command ? [{ word, title: title ?? command.title, command, preset }] : [];
  });
  const [watch, ...own] = OWN;
  return [
    ...short.slice(0, 1),
    watch!,
    ...short.slice(1),
    ...own,
    ...mine.map((command) => ({ word: commandOf(command.name), title: command.title, command })),
  ];
}

/** How well a name answers what was typed: less is better, null is not at all. */
function rank(entry: Entry, typed: string): number | null {
  const { word } = entry;
  if (word === typed) return 0;
  if (word.startsWith(typed)) return 1;
  if (word.split("-").some((part) => part.startsWith(typed))) return 2;
  const title = entry.title.toLowerCase();
  if (typed.length > 1 && title.split(/\W+/).some((part) => part.startsWith(typed))) return 3;
  if (typed.length > 1 && word.includes(typed)) return 4;
  // Letters in order, as in "gst" for get-strategy.
  let from = 0;
  for (const letter of typed) {
    from = word.indexOf(letter, from) + 1;
    if (from === 0) return null;
  }
  return typed.length > 1 ? 5 : null;
}

export function match(entries: readonly Entry[], typed: string): Entry[] {
  const query = typed.toLowerCase();
  if (query === "") return [...entries];
  const found = entries.map((entry, i) => ({ entry, i, r: rank(entry, query) })).filter((x) => x.r !== null);
  found.sort((a, b) => a.r! - b.r! || a.i - b.i);
  // A short name and the full name of the same thing: the better one is enough.
  const seen = new Set<string>();
  return found
    .filter(({ entry, r }) => {
      const same = entry.command ? `${entry.command.name} ${JSON.stringify(entry.preset ?? {})}` : entry.word;
      if (seen.has(same) && r! > 1) return false;
      seen.add(same);
      return true;
    })
    .map((x) => x.entry);
}

export const findEntry = (entries: readonly Entry[], typed: string): Entry | undefined => {
  const word = typed.replace(/^\//, "").toLowerCase();
  return entries.find((e) => e.word === word) ?? entries.find((e) => e.command?.name === word);
};

export interface Word {
  text: string;
  start: number;
  end: number;
}

/** Splits a line as a shell would: quotes and backslashes, nothing else. `open`: a quote was not closed. */
export function splitLine(line: string): { words: Word[]; open: boolean } {
  const words: Word[] = [];
  let now: Word | null = null;
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === quote) quote = "";
      else if (c === "\\" && quote === '"' && /["\\]/.test(line[i + 1] ?? "")) now!.text += line[++i];
      else now!.text += c;
    } else if (/\s/.test(c)) {
      if (now) words.push({ ...now, end: i });
      now = null;
    } else {
      now ??= { text: "", start: i, end: i };
      if (c === '"' || c === "'") quote = c;
      else if (c === "\\" && i + 1 < line.length) now.text += line[++i];
      else now.text += c;
    }
  }
  if (now) words.push({ ...now, end: line.length });
  return { words, open: quote !== "" };
}

export const quoted = (value: string): string => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

export interface Hint {
  /** Where the text it completes starts. */
  from: number;
  kind: "command" | "option" | "value" | "mention";
  entries?: Entry[];
  options?: Field[];
  /** The field whose value is being typed; for a mention, none. */
  field?: Field | undefined;
  command?: Command | undefined;
  typed: string;
}

/** What could be typed at the cursor. */
export function hintAt(line: string, at: number, entries: readonly Entry[]): Hint | null {
  const head = line.slice(0, at);
  const { words, open } = splitLine(head);
  if (open) return null;
  const fresh = head === "" || /\s$/.test(head);
  const current = fresh ? { text: "", start: at, end: at } : words.at(-1)!;
  const done = fresh ? words : words.slice(0, -1);
  if (done.length === 0)
    return current.text.startsWith("/")
      ? { from: current.start, kind: "command", typed: current.text.slice(1), entries: match(entries, current.text.slice(1)) }
      : null;
  const command = findEntry(entries, done[0]!.text)?.command;
  if (!command) return null;
  const fields = fieldsOf(command.inputSchema);
  const secrets = command.owner?.secrets ?? [];
  if (current.text.startsWith("@")) return { from: current.start, kind: "mention", typed: current.text.slice(1), command };
  const before = fields.find((f) => f.option === done.at(-1)?.text);
  if (before && !(before.types.size === 1 && before.types.has("boolean")))
    return { from: current.start, kind: "value", field: before, typed: current.text, command };
  if (fresh || current.text.startsWith("-")) {
    const used = new Set(done.map((w) => w.text));
    const options = fields.filter((f) => !used.has(f.option) && !secrets.includes(f.name) && f.option.startsWith(current.text));
    return { from: current.start, kind: "option", typed: current.text, options, command };
  }
  return null;
}
