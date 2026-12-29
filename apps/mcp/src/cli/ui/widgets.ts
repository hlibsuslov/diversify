import { edit, EMPTY, layout, lineOf, type Line } from "./editor.ts";
import type { Mood } from "@diversify/shared/mascot";
import type { Key, View } from "./screen.ts";
import { REAL } from "../consent.ts";
import { box, cut, shimmer, width, wrap, type Theme } from "./text.ts";

/** What owns the keys and the last lines of the screen until it answers. */
export interface Widget<T> {
  view(columns: number, rows: number): View;
  /** `{ done }` ends it. */
  key(k: Key): { done: T } | undefined;
  /** Takes what was typed before it appeared. A question whose answer changes something never does. */
  ahead?: boolean;
  /** PgUp and PgDn move what was said above it: it has no pages of its own. */
  scrolls?: boolean;
  /** What the mascot does over it, when nothing more important is to be said. */
  mascot?: () => Mood | undefined;
}
/** Esc, and Ctrl+C as every program of a terminal reads it. */
export const leaves = (k: Key): boolean => k.name === "escape" || (k.ctrl && k.name === "c");
export const done = <T>(value: T): { done: T } => ({ done: value });

export interface Option<T> {
  label: string;
  note?: string | undefined;
  value: T;
  /** A yes: taken only once the whole question was on the screen. */
  agrees?: boolean;
}

export interface Asked {
  title: string;
  /** Said above the choice. Longer than the window, it scrolls (PgUp, PgDn). */
  body?: readonly string[] | undefined;
  /** Kept back until asked for with "d": the request behind the words. */
  more?: readonly string[] | undefined;
  /** Always in sight, whatever the body's length: the trading mode, the question itself. */
  fixed?: readonly string[] | undefined;
  tone?: "accent" | "warn" | undefined;
}

/** The body of a question in the room there is, and whether its end was seen. */
export function reader(t: Theme, body: readonly string[]) {
  let top = 0;
  let page = 1;
  let read = false;
  return {
    /** Whether all of it was on the screen. */
    done: () => read,
    next: () => {
      top += page;
    },
    key(k: Key): boolean {
      if (k.name !== "pagedown" && k.name !== "pageup") return false;
      top = Math.max(0, top + (k.name === "pagedown" ? page : -page));
      return true;
    },
    lines(inner: number, room: number): string[] {
      const all = body.flatMap((l) => wrap(l, inner));
      if (all.length <= room) {
        read = true;
        return all;
      }
      page = Math.max(1, room - 1);
      top = Math.min(top, all.length - page);
      // In a window too small to show anything of it nothing was read.
      if (room > 1 && top + page >= all.length) read = true;
      return [...all.slice(top, top + page), t.warn(`lines ${top + 1}-${top + page} of ${all.length} · PgDn, PgUp`)];
    },
  };
}

/** The frame every question is asked in. */
/** Fewer rows than this are a low window. */
export const LOW = 16;

export function framed(
  t: Theme,
  q: Asked,
  body: ReturnType<typeof reader>,
  inside: (inner: number) => { lines: string[]; cursor?: { row: number; col: number } | undefined },
  foot: string,
  columns: number,
  rows: number,
): View {
  const outer = Math.min(columns, 100);
  const inner = outer - 4;
  const paint = q.tone === "warn" ? t.warn : t.accent;
  const { lines, cursor } = inside(inner);
  // In a low window what is asked needs the rows more than the keys do.
  const feet = (rows < LOW ? [cut(foot, columns - 2)] : wrap(foot, columns - 2)).map((l) => `  ${t.dim(l)}`);
  const fixed = (q.fixed ?? []).flatMap((l) => wrap(l, inner).map((x) => (l.startsWith(REAL) ? t.bad(t.bold(x)) : x)));
  const under = [...(fixed.length > 0 ? ["", ...fixed] : []), ""];
  // The screen shows one line less than the window has; the frame takes two.
  const said = body.lines(inner, rows - 1 - 2 - feet.length - lines.length - under.length);
  const above = said.length > 0 ? [...said, ...under] : fixed.length > 0 ? [...fixed, ""] : [];
  return {
    lines: [...box([...above, ...lines], outer, paint, t.bold(q.title)), ...feet],
    cursor: cursor && { row: 1 + above.length + cursor.row, col: 2 + cursor.col },
  };
}

/** A list to choose from: arrows, numbers, or typing to narrow it down. Null: given up. */
export function choice<T>(t: Theme, q: Asked & { options: readonly Option<T>[]; filter?: boolean; at?: number }): Widget<T | null> {
  let at = q.at ?? 0;
  let typed = EMPTY;
  let all = false;
  let body = reader(t, q.body ?? []);
  const take = (o: Option<T>) => {
    if (!o.agrees || body.done()) return done(o.value);
    body.next();
    return undefined;
  };
  const shown = () => {
    const words = typed.text.toLowerCase().split(/\s+/).filter(Boolean);
    return q.options.filter((o) => words.every((w) => `${o.label} ${o.note ?? ""}`.toLowerCase().includes(w)));
  };
  const numbered = !q.filter && q.options.length < 10;
  return {
    view: (columns, rows) =>
      framed(
        t,
        q,
        body,
        (inner) => {
          const options = shown();
          at = Math.min(at, Math.max(0, options.length - 1));
          const most = Math.max(rows < LOW ? 2 : 3, Math.min(10, rows - 12));
          const from = Math.max(0, Math.min(at - most + 2, options.length - most));
          const names = Math.min(Math.floor(inner / 2), Math.max(0, ...options.map((o) => width(o.label))) + 2);
          const lines = options.slice(from, from + most).flatMap((o, i) => {
            const here = from + i === at;
            const label = `${numbered ? `${from + i + 1}. ` : ""}${o.label}`;
            const gap = " ".repeat(Math.max(2, names + (numbered ? 3 : 0) - width(label)));
            // The chosen one is told in full: an address is worth reading to its end.
            const long = here && o.note && width(label + gap + o.note) + 2 > inner;
            const text = `${here ? "❯ " : "  "}${here ? t.accent(label) : label}${o.note && !long ? gap + t.dim(o.note) : ""}`;
            return [cut(text, inner), ...(long ? wrap(o.note!, inner - 5).map((l) => `     ${t.dim(l)}`) : [])];
          });
          if (options.length === 0) lines.push(t.dim("  Nothing like that."));
          if (options.length > most) lines.push(t.dim(`  ${options.length} in all`));
          return q.filter ? { lines: [`${t.dim("Search:")} ${typed.text}`, "", ...lines], cursor: { row: 0, col: 8 + width(typed.text) } } : { lines };
        },
        `${numbered ? "1-9 or " : ""}↑↓ to choose · Enter to confirm${q.more ? ` · d ${all ? "hides" : "shows"} the request` : ""} · Esc to go back`,
        columns,
        rows,
      ),
    key(k) {
      const options = shown();
      if (leaves(k)) return done(null);
      if (k.name === "return") return options[at] ? take(options[at]!) : undefined;
      if (body.key(k)) return undefined;
      if (q.more && k.text === "d") {
        all = !all;
        body = reader(t, [...(q.body ?? []), ...(all ? ["", ...q.more] : [])]);
      } else if (k.name === "up" || (k.ctrl && k.name === "p")) at = (at + options.length - 1) % Math.max(1, options.length);
      else if (k.name === "down" || k.name === "tab" || (k.ctrl && k.name === "n")) at = (at + 1) % Math.max(1, options.length);
      else if (numbered && /^[1-9]$/.test(k.text)) {
        const picked = q.options[Number(k.text) - 1];
        if (picked) return take(picked);
      } else if (q.filter) {
        typed = edit(typed, k) ?? typed;
        at = 0;
      }
      return undefined;
    },
  };
}

/** A line to type. `check` says what is wrong with it, or null. Secrets are shown as dots and never as what they are. */
export function question(
  t: Theme,
  q: Asked & {
    hint?: string | undefined;
    secret?: boolean;
    start?: string;
    check?: ((text: string) => string | null) | undefined;
    /** Answers offered beside typing one: ← and → put them on the line, where they can be read and changed. */
    picks?: readonly { label: string; text: string }[] | undefined;
  },
): Widget<string | null> {
  let line: Line = lineOf(q.start ?? "");
  let wrong: string | null = null;
  let picked = -1;
  const picks = q.picks ?? [];
  const body = reader(t, q.body ?? []);
  return {
    ahead: q.tone !== "warn",
    mascot: () => (q.secret ? "shy" : undefined),
    view: (columns, rows) =>
      framed(
        t,
        q,
        body,
        (inner) => {
          const shown = q.secret
            ? { text: "•".repeat(Math.min(200, [...line.text].length)), at: Math.min(200, [...line.text.slice(0, line.at)].length) }
            : line;
          const { rows: typed, row, col } = layout(shown, inner - 2);
          const lines = typed.map((r, i) => `${i === 0 ? t.accent("❯ ") : "  "}${r}`);
          if (line.text === "" && q.hint) lines[0] = `${t.accent("❯ ")}${t.dim(cut(q.hint, inner - 2))}`;
          if (picks.length > 0)
            lines.push(
              "",
              cut(picks.map((p, i) => (i === picked && line.text === p.text ? t.accent(t.bold(`[${p.label}]`)) : t.dim(` ${p.label} `))).join(" "), inner),
            );
          if (wrong) lines.push("", ...wrap(wrong, inner).map(t.bad));
          return { lines, cursor: { row, col: col + 2 } };
        },
        `${picks.length > 0 ? "←→ to pick a part, or type · " : ""}Enter to confirm · Esc to go back${q.secret ? " · not shown and not kept" : ""}`,
        columns,
        rows,
      ),
    key(k) {
      if (leaves(k)) return done(null);
      if (k.name === "return" && !k.meta) {
        if (q.tone === "warn" && !body.done()) {
          body.next();
          return undefined;
        }
        wrong = q.check?.(line.text) ?? null;
        return wrong ? undefined : done(line.text);
      }
      if (body.key(k)) return undefined;
      // Once something else was typed the arrows move in it.
      if (picks.length > 0 && (k.name === "left" || k.name === "right") && !k.ctrl && !k.meta && (line.text === "" || line.text === picks[picked]?.text)) {
        picked =
          line.text === "" ? (k.name === "right" ? 0 : picks.length - 1) : Math.max(0, Math.min(picks.length - 1, picked + (k.name === "right" ? 1 : -1)));
        line = lineOf(picks[picked]!.text);
        wrong = null;
        return undefined;
      }
      const next = edit(line, k);
      if (next) {
        // A pasted secret often ends with the line break it was copied with.
        line =
          k.name === "paste" && !line.text.includes("\n")
            ? { text: next.text.replace(/\n+$/, ""), at: Math.min(next.at, next.text.replace(/\n+$/, "").length) }
            : next;
        wrong = null;
      }
      return undefined;
    },
  };
}

const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/** Something is under way; Esc asks to stop waiting for it. */
export function spinner(t: Theme, what: () => string, o: { stop: () => void; since?: number; foot?: () => string[]; keys?: (k: Key) => void }): Widget<never> {
  const since = o.since ?? Date.now();
  return {
    view: () => {
      const ms = Date.now() - since;
      const said = [
        `${t.accent(t.motion ? FRAMES[Math.floor(ms / 120) % FRAMES.length]! : "✳")} ${shimmer(t, `${what()}…`, ms)} ${t.dim(`(${Math.floor(ms / 1000)}s · esc to interrupt)`)}`,
        ...(o.foot?.() ?? []),
      ];
      return { lines: ["", ...said, ""] };
    },
    key(k) {
      if (leaves(k)) o.stop();
      else o.keys?.(k);
      return undefined;
    },
  };
}

/** A long text on the other screen, which leaves nothing in the scrollback. */
export function pager(t: Theme, title: string, text: readonly string[], secret = false): Widget<void> {
  let top = 0;
  let page = 10;
  let most = 0;
  return {
    view(columns, rows) {
      const lines = text.flatMap((l) => wrap(l, columns - 2));
      page = Math.max(1, rows - 4);
      most = Math.max(0, lines.length - page);
      top = Math.min(top, most);
      const place = most > 0 ? ` · ${top + 1}-${Math.min(lines.length, top + page)} of ${lines.length} · ↑↓ space` : "";
      return {
        lines: [
          ` ${t.bold(title)}`,
          "",
          ...lines.slice(top, top + page).map((l) => ` ${l}`),
          ` ${t.dim(`${secret ? "Shown once and kept nowhere here. " : ""}Esc to close${place}`)}`,
        ],
      };
    },
    key(k) {
      if (k.name === "escape" || k.name === "q" || (k.ctrl && ["o", "c"].includes(k.name ?? "")) || (!secret && k.name === "return")) return done(undefined);
      if (k.name === "up" || k.name === "k") top = Math.max(0, top - 1);
      if (k.name === "down" || k.name === "j") top = Math.min(most, top + 1);
      if (k.name === "pageup" || k.name === "b") top = Math.max(0, top - page);
      if (k.name === "pagedown" || k.name === "space") top = Math.min(most, top + page);
      if (k.name === "home") top = 0;
      if (k.name === "end") top = most;
      return undefined;
    },
  };
}
