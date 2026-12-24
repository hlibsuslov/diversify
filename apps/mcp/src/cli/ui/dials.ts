import { edit, EMPTY, type Line } from "./editor.ts";
import { inUnit, type Scale } from "./scales.ts";
import type { Key } from "./screen.ts";
import { bar, cut, pad, width, wrap, type Theme } from "./text.ts";
import { done, framed, leaves, LOW, reader, type Asked, type Widget } from "./widgets.ts";

const centred = (s: string, room: number): string => {
  const left = Math.max(0, Math.floor((room - width(s)) / 2));
  return pad(" ".repeat(left) + s, room);
};

/** A few words in an order, on a line: ← → moves, Enter takes. */
export function levels<T>(
  t: Theme,
  q: Asked & { stops: readonly { label: string; value: T; note?: string }[]; at?: number; ends?: readonly [string, string] | undefined },
): Widget<{ v: T } | null> {
  let at = Math.max(0, Math.min(q.at ?? 0, q.stops.length - 1));
  const body = reader(t, q.body ?? []);
  return {
    view: (columns, rows) =>
      framed(
        t,
        q,
        body,
        (inner) => {
          const here = q.stops[at]!;
          const each = Math.max(...q.stops.map((s) => width(s.label))) + 4;
          const all = each * q.stops.length;
          const note = here.note ? ["", ...wrap(here.note, inner).map(t.dim)] : [];
          // No room for the line: the chosen word alone, between its arrows.
          if (all > inner) return { lines: [`${t.dim("◂")} ${t.accent(t.bold(here.label))} ${t.dim(`▸  ${at + 1} of ${q.stops.length}`)}`, ...note] };
          const half = Math.floor(each / 2);
          const track = q.stops.map((_, i) => {
            const left = i === 0 ? " ".repeat(half) : (i <= at ? t.accent : t.dim)("─".repeat(half));
            const right = i === q.stops.length - 1 ? " ".repeat(each - half - 1) : (i < at ? t.accent : t.dim)("─".repeat(each - half - 1));
            return `${left}${i === at ? t.accent("●") : i < at ? t.accent("○") : t.dim("○")}${right}`;
          });
          const names = q.stops.map((s, i) => {
            // Centred under its dot, which stands right of the middle in an even width.
            const cell = centred(s.label, each + ((each + width(s.label)) % 2)).slice(0, each);
            return i === at ? cell.replace(s.label, t.accent(t.bold(s.label))) : t.dim(cell);
          });
          const ends = q.ends && width(q.ends.join("")) + 4 <= all ? [t.dim(q.ends[0] + " ".repeat(all - width(q.ends.join(""))) + q.ends[1]), ""] : [];
          return { lines: [...ends, track.join(""), names.join(""), ...note] };
        },
        "←→ to change · Enter to confirm · Esc to go back",
        columns,
        rows,
      ),
    key(k) {
      if (leaves(k)) return done(null);
      if (k.name === "return") return done({ v: q.stops[at]!.value });
      if (body.key(k)) return undefined;
      if (["left", "down"].includes(k.name ?? "")) at = Math.max(0, at - 1);
      else if (["right", "up", "tab"].includes(k.name ?? "")) at = Math.min(q.stops.length - 1, at + 1);
      else if (k.name === "home") at = 0;
      else if (k.name === "end") at = q.stops.length - 1;
      else if (/^[1-9]$/.test(k.text) && Number(k.text) <= q.stops.length) at = Number(k.text) - 1;
      return undefined;
    },
  };
}

/** What a typed number says, or null. "1.5", "1.5%", "$50", "1,000". */
const numberIn = (text: string): number | null => {
  const s = text.trim().replace(/^\$|%$/g, "");
  const plain = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s) ? s.replaceAll(",", "") : s;
  return /^(?:\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : null;
};
const DIGIT = /^[\d.$]$/;

/** A number on a line: ← → goes from stop to stop, ↑ ↓ faster, and any other number is typed. */
export function dial(t: Theme, q: Asked & { scale: Scale; now?: number | undefined; check: (n: number) => string | null }): Widget<number | null> {
  const { unit, jump } = q.scale;
  const fits = q.scale.stops.filter((n) => q.check(n) === null);
  const start = q.now ?? (q.check(q.scale.start) === null ? q.scale.start : fits[0]);
  // What is set now is a stop of its own: looking at it does not change it.
  const stops = [...new Set([...fits, ...(start === undefined ? [] : [start])])].sort((a, b) => a - b);
  let at = Math.max(0, stops.indexOf(start!));
  let typed: Line | null = null;
  let wrong: string | null = null;
  const body = reader(t, q.body ?? []);
  const go = (by: number) => {
    at = Math.max(0, Math.min(stops.length - 1, at + by));
    typed = null;
    wrong = null;
  };
  return {
    view: (columns, rows) =>
      framed(
        t,
        q,
        body,
        (inner) => {
          const size = Math.max(6, Math.min(48, inner));
          const spot = stops.length < 2 ? 0 : Math.round((at / (stops.length - 1)) * (size - 1));
          const shown = stops[at] ?? 0;
          const [low, high] = [inUnit(stops[0] ?? 0, unit), inUnit(stops.at(-1) ?? 0, unit)];
          const value = typed
            ? `${t.accent("❯ ")}${typed.text}`
            : `${t.dim("◂")} ${t.accent(t.bold(inUnit(shown, unit)))} ${t.dim("▸")}${q.now === undefined ? "" : t.dim(q.now === shown ? "  as it is now" : `  now ${inUnit(q.now, unit)}`)}`;
          const line = typed ? t.dim("─".repeat(size)) : `${t.accent("━".repeat(spot))}${t.accent("●")}${t.dim("─".repeat(size - 1 - spot))}`;
          return {
            lines: [
              value,
              "",
              line,
              t.dim(low + " ".repeat(Math.max(1, size - width(low + high))) + high),
              ...(wrong ? ["", ...wrap(wrong, inner).map(t.bad)] : []),
            ],
            ...(typed && { cursor: { row: 0, col: 2 + width(typed.text.slice(0, typed.at)) } }),
          };
        },
        `←→ to change${stops.length > 8 ? " · ↑↓ faster" : ""} · or type a number · Enter to confirm · Esc to go back`,
        columns,
        rows,
      ),
    key(k) {
      if (leaves(k)) {
        // First back to the line, then out.
        if (!typed || k.ctrl) return done(null);
        typed = null;
        wrong = null;
        return undefined;
      }
      if (k.name === "return") {
        const n = typed ? numberIn(typed.text) : (stops[at] ?? null);
        wrong = n === null ? "Type a number." : q.check(n);
        return wrong === null ? done(n) : undefined;
      }
      if (body.key(k)) return undefined;
      if (typed && !["up", "down"].includes(k.name ?? "")) {
        typed = edit(typed, k) ?? typed;
        wrong = null;
        if (typed.text === "") typed = null;
        return undefined;
      }
      if (k.name === "left") go(-1);
      else if (k.name === "right") go(1);
      else if (k.name === "up") go(jump);
      else if (k.name === "down") go(-jump);
      else if (k.name === "home") go(-stops.length);
      else if (k.name === "end") go(stops.length);
      else if (DIGIT.test(k.text) || k.name === "paste") typed = edit(EMPTY, k);
      if (typed?.text === "") typed = null;
      return undefined;
    },
  };
}

/** Both ends of a long text: an address is told by them. */
const ends = (s: string, room: number): string => (width(s) <= room ? s : `${cut(s, Math.max(2, room - 6))}${s.slice(-6)}`);

/** One part of a whole, in hundredths of a percent. */
export interface Part {
  label: string;
  /** What tells it from others of that name: its address. */
  note: string;
  bps: number;
}
const WHOLE = 10_000;
const percent = (bps: number): string => `${bps / 100}%`;

/** The whole in equal parts; what does not divide goes to the first ones, so that it is a whole again. */
export function equally(count: number): number[] {
  const each = Math.floor(WHOLE / count);
  return Array.from({ length: count }, (_, i) => each + (i < WHOLE - each * count ? 1 : 0));
}

/** Weights that have to make a hundred: all of them in sight, changed with the arrows. "add": the person wants one more. */
export function weights(
  t: Theme,
  q: Asked & { parts: readonly Part[]; most: number; at?: number },
): Widget<{ bps: number[]; gone: number[]; next: "done" | "add" } | null> {
  const parts = q.parts.map((p, index) => ({ ...p, index }));
  const gone: number[] = [];
  let at = Math.min(q.at ?? 0, parts.length - 1);
  let typed = "";
  let said = "";
  const body = reader(t, q.body ?? []);
  const sum = () => parts.reduce((n, p) => n + p.bps, 0);
  const end = (next: "done" | "add") => done({ bps: parts.map((p) => p.bps), gone, next });
  /** What was typed becomes the weight; false when it is none. */
  const settle = (): boolean => {
    if (typed === "") return true;
    const n = numberIn(typed);
    typed = "";
    if (n === null || n > 100 || n < 0.01) {
      said = "A weight is from 0.01 to 100.";
      return false;
    }
    parts[at]!.bps = Math.round(n * 100);
    return true;
  };
  const move = (by: number) => {
    const p = parts[at]!;
    // Less than a percent is only typed: ← must not make it more.
    if (by < 0 && p.bps <= 100) return;
    // On to the next whole percent, whatever it was.
    p.bps = Math.max(100, Math.min(WHOLE, by > 0 ? Math.floor(p.bps / 100) * 100 + by * 100 : Math.ceil(p.bps / 100) * 100 + by * 100));
  };
  return {
    view: (columns, rows) =>
      framed(
        t,
        q,
        body,
        (inner) => {
          const low = rows < LOW;
          const most = Math.max(1, Math.min(parts.length, rows - (low ? 8 : 13)));
          const from = Math.max(0, Math.min(at - Math.floor(most / 2), parts.length - most));
          const names = Math.min(Math.max(...parts.map((p) => width(p.label))), Math.max(6, Math.floor(inner / 3)));
          const size = Math.min(30, inner - names - 14);
          const total = sum();
          const left = WHOLE - total;
          const lines = parts.slice(from, from + most).flatMap((p, i) => {
            const here = from + i === at;
            const figure = pad(here && typed ? `${typed}▏` : percent(p.bps), 7);
            const name = pad(cut(p.label, names), names);
            const row = `${here ? t.accent("❯ ") : "  "}${here ? t.accent(name) : name}  ${here ? t.bold(figure) : figure}`;
            return [
              size >= 6 ? `${row} ${(here ? t.accent : t.dim)(bar(p.bps / WHOLE, size))}` : row,
              ...(here && p.note ? (low ? [ends(p.note, inner - 4)] : wrap(p.note, inner - 4)).map((l) => `    ${t.dim(l)}`) : []),
            ];
          });
          const whole =
            left === 0 ? t.good("100%, all of it") : t.warn(`${percent(total)}, ${left > 0 ? `${percent(left)} left` : `${percent(-left)} too much`}`);
          return {
            lines: [
              ...lines,
              "",
              `${parts.length > most ? t.dim(`${at + 1} of ${parts.length} · `) : ""}${whole}`,
              ...(said ? wrap(said, inner).map(t.bad) : []),
            ],
          };
        },
        `↑↓ token · ←→ weight, or type it · e even · f fill up${parts.length < q.most ? " · a add" : ""} · x remove · Enter · Esc`,
        columns,
        rows,
      ),
    key(k: Key) {
      if (leaves(k)) {
        if (typed === "" || k.ctrl) return done(null);
        typed = "";
        return undefined;
      }
      if (body.key(k)) return undefined;
      said = "";
      if (/^[\d.]$/.test(k.text)) {
        typed += k.text;
        return undefined;
      }
      if (k.name === "backspace" && typed) {
        typed = typed.slice(0, -1);
        return undefined;
      }
      const writing = typed !== "";
      if (!settle()) return undefined;
      if (k.name === "return") {
        // The first Enter ends the number, the next one the weights.
        if (writing) at = Math.min(parts.length - 1, at + 1);
        else if (sum() === WHOLE) return end("done");
        else said = `The weights make ${percent(sum())}, not 100%. f gives what is left to the marked one, e makes all equal.`;
      } else if (k.name === "up") at = (at + parts.length - 1) % parts.length;
      else if (k.name === "down" || k.name === "tab") at = (at + 1) % parts.length;
      else if (k.name === "right") move(k.shift ? 10 : 1);
      else if (k.name === "left") move(k.shift ? -10 : -1);
      else if (k.text === "e") for (const [i, bps] of equally(parts.length).entries()) parts[i]!.bps = bps;
      else if (k.text === "f") {
        const bps = parts[at]!.bps + WHOLE - sum();
        if (bps > 0) parts[at]!.bps = bps;
        else said = "The others make more than 100% already.";
      } else if (k.text === "a" && parts.length < q.most) return end("add");
      else if ((k.text === "x" || k.name === "delete") && parts.length > 1) {
        gone.push(parts[at]!.index);
        parts.splice(at, 1);
        at = Math.min(at, parts.length - 1);
      }
      return undefined;
    },
  };
}
