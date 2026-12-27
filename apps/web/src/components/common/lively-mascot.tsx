import { useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useMascotPace } from "@/lib/mascot-pace";
import { cn } from "@/lib/utils";
import { Mascot } from "./mascot";
import { type Figure, nextVibe } from "./mascot-play";
import { useLead, useReactions } from "./mascot-stage";

/**
 * A figure that lives where it stands: it does what `mood` says, reacts to the pointer, a press and `play`, and goes back to it. `mood` "vibe": it
 * has nothing to do and passes the time, one film after another, unless the owner wants it calm (lib/mascot-pace.ts). `target`: what is pointed
 * at, when that is more than the figure itself. `leads`: it is the page's own figure, so `play` is for it and not for the mark while it is in sight;
 * "window": the one in the head of a window, which comes before the page's.
 * `take` and `onOver` are those of `Mascot`, for its own mood.
 */
export function LivelyMascot({
  mood,
  live = "once",
  target,
  leads = false,
  take = 0,
  onOver,
  className,
}: {
  mood: Figure | "vibe";
  live?: boolean | "once";
  target?: HTMLElement | null;
  leads?: boolean | "window";
  take?: number;
  onOver?: (() => void) | undefined;
  className?: string | undefined;
}) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const pace = useMascotPace();
  const [self, setSelf] = useState<HTMLElement | null>(null);
  const { reaction, id, over } = useReactions(target === undefined ? self : target, self);
  useLead(leads ? self : null, leads === "window");
  const [vibe, setVibe] = useState(() => nextVibe(null));
  const idles = mood === "vibe" && !still && pace === "lively";
  const own = idles ? vibe : mood === "vibe" ? "rest" : mood;
  return (
    <span ref={setSelf} className={cn("block shrink-0", className)}>
      <Mascot
        mood={reaction ?? own}
        take={reaction ? id : take}
        live={reaction || idles ? "once" : live}
        onOver={reaction ? over : idles ? () => setVibe(nextVibe) : onOver}
        className="size-full"
      />
    </span>
  );
}
