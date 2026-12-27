import { between, type Pose, REST } from "./body.ts";
import { type Clip, CLIPS, type Mood } from "./clips.ts";

export const MOODS = Object.keys(CLIPS) as Mood[];
const clip = (mood: Mood): Clip => CLIPS[mood];

/** What it does, for how long already, and what it did when that began. Everything drawn follows from this alone. */
export interface Act {
  mood: Mood;
  ms: number;
  from?: { mood: Mood; ms: number } | undefined;
  /** Moves also where it only shows how things stand (`idle` in clips.ts). */
  idle?: boolean;
}

/** What it does at each step of a buy, by the status of the transaction. */
export const STEP_MOODS = { pending: "look", quoted: "check", simulated: "sign", signed: "send", submitted: "confirm" } as const satisfies Record<string, Mood>;

/** How long a mood that ends takes, ms; null: it goes round. */
export const lengthOf = (mood: Mood, idle = false): number | null => (clip(mood).loop || (idle && clip(mood).idle) ? null : (clip(mood).lasts ?? 0));

/** What a part is at a moment. */
function valueAt<K extends keyof Pose>(mood: Mood, part: K, ms: number, idle: boolean): Pose[K] {
  const { loop, lasts, pose, moves, idle: apart } = clip(mood);
  const track = (idle && apart ? apart : moves)?.[part];
  let is = pose?.[part] ?? REST[part];
  if (!track) return is;
  const round = track.every ?? (loop && lasts);
  const at = round ? Math.max(0, ms) % round : Math.max(0, ms);
  for (const [since, value] of Object.entries(track)) if (Number(since) <= at) is = value as Pose[K];
  return is;
}

/** When the eyes close for a moment while something goes on, ms: not evenly, once twice in a row. */
const BLINKS = [1_900, 5_200, 5_520, 9_800, 12_700, 18_600] as const;
const BLINKS_AGAIN = 21_000;
const BLINK = 100;
/** How late the point of the head and the legs follow a lean, ms: first by all of it, then by half. */
const LAG = 80;

/** The pose of a mood `ms` after it began. Where nothing may move, the picture that says it best. `idle`: as in Act. */
export function poseAt(mood: Mood, ms: number, motion = true, idle = false): Pose {
  const { loop, still, lasts = 0, idle: apart } = clip(mood);
  if (!motion) return still ? { ...REST, ...still } : poseAt(mood, lasts);
  const now = Object.fromEntries(Object.keys(REST).map((part) => [part, valueAt(mood, part as keyof Pose, ms, idle)])) as unknown as Pose;
  const behind = [LAG, 2 * LAG].reduce((n, late) => n + valueAt(mood, "lean", ms - late, idle) - now.lean, 0);
  now.tip += behind;
  if (behind !== 0 && now.legs === "rest") now.legs = behind < 0 ? "left" : "right";
  if ((loop || (idle && apart)) && now.eyes === "open" && BLINKS.some((at) => ms % BLINKS_AGAIN >= at && ms % BLINKS_AGAIN < at + BLINK)) now.eyes = "shut";
  return now;
}

/** How long the way from one mood to the next takes, ms. */
const PASSING = 160;

export function poseOf({ mood, ms, from, idle }: Act, motion = true): Pose {
  const pose = poseAt(mood, ms, motion, idle);
  if (!motion || !from || ms >= PASSING) return pose;
  const half = between(poseAt(from.mood, from.ms, true, idle), pose);
  // It has gathered its legs: now it is down, up or off the ground, or a crouch before a hop would never be seen.
  return ms < PASSING / 2 ? half : { ...between(half, pose), body: pose.body, legs: pose.legs, eyes: pose.eyes };
}

/** A step of a buy may be over in 50 ms: what goes on is shown at least this long, ms, then whatever goes on by then. */
const HOLD = 480;

/** What has to be over before the next thing, ms: a gesture is held, getting up is finished. */
const busyFor = (mood: Mood): number => (clip(mood).loop ? HOLD : mood === "resume" ? lengthOf("resume")! : 0);
/** What had to wait goes on: it gets up first. */
const nextOf = (mood: Mood, asked: Mood): Mood => (mood === "wait" && clip(asked).loop ? "resume" : asked);

/**
 * Keeps what the mascot does and since when. Asked the same again, it goes on; asked for something else, it finishes the gesture first.
 * Where nothing may move there are no gestures to finish: it changes at once, and only when things do.
 * `idle`: how things stand moves too, for a place that is about the mascot itself; everywhere else it is one picture.
 */
export function director(motion = true, { idle }: Pick<Act, "idle"> = {}): (mood: Mood, now?: number) => Act {
  let act: { mood: Mood; since: number; from?: Act["from"] } | null = null;
  return (asked, now = Date.now()) => {
    // A clock that was set back would hold the present picture until it has caught up.
    if (act && now < act.since) act = { mood: act.mood, since: now };
    const ms = act ? now - act.since : 0;
    if (!act || (!motion && asked !== act.mood)) act = { mood: asked, since: now };
    else if (asked !== act.mood) {
      const next = nextOf(act.mood, asked);
      if (ms >= busyFor(act.mood) || !clip(next).loop) act = { mood: next, since: now, from: { mood: act.mood, ms } };
    }
    return { mood: act.mood, ms: now - act.since, from: act.from, idle };
  };
}
