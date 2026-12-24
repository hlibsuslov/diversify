import type { Key } from "./screen.ts";
import { graphemes, width } from "./text.ts";

/** The line being typed; it may hold several lines. */
export interface Line {
  text: string;
  at: number;
}
export const EMPTY: Line = { text: "", at: 0 };
export const lineOf = (text: string): Line => ({ text, at: text.length });

const before = (l: Line) => l.text.slice(0, l.at);
const after = (l: Line) => l.text.slice(l.at);
const left = (l: Line): number => l.at - (graphemes(before(l)).at(-1)?.length ?? 0);
const right = (l: Line): number => l.at + (graphemes(after(l))[0]?.length ?? 0);
const wordLeft = (l: Line): number => /(?:[^\s]+\s*|\s+)$/.exec(before(l))?.index ?? 0;
const wordRight = (l: Line): number => l.at + (/^\s*[^\s]*/.exec(after(l))?.[0].length ?? 0);
const lineStart = (l: Line): number => before(l).lastIndexOf("\n") + 1;
const lineEnd = (l: Line): number => {
  const next = l.text.indexOf("\n", l.at);
  return next === -1 ? l.text.length : next;
};
const drop = (l: Line, from: number, to: number): Line => ({ text: l.text.slice(0, from) + l.text.slice(to), at: from });
export const insert = (l: Line, text: string): Line => ({ text: before(l) + text + after(l), at: l.at + text.length });

/** Pasted text without what a terminal would act on; its lines stay. */
export const pasted = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/\t/g, "  ")
    .replace(/[^\P{C}\n]/gu, "");

/** The line after a key, or null when the key is not one of editing. The keys are those of readline. */
export function edit(l: Line, k: Key): Line | null {
  if (k.name === "paste") return insert(l, pasted(k.text));
  if (k.ctrl) {
    switch (k.name) {
      case "a":
        return { ...l, at: lineStart(l) };
      case "e":
        return { ...l, at: lineEnd(l) };
      case "b":
        return { ...l, at: left(l) };
      case "f":
        return { ...l, at: right(l) };
      case "h":
        return drop(l, left(l), l.at);
      case "j":
        return insert(l, "\n");
      case "k":
        return drop(l, l.at, lineEnd(l));
      case "u":
        return drop(l, lineStart(l), l.at);
      case "w":
        return drop(l, wordLeft(l), l.at);
      case "left":
        return { ...l, at: wordLeft(l) };
      case "right":
        return { ...l, at: wordRight(l) };
      default:
        return null;
    }
  }
  switch (k.name) {
    case "left":
      return { ...l, at: k.meta ? wordLeft(l) : left(l) };
    case "right":
      return { ...l, at: k.meta ? wordRight(l) : right(l) };
    case "home":
      return { ...l, at: lineStart(l) };
    case "end":
      return { ...l, at: lineEnd(l) };
    case "backspace":
      return drop(l, k.meta ? wordLeft(l) : left(l), l.at);
    case "delete":
      return drop(l, l.at, right(l));
  }
  if (k.meta) {
    if (k.name === "b") return { ...l, at: wordLeft(l) };
    if (k.name === "f") return { ...l, at: wordRight(l) };
    if (k.name === "d") return drop(l, l.at, wordRight(l));
    if (k.name === "return") return insert(l, "\n");
    return null;
  }
  return k.text !== "" && !/\p{C}/u.test(k.text) ? insert(l, k.text) : null;
}

/** The line in rows of `room` columns, and where the cursor stands in them. */
export function layout(l: Line, room: number): { rows: string[]; row: number; col: number } {
  const rows: string[] = [""];
  let used = 0;
  let row = 0;
  let col = 0;
  let index = 0;
  const mark = () => {
    if (index === l.at) [row, col] = [rows.length - 1, used];
  };
  for (const g of graphemes(l.text)) {
    if (g !== "\n" && used + width(g) > room) {
      rows.push("");
      used = 0;
    }
    mark();
    if (g === "\n") {
      rows.push("");
      used = 0;
    } else {
      rows[rows.length - 1] += g;
      used += width(g);
    }
    index += g.length;
  }
  if (used >= room) {
    rows.push("");
    used = 0;
  }
  mark();
  return { rows, row, col };
}
