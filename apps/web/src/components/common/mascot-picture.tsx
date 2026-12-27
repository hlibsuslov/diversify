import { useState } from "react";
import { cn } from "@/lib/utils";

/** The moods there is a picture of in public/mascot (made by scripts/mascot). */
export type PictureMood = "rest" | "hello" | "away" | "wait";
/** What may come next on the same screen: loaded along, so that a change of mood never leaves a gap. */
const NEXT: Partial<Record<PictureMood, readonly PictureMood[]>> = {
  hello: ["wait", "rest"],
  rest: ["wait"],
};

/**
 * The mascot in its big form (docs/design/mascot.md): only on the screens before the app opens, one to a screen. It greets once, then stands
 * still; it shakes its head once over what was `refused`. Over a password stands MascotCover instead. Decoration for a screen reader: the words
 * under it say what is going on.
 */
export function MascotPicture({ mood, refused = false, className }: { mood: PictureMood; refused?: boolean; className?: string }) {
  const [shown, setShown] = useState<readonly PictureMood[]>([mood]);
  const all = [...new Set([...shown, mood, ...(NEXT[mood] ?? [])])];
  if (all.length > shown.length) setShown(all);
  return (
    <div aria-hidden="true" data-mascot={mood} className={cn("relative aspect-square select-none", refused && "motion-safe:animate-code-shake", className)}>
      {all.map((m) => (
        <picture key={m}>
          {m === "hello" && <source media="(prefers-reduced-motion: no-preference)" srcSet="/mascot/hello-once.webp" />}
          <img
            src={`/mascot/${m}.webp`}
            alt=""
            draggable={false}
            className={cn("absolute inset-0 size-full transition-opacity duration-150 motion-reduce:transition-none", m !== mood && "opacity-0")}
          />
        </picture>
      ))}
    </div>
  );
}
