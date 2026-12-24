import { fieldsOf, friendlyOf, type Field } from "../args.ts";
import { isAutoConfirm } from "../help.ts";
import { commandOf } from "../names.ts";
import type { Command } from "../owner-commands.ts";
import type { Who } from "../perform.ts";
import { mayUse } from "../perform.ts";
import { bareOf } from "../resolve.ts";
import { sortWords, splitLine } from "../words.ts";
import { SHORT } from "../short.ts";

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

export const quoted = (value: string): string => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`);

/** How a word without an option is best written: quotes only where the line would read it otherwise. */
export const bareText = (name: string): string => (/^[\p{L}\p{N}_.+&%/:]+(?: [\p{L}\p{N}_.+&%/:][\p{L}\p{N}_.+&%/:-]*)*$/u.test(name) ? name : quoted(name));

export interface Hint {
  /** Where the text it completes starts. */
  from: number;
  kind: "command" | "option" | "value" | "mention";
  entries?: Entry[];
  options?: Field[];
  /** The field whose value is being typed; for a mention, none. */
  field?: Field | undefined;
  command?: Command | undefined;
  /** The value stands alone, without its option: a name, which may have several words. */
  bare?: boolean;
  typed: string;
}

/** Options as they are offered: the way a person would say them. One typed further than that stays itself: --slippage-bps is not percent. */
export const offered = (f: Field, command: Command, typed = ""): { option: string; percent: boolean } => {
  const friendly = friendlyOf(f, fieldsOf(command.inputSchema));
  return friendly?.option.startsWith(typed) ? friendly : { option: f.option, percent: false };
};

/** What could be typed at the cursor. */
export function hintAt(line: string, at: number, entries: readonly Entry[]): Hint | null {
  const head = line.slice(0, at);
  const { words, open } = splitLine(head);
  // Inside a word, or among those of a name, what is offered would leave the rest of it standing.
  const after = line.slice(at);
  if (open || /^\S/.test(after)) return null;
  const fresh = head === "" || /\s$/.test(head);
  const current = fresh ? { text: "", start: at, end: at } : words.at(-1)!;
  const done = fresh ? words : words.slice(0, -1);
  if (done.length === 0)
    return current.text.startsWith("/")
      ? { from: current.start, kind: "command", typed: current.text.slice(1), entries: match(entries, current.text.slice(1)) }
      : null;
  const entry = findEntry(entries, done[0]!.text);
  // /watch takes a strategy too, as get-strategy does.
  const command = entry?.own === "watch" ? entries.find((e) => e.command?.name === "get_strategy")?.command : entry?.command;
  if (!command) return null;
  const fields = fieldsOf(command.inputSchema);
  const secrets = command.owner?.secrets ?? [];
  if (current.text.startsWith("@")) return { from: current.start, kind: "mention", typed: current.text.slice(1), command };
  const before = fields.find((f) => [f.option, friendlyOf(f, fields)?.option].includes(done.at(-1)?.text));
  if (before && !(before.types.size === 1 && before.types.has("boolean")))
    return { from: current.start, kind: "value", field: before, typed: current.text, command };
  const { main } = bareOf(command);
  const { used, bare } = sortWords(done.slice(1), fields);
  const preset = Object.keys(entry?.preset ?? {});
  const options = fields.filter(
    (f) =>
      !used.has(f.name) &&
      !isAutoConfirm(f) &&
      !(f === main && bare.length > 0) &&
      !preset.includes(f.name) &&
      !secrets.includes(f.name) &&
      [f.option, offered(f, command).option].some((o) => o.startsWith(current.text)),
  );
  // A name goes on only where nothing stands between its words: options typed among them must not be replaced with it.
  const whole = bare.length === 0 || !done.slice(1).some((w) => w.start > bare[0]!.start && !bare.includes(w));
  if (main && whole && !/^\s+[^\s-]/.test(after) && !used.has(main.name) && !current.text.startsWith("-") && (main.required || bare.length > 0 || !fresh)) {
    const from = bare[0]?.start ?? current.start;
    const typed = [...bare, ...(fresh ? [] : [current])].map((w) => w.text).join(" ") + (fresh && bare.length > 0 ? " " : "");
    // Only the options when the name is there already: the prompt knows the names.
    return { from, kind: "value", field: main, bare: true, typed, options: fresh && entry?.own !== "watch" ? options : [], command };
  }
  if (entry?.own === "watch") return null;
  if (fresh || current.text.startsWith("-")) return { from: current.start, kind: "option", typed: current.text, options, command };
  return null;
}
