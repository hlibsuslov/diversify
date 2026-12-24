import { edit, EMPTY, insert, layout, lineOf, type Line } from "./editor.ts";
import { findEntry, hintAt, quoted, splitLine, type Entry, type Hint } from "./catalogue.ts";
import type { Choice } from "./sources.ts";
import type { View } from "./screen.ts";
import { cut, pad, width, type Theme } from "./text.ts";
import { shortcuts } from "./views.ts";
import { done, type Widget } from "./widgets.ts";

/** What is asked of the app from inside the prompt. */
export interface PromptHost {
  theme: Theme;
  entries(): readonly Entry[];
  history: readonly string[];
  /** Names to pick from for this place of the line; null while they are read (a redraw follows). */
  names(hint: Hint, args: string): Choice[] | null;
  status(): string;
  plan(): boolean;
  togglePlan(): void;
  expand(): void;
  redraw(): void;
  suspend(): void;
}

const ROWS = 8;
const PLACEHOLDERS = ["/portfolio", "/buys", "/strategies", "/send", "/history"];

interface Item {
  label: string;
  note: string;
  /** What takes the place of the text being completed. */
  text: string;
}

/** The line at the bottom: typing, the "/" menu, names after "@", history. Ends with the line to run, or null to leave. */
export function prompt(h: PromptHost, start = ""): Widget<string | null> {
  const t = h.theme;
  let line: Line = lineOf(start);
  let at = 0;
  let closed = false;
  let help = false;
  let leaving = false;
  /** Place in the history, counted from the newest; -1 is the line being typed. */
  let back = -1;
  let draft = "";
  let search: { query: Line; found: number } | null = null;
  const placeholder = PLACEHOLDERS[Math.floor(Math.random() * PLACEHOLDERS.length)]!;

  const items = (): { hint: Hint; items: Item[]; waiting: boolean } | null => {
    if (closed || search || back >= 0) return null;
    const hint = hintAt(line.text, line.at, h.entries());
    if (!hint) return null;
    if (hint.kind === "command") return { hint, waiting: false, items: hint.entries!.map((e) => ({ label: `/${e.word}`, note: e.title, text: `/${e.word}` })) };
    if (hint.kind === "option")
      return {
        hint,
        waiting: false,
        items: hint.options!.map((f) => ({ label: f.option, note: `${f.required ? "required. " : ""}${f.description.replace(/\s+/g, " ")}`, text: f.option })),
      };
    if (hint.kind === "value" && hint.field!.words.length > 0)
      return {
        hint,
        waiting: false,
        items: hint.field!.words.filter((w) => w.toLowerCase().startsWith(hint.typed.toLowerCase())).map((w) => ({ label: w, note: "", text: w })),
      };
    const names = h.names(hint, line.text);
    const typed = hint.typed.toLowerCase();
    return {
      hint,
      waiting: names === null,
      items: (names ?? [])
        .filter((c) => `${c.label} ${c.note ?? ""} ${String(c.value)}`.toLowerCase().includes(typed))
        .map((c) => ({ label: c.label, note: c.note ?? "", text: quoted(String(c.value)) })),
    };
  };
  const take = (hint: Hint, item: Item) => {
    line = { text: `${line.text.slice(0, hint.from)}${item.text} ${line.text.slice(line.at).replace(/^ /, "")}`, at: hint.from + item.text.length + 1 };
    at = 0;
  };
  const set = (next: Line) => {
    if (next.text !== line.text) {
      closed = false;
      at = 0;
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
    // Options are an offer, not a choice being made: none is marked until the arrows are used.
    const marked = m.hint.kind !== "option" || m.hint.typed !== "" || at > 0;
    return [
      ...m.items.slice(from, from + ROWS).map((i, n) => {
        const here = marked && from + n === at;
        return cut(`  ${here ? t.accent(pad(i.label, names)) : pad(i.label, names)}${here ? t.accent(i.note) : t.dim(i.note)}`, columns);
      }),
      ...(m.items.length > ROWS ? [t.dim(`  ${at + 1} of ${m.items.length}`)] : []),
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
      if (line.text === "") typed[0] = `${t.accent("❯")} ${t.dim(`Try "${placeholder}"`)}`;
      const list = menu(columns);
      const left = leaving ? "Press Ctrl+C again to leave" : h.plan() ? "" : "? for shortcuts";
      const mode = h.plan() ? t.warn("⏸ plan mode: nothing is sent (shift+tab to leave)") : t.dim(left);
      const right = h.status();
      const room = columns - width(mode) - width(right) - 4;
      const foot = room >= 0 ? [`  ${mode}${" ".repeat(room)}${right}`] : [`  ${mode}`, `  ${right}`];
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
        at = (at + 1) % m.items.length;
        return undefined;
      }
      if (open && (k.name === "up" || (k.ctrl && k.name === "p"))) {
        at = (at + m.items.length - 1) % m.items.length;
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
          return done(at === 0 && findEntry(h.entries(), first) ? line.text : m.items[at]!.text);
        }
        if (open && (m.hint.kind !== "option" || at > 0 || m.hint.typed !== "") && m.items[at]!.text !== m.hint.typed) {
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
