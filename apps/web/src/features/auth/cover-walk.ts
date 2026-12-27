/** What the mascot does over a password field, and how it gets there (docs/design/mascot.md). It is told that there is a password, never which one. */
import { type Place, PLACES, SHEET, WAYS } from "./mascot-cover-sheet";

export interface CoverState {
  /** The owner has put a finger, a pointer or a key on the field. The focus it gets when the page opens doesn't count. */
  touched: boolean;
  /** There is something in the field. */
  typed: boolean;
  /** The password is shown as text. */
  shown: boolean;
  /** What was sent is wrong; until the next letter. */
  wrong: boolean;
  /** It is being checked, or a passkey is asked for. */
  opening: boolean;
  opened: boolean;
}

export function placeFor({ touched, typed, shown, wrong, opening, opened }: CoverState): Place {
  if (opened) return "opened";
  if (opening) return "covered";
  if (wrong) return "kind";
  if (typed) return shown ? "peek" : "covered";
  return touched ? "awake" : "asleep";
}

/** In a place, or on a way: `at` is how many pictures from its start, not a whole number. */
export type Spot = { place: Place } | { way: number; at: number };

const NAMES = Object.keys(PLACES) as Place[];
const lengthOf = (way: number) => WAYS[way]!.cells.length - 1;

/** Pictures on the shortest route between any two places; Infinity where none leads. */
const FAR = (() => {
  const far = Object.fromEntries(NAMES.map((a) => [a, Object.fromEntries(NAMES.map((b) => [b, a === b ? 0 : Infinity]))])) as Record<
    Place,
    Record<Place, number>
  >;
  WAYS.forEach(({ from, to, back }, way) => {
    far[from][to] = lengthOf(way);
    if (back) far[to][from] = lengthOf(way);
  });
  for (const via of NAMES) for (const a of NAMES) for (const b of NAMES) far[a][b] = Math.min(far[a][b], far[a][via] + far[via][b]);
  return far;
})();

/** With another way still before it, it hurries: the first letter wakes it and covers its eyes at once. */
const HURRY = 1.6;

/** The first way of the shortest route, standing at its beginning or, walked backwards, at its end. */
function setOut(place: Place, goal: Place): { way: number; at: number } | null {
  for (const [way, { from, to, back }] of WAYS.entries()) {
    const rest = FAR[place][goal] - lengthOf(way);
    if (from === place && FAR[to][goal] === rest) return { way, at: 0 };
    if (back && to === place && FAR[from][goal] === rest) return { way, at: lengthOf(way) };
  }
  return null;
}

/** Where it is `seconds` later. It may turn round in the middle of any way; where no way leads, it is simply there. */
export function walk(spot: Spot, goal: Place, seconds: number): Spot {
  let now = spot;
  let left = seconds * SHEET.fps;
  for (;;) {
    if ("place" in now) {
      if (now.place === goal) return now;
      const next = setOut(now.place, goal);
      if (!next) return { place: goal };
      now = next;
    }
    const { from, to } = WAYS[now.way]!;
    const ahead = lengthOf(now.way) - now.at;
    const longer = ahead + FAR[to][goal] - (now.at + FAR[from][goal]);
    // As far either way: it has just set out, so away from the end it stands at.
    const onward = longer === 0 ? now.at < ahead : longer < 0;
    const end = onward ? to : from;
    if (FAR[end][goal] === Infinity) return { place: goal };
    const pace = end === goal ? 1 : HURRY;
    const distance = onward ? ahead : now.at;
    if (left * pace < distance) return { way: now.way, at: now.at + (onward ? left : -left) * pace };
    left -= distance / pace;
    now = { place: end };
  }
}

/** The number of the picture to show there. */
export function cellOf(spot: Spot): number {
  return "place" in spot ? PLACES[spot.place] : WAYS[spot.way]!.cells[Math.round(spot.at)]!;
}
