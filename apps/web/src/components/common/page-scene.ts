import { type Figure, nextVibe } from "./mascot-play";

/** What a page's figure has to do right now: a page says it with a pure function of its own (its `*-scene.ts`). */
export interface Part {
  /** Another one: it arrives again. */
  scene: string;
  /** Played once each, in this order, as you come: to the page, to another scene, back to the tab after a while. */
  arrives: readonly Figure[];
  /** What you did or what happened, always the same ones in the same order: another `key` plays its `acts` once each. */
  cues?: readonly { key: string; acts: readonly Figure[] }[];
  /** Goes on for as long as it is so, over everything else. `still`: as a picture. */
  doing?: { mood: Figure; still?: boolean } | null;
  /** What it comes back to now and then while nothing happens; without it, it only passes the time. */
  pastime?: Figure;
  /** The page is for reading: between what happens it stands still. */
  quiet?: boolean;
}

/** What it plays now and after that; how many films it has idled; `take` tells a film from the same one played again. */
export interface Stage {
  acts: readonly [Figure, ...Figure[]];
  idled: number;
  take: number;
}

/** After this many films with nothing new, about three minutes (a rest lasts 4 s, most others 10), nobody seems to look: it calms down. */
const CALMS_AFTER = 24;

/** Two breaths at rest, then something: what it does here, or what it passes the time with, by turns. Later it mostly just stands there. */
export function idleAct(n: number, last: Figure, pastime?: Figure, chance?: number): Figure {
  if (n % (n > CALMS_AFTER ? 9 : 3) !== 0) return "rest";
  return pastime && n % 2 === 0 ? pastime : nextVibe(last, chance);
}

const acting = (acts: readonly Figure[]): Stage["acts"] => [acts[0] ?? "rest", ...acts.slice(1)];

export const begin = (acts: readonly Figure[]): Stage => ({ acts: acting(acts), idled: 0, take: 0 });

/** What another part has it play at once: the arrival in another scene, else the first cue with something new. */
export function newActs(before: Part, part: Part): readonly Figure[] | null {
  if (before.scene !== part.scene) return part.arrives;
  return part.cues?.find((cue, i) => cue.key !== before.cues?.[i]?.key)?.acts ?? null;
}

/** Something new. What it is doing already goes on instead of starting again: a search changes with every few letters. */
export function cued(stage: Stage, acts: readonly Figure[]): Stage {
  const goesOn = acts.length > 0 && acts[0] === stage.acts[0];
  return { acts: acting(acts), idled: 0, take: goesOn ? stage.take : stage.take + 1 };
}

/** A film is over. */
export function next(stage: Stage, pastime?: Figure, chance?: number): Stage {
  const [now, ...then] = stage.acts;
  const take = stage.take + 1;
  if (then.length > 0) return { acts: acting(then), idled: 0, take };
  const idled = stage.idled + 1;
  return { acts: [idleAct(idled, now, pastime, chance)], idled, take };
}
