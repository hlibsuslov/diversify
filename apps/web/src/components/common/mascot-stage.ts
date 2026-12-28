import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Figure } from "./mascot-play";

/** What was done on the page just now, for the figure on it: a switch was turned, a form saved. `id` tells one from the next. */
type Played = { mood: Figure; id: number; to: HTMLElement | null };

let played: Played | null = null;
/** The page's own figure, while it is in sight. */
let lead: HTMLElement | null = null;
/** The figures in the heads of open windows, the last opened at the end: what is done there is done under their eyes. */
const windows: HTMLElement[] = [];
const listeners = new Set<() => void>();

/**
 * The figure on this page reacts, once. For what you did, not for what the engine did: that is told by the mark and the pop-ups. While the page's
 * own figure (`useLead`) is in sight it alone reacts; scrolled away, or on a page without one, the mark does, which is always there. An open
 * window with a leading figure comes first.
 */
export function play(mood: Figure): void {
  played = { mood, id: (played?.id ?? 0) + 1, to: windows.at(-1) ?? lead };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
/** Only what comes while the figure is on the screen, and not for another one: a page opened afterwards has nothing to do with it. */
function usePlayed(self: HTMLElement | null): Played | null {
  const now = useSyncExternalStore(subscribe, () => played);
  const [first] = useState(now);
  return now === first || (now?.to && now.to !== self) ? null : now;
}

/** Under the top bar it is out of sight, too. */
const BAR = "-64px 0px 0px";

/** This figure is the page's own: what is done on the page is for it, not for the mark, for as long as most of it is in sight. `over`: a window's. */
export function useLead(self: HTMLElement | null, over = false): void {
  useEffect(() => {
    if (!self) return;
    if (over) {
      windows.push(self);
      return () => void windows.splice(windows.indexOf(self), 1);
    }
    const leave = () => {
      if (lead === self) lead = null;
    };
    const look = (seen: IntersectionObserverEntry[]) => {
      if (seen.at(-1)?.isIntersecting) lead = self;
      else leave();
    };
    const observer = new IntersectionObserver(look, { rootMargin: BAR, threshold: 0.5 });
    observer.observe(self);
    return () => {
      observer.disconnect();
      leave();
    };
  }, [self, over]);
}

/** How many figures of a kind are on the screen, for others to know. */
class Count {
  private n = 0;
  private readonly heard = new Set<() => void>();
  readonly any = () => this.n > 0;
  readonly hear = (listener: () => void) => {
    this.heard.add(listener);
    return () => void this.heard.delete(listener);
  };
  /** One more, until the returned function is called. */
  add(by = 1): () => void {
    this.n += by;
    for (const listener of this.heard) listener();
    return () => void this.add(-by);
  }
}
const takers = new Count();
const heads = new Count();

/** This figure has the page for as long as it is there: the one in the page's head (page-mascot.tsx) gives way to it. */
export const useTakesStage = (): void => useLayoutEffect(() => takers.add(), []);
export const useStageTaken = (): boolean => useSyncExternalStore(takers.hear, takers.any);

/** The page has a figure in its head: a line that says "nothing found" needs none of its own. */
export const useStandsInHead = (there: boolean): void => useLayoutEffect(() => (there ? heads.add() : undefined), [there]);
export const useHeadFigure = (): boolean => useSyncExternalStore(heads.hear, heads.any);

const secrets = new Count();
/** A secret is being typed on this page: the figure in its head shuts its eyes for as long as it is. */
export const useSecretTyped = (typed: boolean): void => useLayoutEffect(() => (typed ? secrets.add() : undefined), [typed]);
export const useSecretOnPage = (): boolean => useSyncExternalStore(secrets.hear, secrets.any);

/** Presses in a row, each within PRESS_GAP_MS of the last, until it is dizzy. */
const DIZZY_AFTER = 4;
const PRESS_GAP_MS = 900;

/**
 * What it does because of you: notices the pointer, is tickled by a press, dizzy after many, and reacts to what `play` is told. `null`: nothing.
 * `target` is what is pointed at: the figure (`self`), or the link it stands in. `over` is for `onOver` of the figure.
 */
export function useReactions(target: HTMLElement | null, self = target): { reaction: Figure | null; id: number; over: () => void } {
  const [now, setNow] = useState<{ mood: Figure; id: number } | null>(null);
  const told = usePlayed(self);
  useEffect(() => {
    if (told) setNow({ mood: told.mood, id: -told.id });
  }, [told]);

  useEffect(() => {
    if (!target) return;
    let presses = 0;
    let last = 0;
    let id = 0;
    const act = (mood: Figure) => setNow({ mood, id: ++id });
    const enter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") setNow((n) => n ?? { mood: "perk", id: ++id });
    };
    const leave = () => setNow((n) => (n?.mood === "perk" ? null : n));
    const press = (e: PointerEvent) => {
      if (e.button !== 0) return;
      presses = e.timeStamp - last < PRESS_GAP_MS ? presses + 1 : 1;
      last = e.timeStamp;
      act(presses >= DIZZY_AFTER ? "dizzy" : "giggle");
      if (presses >= DIZZY_AFTER) presses = 0;
    };
    // Enter on the link it stands in: a click without a press.
    const key = (e: MouseEvent) => {
      if (e.detail === 0) act("giggle");
    };
    target.addEventListener("click", key);
    target.addEventListener("pointerenter", enter);
    target.addEventListener("pointerleave", leave);
    target.addEventListener("pointerdown", press);
    return () => {
      target.removeEventListener("click", key);
      target.removeEventListener("pointerenter", enter);
      target.removeEventListener("pointerleave", leave);
      target.removeEventListener("pointerdown", press);
    };
  }, [target]);

  // While the pointer stays, it stays with you.
  const over = useCallback(() => setNow((n) => (n?.mood === "perk" ? n : null)), []);
  return { reaction: now?.mood ?? null, id: now?.id ?? 0, over };
}
