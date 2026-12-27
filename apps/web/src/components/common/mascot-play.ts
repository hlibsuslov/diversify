import { FILMS, SHEETS } from "./mascot-films";

/** Every film there is: the terminal's moods (packages/shared/src/mascot), and what only the panel's figure does. */
export type Figure = keyof typeof FILMS;

/** What it does while it has nothing to do. Each begins and ends as `rest`, so any may follow any. */
export const VIBES = ["vibeSway", "vibeHum", "vibePlay"] as const satisfies readonly Figure[];

/** The next one, never the same twice in a row. `chance` is 0 to 1. */
export function nextVibe(last: Figure | null, chance = Math.random()): Figure {
  const others = VIBES.filter((v) => v !== last);
  return others[Math.min(Math.floor(chance * others.length), others.length - 1)]!;
}

/** How long a film lasts, in ms. */
export const lengthOf = (mood: Figure): number => (FILMS[mood].count / SHEETS.fps) * 1000;

/** When a single round of it is over ("once" of `pictureAt`), in ms. */
export const onceMs = (mood: Figure): number => {
  const { count, loop, still } = FILMS[mood];
  return (((loop ? count : 0) + still) / SHEETS.fps) * 1000;
};

/**
 * The picture of a film after `ms`, and whether it moves no more. A film that goes round does so for as long as it is `live`; with "once" it
 * ends at the picture it stands as: in the next round, or, in a film with an end, on the way to it.
 */
export function pictureAt(mood: Figure, live: boolean | "once", ms: number): { picture: number; over: boolean } {
  const { count, loop, still } = FILMS[mood];
  if (!live) return { picture: still, over: true };
  const n = Math.floor((ms * SHEETS.fps) / 1000);
  const end = live === "once" ? still : count - 1;
  if (!loop) return n >= end ? { picture: end, over: true } : { picture: n, over: false };
  if (live === "once" && n >= count + still) return { picture: still, over: true };
  return { picture: n % count, over: false };
}

/** How long the picture after `ms` still stands, in ms. */
export const nextPictureIn = (ms: number): number => ((Math.floor((ms * SHEETS.fps) / 1000) + 1) * 1000) / SHEETS.fps - ms;

/** `gaze` is a table, not a film: where it looks, by columns and rows (scripts/mascot/films/gaze.py). */
const GAZE = { columns: 9, rows: 9 } as const;
/** From how far away, in px, it looks as far aside as it can. */
const GAZE_REACH = 420;

export type Direction = { x: number; y: number };

/** Where a point is seen from the figure's middle, -1 to 1 each way. */
export const directionOf = (dx: number, dy: number): Direction => {
  const unit = (d: number) => Math.min(Math.max(d / GAZE_REACH, -1), 1);
  return { x: unit(dx), y: unit(dy) };
};

/** The picture of `gaze` that looks there. */
export function pictureOfGaze({ x, y }: Direction): number {
  const cell = (v: number, n: number) => Math.round(((v + 1) / 2) * (n - 1));
  return cell(y, GAZE.rows) * GAZE.columns + cell(x, GAZE.columns);
}
