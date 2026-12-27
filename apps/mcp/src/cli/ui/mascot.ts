import { type Act, cellAt, COLUMNS, INKS, type Ink, type Mark, pixelsOf, type Pose, poseOf, ROWS, TONES } from "@diversify/shared/mascot";
import { cut, type Theme, width } from "./text.ts";

/**
 * The mascot in the terminal (docs/design/cli.md, "The mascot"), a component of its own: `mascot(theme, act)` gives four lines of ten columns
 * to put anywhere, `beside` puts text next to it. How it looks and what it does is shared with the panel (packages/shared/src/mascot).
 */
export const MASCOT = { width: COLUMNS, height: ROWS } as const;

/** Four pixels as one character, by which of them are on. */
const SHAPES = " ▗▖▄▝▐▞▟▘▚▌▙▀▜▛█";
const shape = (cell: readonly string[], on: (ink: string) => boolean): string => SHAPES[cell.reduce((n, ink) => n * 2 + (on(ink) ? 1 : 0), 0)]!;

export type Depth = "true" | "256" | "16" | "none";

/** Without colours the shape says it all: what is dark or white is left open, and the pupil of a white eye stands in it. */
const OPEN = ".kW";

/** Four lines of ten columns. Each closes its colours; the terminal's own background is touched only under the body. */
export function linesOf(p: Pose, depth: Depth, tones: Record<Mark[3], (s: string) => string>): string[] {
  const px = pixelsOf(p);
  const tone = TONES[p.tone];
  const inks: Record<string, Ink> = { ...INKS, ...tone, a: tone.s };
  const code = (ink: string, ground: boolean): string => {
    const [exact, near, basic] = inks[ink]!;
    if (depth === "true") return `${ground ? 48 : 38};2;${[1, 3, 5].map((i) => Number.parseInt(exact.slice(i, i + 2), 16)).join(";")}`;
    return depth === "256" ? `${ground ? 48 : 38};5;${near}` : String(basic + (ground ? 10 : 0));
  };
  /** The character of a cell and its colours. */
  const draw = (r: number, c: number): readonly [text: string, style: string] => {
    const mark = p.marks.find((m) => m[0] === r && m[1] === c);
    if (mark) return [tones[mark[3]](mark[2]), ""];
    if (depth === "none") return [shape(cellAt(px, r, c), (ink) => !OPEN.includes(ink)), ""];
    // Light falls from above; raised arms and what is under the head lie in the shade.
    const arm = (c === 0 && p.left !== "down") || (c === COLUMNS - 1 && p.right !== "down");
    const body = r === 0 ? "t" : r === ROWS - 1 || arm ? "s" : "b";
    const cell = cellAt(px, r, c).map((ink) => (ink === "b" ? body : ink));
    // The body is the ground where it can be: a terminal that leaves gaps between rows shows the ground in them.
    const last = (ink: string) => (ink === "." ? 2 : ink === body ? 1 : 0);
    const [one, two] = [...new Set(cell)].sort((a, b) => last(a) - last(b));
    if (one === ".") return [" ", ""];
    return [shape(cell, (ink) => ink === one), two === "." ? code(one!, false) : `${code(one!, false)};${code(two ?? one!, true)}`];
  };
  return Array.from({ length: ROWS }, (_, r) => {
    let out = "";
    let now = "";
    for (let c = 0; c < COLUMNS; c++) {
      const [text, style] = draw(r, c);
      if (style !== now) out += `${now && "\x1b[39;49m"}${style && `\x1b[${style}m`}`;
      now = style;
      out += text;
    }
    return `${out}${now && "\x1b[39;49m"}`;
  });
}

/** Four lines of ten columns in the colours the terminal has: true colour, 256, 16, or the shape alone. */
export function mascot(t: Theme, act: Act): string[] {
  const depth: Depth = !t.colour ? "none" : t.exact ? "true" : t.rich ? "256" : "16";
  return linesOf(poseOf(act, t.motion), depth, t);
}

/** Columns the mascot takes with the space around it. */
const ASIDE = 1 + COLUMNS + 2;
/** Columns left for words beside it; null: too narrow for both. */
export const roomBeside = (columns: number): number | null => (columns - ASIDE < 24 ? null : columns - ASIDE);

/** The mascot with lines to its right, the first level with the top of its head. In a window too narrow for both, the lines alone. */
export function beside(art: readonly string[], lines: readonly string[], columns: number): string[] {
  const room = roomBeside(columns);
  if (room === null) return lines.map((l) => cut(l, columns));
  return Array.from({ length: Math.max(art.length, lines.length) }, (_, i) => {
    const text = cut(lines[i] ?? "", room);
    const left = ` ${art[i] ?? " ".repeat(COLUMNS)}`;
    return width(text) > 0 ? `${left}  ${text}` : left;
  });
}
