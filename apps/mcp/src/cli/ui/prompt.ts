import { edit, EMPTY, insert, layout, lineOf, type Line } from "./editor.ts";
import { bareText, findEntry, hintAt, offered, quoted, type Entry, type Hint } from "./catalogue.ts";
import { splitLine } from "../words.ts";
import { inUnit, scaleOf } from "./scales.ts";
import { bareOf, goesByName, readOtherwise, tells } from "../resolve.ts";
import type { Choice } from "./sources.ts";
import type { View } from "./screen.ts";
import { cut, pad, width, type Theme } from "./text.ts";
import { shortcuts } from "./views.ts";
import { words } from "./form.ts";
import { done, type Widget } from "./widgets.ts";

/** What is asked of the app from inside the prompt. */
export interface PromptHost {
  theme: Theme;
  entries(): readonly Entry[];
  history: readonly string[];
  /** Names to pick from for this place of the line; null while they are read (a redraw follows). */
  names(hint: Hint, args: string): Choice[] | null;
  /** The lines that were read as a command, oldest first: what the grey text may repeat. */
  accepted: readonly string[];
  /** The line worth running next, shown while nothing is typed; Tab or → puts it there. */
  suggest: string;
  status(columns: number): string;
  plan(): boolean;
  togglePlan(): void;
  expand(): void;
  redraw(): void;
  suspend(): void;
}

const ROWS = 8;

interface Item {
  label: string;
  note: string;
  /** What takes the place of the text being completed. */
  text: string;
  /** What says the same when typed out: the id, and the name where only one has it. */
  whole?: string[];
}

/** A yes given once is not offered again, nor the words that stand for it (--confirm-phrase). */
const AGREES = /\s(?:--yes|-y|--confirm[\w-]*)(?=\s|=|$)/;

/** Whether it is typed in full already: Enter then runs the line. */
const said = (i: Item, typed: string): boolean => [i.text, ...(i.whole ?? [])].some((x) => x.toLowerCase() === typed.trim().toLowerCase());

/** The line at the bottom: typing, the "/" menu, names after "@", history. Ends with the line to run, or null to leave. */
export function prompt(h: PromptHost, start = ""): Widget<string | null> {
  const t = h.theme;
  let line: Line = lineOf(start);
  let at = 0;
  /** An item was chosen with the arrows. */
  let moved = false;
  let closed = false;
  let help = false;
  let leaving = false;
  /** Place in the history, counted from the newest; -1 is the line being typed. */
  let back = -1;
  let draft = "";
  let search: { query: Line; found: number } | null = null;

  /** `loose`: nothing of it is typed yet. Then nothing is marked, and Enter takes nothing, until the arrows are used. */
  const items = (): { hint: Hint; items: Item[]; waiting: boolean; loose?: boolean } | null => {
    if (closed || search || back >= 0) return null;
    const hint = hintAt(line.text, line.at, h.entries());
    if (!hint) return null;
    if (hint.kind === "command") return { hint, waiting: false, items: hint.entries!.map((e) => ({ label: `/${e.word}`, note: e.title, text: `/${e.word}` })) };
    const options = (from: number, typed: string) => ({
      hint: { ...hint, from, kind: "option" as const, typed },
      loose: typed === "",
      waiting: false,
      items: hint.options!.map((f) => {
        const { option, percent } = offered(f, hint.command!, typed);
        const about = percent ? `in percent, ${words(f.name)}` : f.description.replace(/\s+/g, " ");
        return { label: option, note: `${f.required ? "required. " : ""}${about}`, text: option };
      }),
    });
    if (hint.kind === "option") return options(hint.from, hint.typed);
    const field = hint.field;
    if (field && !hint.bare && field.words.length > 0)
      return {
        hint,
        waiting: false,
        loose: hint.typed === "",
        items: field.words.filter((w) => w.toLowerCase().startsWith(hint.typed.toLowerCase())).map((w) => ({ label: w, note: "", text: w })),
      };
    const scale = scaleOf(field?.name);
    if (field && scale) {
      const share = /Bps$/.test(field.name);
      const percent = !share || line.text.slice(0, hint.from).trimEnd().endsWith(offered(field, hint.command!).option);
      // A few to begin with: any other number is typed.
      const few = scale.stops.length > 12 ? scale.stops.filter((_, i, all) => i % Math.ceil(all.length / 11) === 0 || i === all.length - 1) : scale.stops;
      return {
        hint,
        waiting: false,
        loose: hint.typed === "",
        items: few
          .map((n) => ({ label: inUnit(n, scale.unit), note: "", text: String(percent ? n : Math.round(n * 100)) }))
          .filter((i) => i.text.startsWith(hint.typed))
          // Any number may be meant: 3 is not the beginning of 30 to Enter.
          .map((i) => ({ ...i, whole: moved ? [] : [hint.typed] })),
      };
    }
    const names = h.names(hint, line.text);
    const typed = hint.typed.trim().toLowerCase();
    // The name is whole: what may follow it.
    if (hint.bare && /\s$/.test(hint.typed) && names?.some((c) => c.label.toLowerCase() === typed))
      return hint.options!.length > 0 ? options(line.at, "") : null;
    const called = (c: Choice) =>
      hint.kind === "mention"
        ? tells(names!, c) && !readOtherwise(hint.command, c.label)
        : !!hint.command && !!field && goesByName(hint.command, field, names!, c, !!hint.bare);
    // Where a word of the name could be read as something else it stays in quotes.
    const written = hint.bare && bareOf(hint.command!).listed.length === 0 ? bareText : quoted;
    const typedOut = (c: Choice) => [c.label, String(c.value)].some((x) => x.toLowerCase() === typed);
    const rank = (c: Choice) => (typedOut(c) ? 2 : c.label.toLowerCase().startsWith(typed) ? 1 : 0);
    return {
      hint,
      waiting: names === null,
      loose: typed === "",
      items: (names ?? [])
        .filter((c) => `${c.label} ${c.note ?? ""} ${String(c.value)}`.toLowerCase().includes(typed))
        // The one typed in full comes first, whatever longer names begin with it; then what begins with it.
        .sort((a, b) => rank(b) - rank(a))
        .map((c) => ({
          label: c.label,
          note: c.note ?? "",
          text: called(c) ? written(c.label) : quoted(String(c.value)),
          whole: [String(c.value), ...(called(c) ? [c.label] : [])],
        })),
    };
  };
  const take = (hint: Hint, item: Item) => {
    line = { text: `${line.text.slice(0, hint.from)}${item.text} ${line.text.slice(line.at).replace(/^ /, "")}`, at: hint.from + item.text.length + 1 };
    at = 0;
    moved = false;
  };
  /** What stands in grey at the end of the line, and what Tab or → takes: the rest of the marked name, or of the last line that began so. */
  const ghost = (): { rest: string; item: boolean } => {
    const none = { rest: "", item: false };
    if (search || back >= 0 || line.at !== line.text.length || line.text.includes("\n")) return none;
    if (line.text === "") return help ? none : { rest: h.suggest, item: false };
    const m = items();
    if (m && m.items.length > 0 && (!m.loose || moved)) {
      const item = m.items[Math.min(at, m.items.length - 1)]!;
      const typed = line.text.slice(m.hint.from);
      if (item.text.toLowerCase().startsWith(typed.toLowerCase()) && item.text.length > typed.length)
        return { rest: item.text.slice(typed.length), item: true };
      // What is marked and what is in grey must not be two things.
      if (moved || !said(item, typed)) return none;
    }
    const last = h.accepted.findLast((x) => x.startsWith(line.text) && x.length > line.text.length && !x.includes("\n") && !AGREES.test(x));
    return { rest: last?.slice(line.text.length) ?? "", item: false };
  };
  const set = (next: Line) => {
    if (next.text !== line.text) {
      closed = false;
      at = 0;
      moved = false;
      back = -1;
    }
    line = next;
  };
  const recall = (to: number) => {
    if (to < -1 || to >= h.history.length) return;
    if (back === -1) draft = line.text;
    back = to;
    line = lineOf(to === -1 ? draft : h.history[h.history.length - 1 - to]!);
  };
  const found = (query: string, from: number): number => h.history.findLastIndex((x, i) => i <= from && x.includes(query));

  const menu = (columns: number): string[] => {
    const m = items();
    if (!m) return [];
    if (m.waiting) return [t.dim("  Reading names…")];
    if (m.items.length === 0) return m.hint.kind === "command" ? [t.dim("  No such command. /help lists them all.")] : [];
    at = Math.min(at, m.items.length - 1);
    const from = Math.max(0, Math.min(at - Math.floor(ROWS / 2), m.items.length - ROWS));
    const names = Math.min(Math.floor(columns / 2), Math.max(...m.items.slice(from, from + ROWS).map((i) => width(i.label))) + 4);
    const marked = !m.loose || moved;
    return [
      ...m.items.slice(from, from + ROWS).map((i, n) => {
        const here = marked && from + n === at;
        const label = pad(cut(i.label, names - 1), names);
        return cut(`  ${here ? t.accent(label) : label}${here ? t.accent(i.note) : t.dim(i.note)}`, columns);
      }),
      ...(m.items.length > ROWS ? [t.dim(`  ${marked ? `${at + 1} of ` : ""}${m.items.length}${marked ? "" : " in all"}`)] : []),
    ];
  };

  return {
    ahead: true,
    mascot: () => (help || items() !== null ? "menu" : undefined),
    view(columns): View {
      const paint = h.plan() ? t.warn : t.dim;
      const rule = paint("─".repeat(columns));
      if (search) {
        const hit = h.history[search.found] ?? "";
        return {
          lines: ["", rule, `${t.accent("❯")} ${hit.replaceAll("\n", " ")}`, rule, `  ${t.dim("search what you typed:")} ${search.query.text}`],
          cursor: { row: 4, col: 25 + width(search.query.text) },
        };
      }
      const { rows, row, col } = layout(line, columns - 3);
      const typed = rows.map((r, i) => `${i === 0 ? t.accent("❯") : " "} ${r}`);
      const { rest } = ghost();
      // Dimmed, and only as much of it as the row holds: it is an offer, not part of the line.
      if (rest) typed[typed.length - 1] += t.dim(cut(rest, columns - 3 - col));
      const list = menu(columns);
      const left = leaving
        ? ["Press Ctrl+C again to leave"]
        : rest && line.text !== ""
          ? ["tab or → to take it", "tab to take it"]
          : [...(rest ? ["tab to take it · ? for shortcuts"] : []), "? for shortcuts", "? for help"];
      const plan = ["⏸ plan mode: nothing is sent (shift+tab to leave)", "⏸ plan mode: nothing is sent", "⏸ plan mode"];
      const right = h.status(columns - 4);
      const fits = (s: string) => width(s) + width(right) + 6 <= columns;
      // What does not fit beside the status is said shorter; the mode is said in any case, on a line of its own if need be.
      const mode =
        h.plan() && !leaving
          ? t.warn(plan.find(fits) ?? plan.find((x) => width(x) + 2 <= columns) ?? plan[2]!)
          : t.dim(left.find(fits) ?? (leaving ? left[0]! : ""));
      const room = columns - width(mode) - width(right) - 4;
      const foot = width(mode) === 0 ? [`  ${right}`] : room >= 0 ? [`  ${mode}${" ".repeat(room)}${right}`] : [`  ${mode}`, `  ${right}`];
      return { lines: ["", rule, ...typed, rule, ...(list.length > 0 ? list : help ? shortcuts(t, columns) : foot)], cursor: { row: 2 + row, col: 2 + col } };
    },
    key(k) {
      if (!(k.ctrl && (k.name === "c" || k.name === "d"))) leaving = false;
      if (search) {
        if (k.name === "escape" || (k.ctrl && k.name === "c")) search = null;
        else if (k.name === "return" || k.name === "tab") {
          line = lineOf(h.history[search.found] ?? "");
          closed = true;
          search = null;
        } else if (k.ctrl && k.name === "r") search.found = Math.max(found(search.query.text, search.found - 1), search.found === 0 ? 0 : -1);
        else {
          const query = edit(search.query, k);
          if (query) search = { query, found: found(query.text, h.history.length - 1) };
        }
        return undefined;
      }
      if (k.ctrl) {
        switch (k.name) {
          case "c":
          case "d":
            if (line.text !== "" && k.name === "c") set(EMPTY);
            else if (line.text !== "") break;
            else if (leaving) return done(null);
            else leaving = true;
            help = false;
            return undefined;
          case "r":
            search = { query: EMPTY, found: h.history.length - 1 };
            return undefined;
          case "o":
            h.expand();
            return undefined;
          case "l":
            h.redraw();
            return undefined;
          case "z":
            h.suspend();
            return undefined;
        }
      }
      if (k.name === "tab" && k.shift) {
        h.togglePlan();
        return undefined;
      }
      const m = items();
      const open = m !== null && m.items.length > 0;
      const { rest, item } = ghost();
      const forward = k.name === "right" || k.name === "end" || (k.ctrl && (k.name === "e" || k.name === "f"));
      if (rest && (forward || (k.name === "tab" && !item))) {
        const word = k.meta || (k.ctrl && k.name === "right") ? /^\s*\S+/.exec(rest)![0] : rest;
        set(lineOf(line.text + word));
        return undefined;
      }
      if (k.name === "escape") {
        // Two at once arrive as one key with "meta".
        if (k.meta) {
          help = false;
          set(EMPTY);
        } else if (help) help = false;
        else if (open) closed = true;
        else set(EMPTY);
        return undefined;
      }
      if (open && (k.name === "down" || (k.ctrl && k.name === "n"))) {
        at = m.loose && !moved ? 0 : (at + 1) % m.items.length;
        moved = true;
        return undefined;
      }
      if (open && (k.name === "up" || (k.ctrl && k.name === "p"))) {
        at = (at + m.items.length - 1) % m.items.length;
        moved = true;
        return undefined;
      }
      if (k.name === "up" || k.name === "down") {
        const { rows, row } = layout(line, 1_000_000);
        // Inside a text of several lines the arrows move in it first.
        if (k.name === "up" && row > 0) line = { ...line, at: line.text.lastIndexOf("\n", line.at - 1) };
        else if (k.name === "down" && row < rows.length - 1) line = { ...line, at: line.text.indexOf("\n", line.at) + 1 };
        else recall(back + (k.name === "up" ? 1 : -1));
        return undefined;
      }
      if (k.name === "tab") {
        if (open) take(m.hint, m.items[at]!);
        return undefined;
      }
      if (k.name === "return" && !k.meta) {
        // As in a shell: a backslash at the end goes on in the next line.
        if (line.text.slice(0, line.at).endsWith("\\")) {
          set(insert({ text: line.text.slice(0, line.at - 1) + line.text.slice(line.at), at: line.at - 1 }, "\n"));
          return undefined;
        }
        if (open && m.hint.kind === "command") {
          const first = splitLine(line.text).words[0]!.text;
          // The marked line of the menu, unless a whole name was typed and no other was chosen.
          return done(!moved && findEntry(h.entries(), first) ? line.text : m.items[at]!.text + line.text.slice(line.at));
        }
        // With nothing begun the command asks which one: two Enters must not choose the first there is. After "@" the line needs the name itself.
        if (open && (moved || !m.loose) && (m.hint.kind === "mention" || !said(m.items[at]!, m.hint.typed))) {
          take(m.hint, m.items[at]!);
          return undefined;
        }
        return line.text.trim() === "" ? undefined : done(line.text);
      }
      if (k.text === "?" && line.text === "") {
        help = !help;
        return undefined;
      }
      const next = edit(line, k);
      if (next) {
        help = false;
        set(next);
      }
      return undefined;
    },
  };
}
