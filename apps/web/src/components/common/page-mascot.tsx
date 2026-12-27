import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useMascotPace } from "@/lib/mascot-pace";
import { cn } from "@/lib/utils";
import { LivelyMascot } from "./lively-mascot";
import { useStageTaken, useStandsInHead } from "./mascot-stage";
import { useAnswers } from "./use-answers";
import { begin, cued, newActs, next, type Part } from "./page-scene";

/** Whether a page has room for its figure in its head. Narrower, every line of the head is full, and the mark stands right above. */
const usePageFigure = (): boolean => useMediaQuery("(min-width: 1024px)");

/** Away from the tab for this long, coming back is an arrival. */
const AWAY_MS = 5 * 60_000;

/**
 * The figure that lives on a page. It has a place of its own in the page's head, level with what the page is about, and `className` gives it its
 * size; the place is kept while the page loads. It plays its `part` (page-scene.ts), and there is none while an empty or a failed page has a
 * figure. What you do on the page is answered by it, or by the mark while it is not there (mascot-stage.ts).
 */
export function PageMascot({ part, className }: { part: Part | null; className?: string }) {
  const room = usePageFigure();
  const taken = useStageTaken();
  const there = room && !taken;
  useAnswers();
  useStandsInHead(there);
  return there && <span className={cn("block shrink-0", className)}>{part && <Actor part={part} />}</span>;
}

function Actor({ part }: { part: Part }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const calm = useMascotPace() === "calm" || still;
  const [stage, setStage] = useState(() => begin(part.arrives));
  const { doing, pastime } = part;
  const played = useRef(part);
  useEffect(() => {
    const before = played.current;
    played.current = part;
    const acts = newActs(before, part);
    if (acts) setStage((s) => cued(s, acts));
  }, [part]);

  useEffect(() => {
    let left = 0;
    const onChange = () => {
      if (document.hidden) left = Date.now();
      else if (left && Date.now() - left > AWAY_MS) setStage((s) => cued(s, played.current.arrives));
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);

  // On a quiet page, wanted calm, or without motion, where the pictures would only flicker past: idle, it stands as what it does here.
  const stands = (calm || part.quiet) && stage.idled > 0;
  return (
    <LivelyMascot
      // It covers its eyes at once, whatever it was doing.
      key={doing?.still ? "still" : "acts"}
      leads
      mood={doing?.mood ?? (stands ? (pastime ?? "rest") : stage.acts[0])}
      live={doing ? !doing.still : "once"}
      take={stage.take}
      onOver={doing || stands ? undefined : () => setStage((s) => next(s, pastime))}
      className="size-full"
    />
  );
}
