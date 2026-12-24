import { CLIPS } from "./mascot-clips.ts";
import { cut, pad, width, type Theme } from "./text.ts";

/**
 * The mascot (docs/design/cli.md, "The mascot"), a component of its own: `mascot(theme, mood, ms)` gives four lines of eight columns to put
 * anywhere, `beside` puts text next to it. The brand's drawing is 16×7 cells, a third of a laptop's 24 rows; this is that drawing at exactly
 * half the size, so its proportions are the same (test/cli-mascot.test.ts holds the original and compares).
 */
export const MASCOT = {
  color: "#68C9F5",
  width: 8,
  height: 4,
  /** Two pixels to a cell across and two down, "#" is body. The tentacles below are stated by every frame. */
  head: ["......####......", "....########....", "...##########...", "..###..##..###..", "..############.."],
} as const;
/** The upper of the two pixel rows of the eyes, counted in `head`, and where each begins. */
const EYE = { row: 2, at: [5, 9] } as const;

/** What of an eye is open: the row above, and its own. */
export type Eyes = readonly [upper: string, lower: string];
export type Legs = readonly [string, string];
export type Mark = readonly [row: number, col: number, text: string, tone: "dim" | "good" | "warn" | "bad" | "accent"];
export interface Frame {
  /** How long it stands, ms. */
  ms: number;
  eyes?: readonly [left: Eyes, right: Eyes];
  legs?: Legs;
  /** The tips of raised arms, seen beside the head. */
  tips?: "left" | "right" | "both";
  /** Half a row higher, off the ground. */
  up?: boolean;
  /** Beside the body, by cell. */
  marks?: readonly Mark[];
}
export interface Clip {
  loop: boolean;
  frames: readonly Frame[];
}
export type Mood = keyof typeof CLIPS;
export const MOODS = Object.keys(CLIPS) as Mood[];

/** Seven rows of sixteen pixels. */
export function pixelsOf(f: Omit<Frame, "ms">): string[] {
  const open = ["..", "##"] as const;
  const eyes = f.eyes ?? [open, open];
  const head = MASCOT.head.map((row, r) => {
    const px = [...row];
    // Closed first, then what is open of them is cut out.
    for (const [i, at] of EYE.at.entries())
      for (const c of [0, 1]) if (r === EYE.row || r === EYE.row + 1) px[at + c] = eyes[i]![r - EYE.row]![c] === "#" ? "." : "#";
    if (r === 4) {
      if (f.tips === "left" || f.tips === "both") px[0] = "#";
      if (f.tips === "right" || f.tips === "both") px[15] = "#";
    }
    return px.join("");
  });
  return [...head, ...(f.legs ?? ["..##..#..#..##..", ".##..##..##..##."])];
}

/** The four pixels of a cell as one character: upper left, upper right, lower left, lower right. */
const CELLS = " ▗▖▄▝▐▞▟▘▚▌▙▀▜▛█";

/** Four rows of eight cells, without colours. */
export function rowsOf(f: Omit<Frame, "ms">): string[] {
  const empty = ".".repeat(16);
  const px = f.up ? [...pixelsOf(f), empty] : [empty, ...pixelsOf(f)];
  return Array.from({ length: MASCOT.height }, (_, r) =>
    Array.from({ length: MASCOT.width }, (_c, c) => {
      const on = (row: number, col: number) => (px[row]![col] === "#" ? 1 : 0);
      return CELLS[on(2 * r, 2 * c) * 8 + on(2 * r, 2 * c + 1) * 4 + on(2 * r + 1, 2 * c) * 2 + on(2 * r + 1, 2 * c + 1)]!;
    }).join(""),
  );
}

/** The frame of a mood `ms` after it began. Where nothing may move, the pose it ends in; of one that goes round, the drawing itself. */
export function frameAt(mood: Mood, ms: number, motion = true): Frame {
  const { loop, frames }: Clip = CLIPS[mood];
  const last = frames.at(-1)!;
  if (!motion) return loop ? CLIPS.rest.frames[0] : last;
  let left = loop ? Math.max(0, ms) % frames.reduce((n, f) => n + f.ms, 0) : Math.max(0, ms);
  for (const f of frames) {
    if (left < f.ms) return f;
    left -= f.ms;
  }
  return last;
}

/** How long a mood that ends takes, ms; null: it goes round. */
export const lengthOf = (mood: Mood): number | null => {
  const { loop, frames }: Clip = CLIPS[mood];
  return loop ? null : frames.reduce((n, f) => n + f.ms, 0);
};

/** When each mood began: a mood that goes on does not start over with every drawing. */
export function moodClock(): (mood: Mood) => number {
  let now: { mood: Mood; since: number } | null = null;
  return (mood) => {
    if (now?.mood !== mood) now = { mood, since: Date.now() };
    return now.since;
  };
}

/** Four lines of eight columns, in the brand's colour as far as the terminal has it. */
export function mascot(t: Theme, mood: Mood, ms = 0): string[] {
  const f = frameAt(mood, ms, t.motion);
  return rowsOf(f).map((row, r) => {
    let out = "";
    let at = 0;
    for (const [, col, text, tone] of (f.marks ?? []).filter((m) => m[0] === r).sort((a, b) => a[1] - b[1])) {
      out += t.brand(row.slice(at, col)) + t[tone](text);
      at = col + 1;
    }
    return out + t.brand(row.slice(at));
  });
}

/** The mascot with lines to its right. In a window too narrow for both, the lines alone. */
export function beside(art: readonly string[], lines: readonly string[], columns: number): string[] {
  const room = columns - MASCOT.width - 4;
  if (room < 24) return lines.map((l) => cut(l, columns));
  return Array.from({ length: Math.max(art.length, lines.length) }, (_, i) => {
    const text = cut(lines[i] ?? "", room);
    const left = `  ${art[i] ?? " ".repeat(MASCOT.width)}`;
    return width(text) > 0 ? `${left}  ${text}` : pad(left, MASCOT.width + 2);
  });
}
