import { between, COLUMNS, type Depth, linesOf, type Pose, REST, ROWS } from "./mascot-body.ts";
import { type Clip, CLIPS, type Mood } from "./mascot-clips.ts";
import { cut, type Theme, width } from "./text.ts";

/**
 * The mascot (docs/design/cli.md, "The mascot"), a component of its own: `mascot(theme, act)` gives four lines of ten columns to put anywhere,
 * `beside` puts text next to it, `director` says since when it does what. How it looks is in mascot-body.ts, what it does in mascot-clips.ts.
 */
export type { Mood };
export const MASCOT = { width: COLUMNS, height: ROWS } as const;
export const MOODS = Object.keys(CLIPS) as Mood[];
const clip = (mood: Mood): Clip => CLIPS[mood];

/** What it does, for how long already, and what it did when that began. Everything drawn follows from this alone. */
export interface Act {
  mood: Mood;
  ms: number;
  from?: { mood: Mood; ms: number } | undefined;
}

/** How long a mood that ends takes, ms; null: it goes round. */
export const lengthOf = (mood: Mood): number | null => (clip(mood).loop ? null : (clip(mood).lasts ?? 0));

/** What a part is at a moment. */
function valueAt<K extends keyof Pose>(mood: Mood, part: K, ms: number): Pose[K] {
  const { loop, lasts = 0, pose, moves } = clip(mood);
  const track = moves?.[part];
  let is = pose?.[part] ?? REST[part];
  if (!track) return is;
  const at = loop ? Math.max(0, ms) % (track.every ?? lasts) : Math.max(0, ms);
  for (const [since, value] of Object.entries(track)) if (Number(since) <= at) is = value as Pose[K];
  return is;
}

/** When the eyes close for a moment while something goes on, ms: not evenly, once twice in a row. */
const BLINKS = [1_900, 5_200, 5_520, 9_800, 12_700, 18_600] as const;
const BLINKS_AGAIN = 21_000;
const BLINK = 100;
/** How late the point of the head and the legs follow a lean, ms: first by all of it, then by half. */
const LAG = 80;

/** The pose of a mood `ms` after it began. Where nothing may move, the picture that says it best. */
export function poseAt(mood: Mood, ms: number, motion = true): Pose {
  const { loop, still, lasts = 0 } = clip(mood);
  if (!motion) return still ? { ...REST, ...still } : poseAt(mood, lasts);
  const now = Object.fromEntries(Object.keys(REST).map((part) => [part, valueAt(mood, part as keyof Pose, ms)])) as unknown as Pose;
  const behind = [LAG, 2 * LAG].reduce((n, late) => n + valueAt(mood, "lean", ms - late) - now.lean, 0);
  now.tip += behind;
  if (behind !== 0 && now.legs === "rest") now.legs = behind < 0 ? "left" : "right";
  if (loop && now.eyes === "open" && BLINKS.some((at) => ms % BLINKS_AGAIN >= at && ms % BLINKS_AGAIN < at + BLINK)) now.eyes = "shut";
  return now;
}

/** How long the way from one mood to the next takes, ms. */
const PASSING = 160;
export function poseOf({ mood, ms, from }: Act, motion = true): Pose {
  const pose = poseAt(mood, ms, motion);
  if (!motion || !from || ms >= PASSING) return pose;
  const half = between(poseAt(from.mood, from.ms), pose);
  return ms < PASSING / 2 ? half : { ...between(half, pose), eyes: pose.eyes };
}

/** A step of a buy may be over in 50 ms: what goes on is shown at least this long, ms, then whatever goes on by then. */
const HOLD = 480;

/**
 * Keeps what the mascot does and since when. Asked the same again, it goes on; asked for something else, it finishes the gesture first.
 * Where nothing may move there are no gestures to finish: it changes at once, and only when things do.
 */
export function director(motion = true): (mood: Mood, now?: number) => Act {
  let act: { mood: Mood; since: number; from?: Act["from"] } | null = null;
  return (asked, now = Date.now()) => {
    // A clock that was set back would hold the present picture until it has caught up.
    if (act && now < act.since) act = { mood: act.mood, since: now };
    const ms = act ? now - act.since : 0;
    if (!act || (!motion && asked !== act.mood)) act = { mood: asked, since: now };
    else if (asked !== act.mood) {
      // What had to wait goes on: it gets up first.
      const next: Mood = act.mood === "wait" && clip(asked).loop ? "resume" : asked;
      const busy = clip(act.mood).loop ? HOLD : act.mood === "resume" ? lengthOf("resume")! : 0;
      if (ms >= busy || !clip(next).loop) act = { mood: next, since: now, from: { mood: act.mood, ms } };
    }
    return { mood: act.mood, ms: now - act.since, from: act.from };
  };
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
