import { useEffect, useRef, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { cellOf, type CoverState, placeFor, type Spot, walk } from "./cover-walk";
import { type Place, SHEET } from "./mascot-cover-sheet";

/** The nearest still, until the sheet is there. */
const STILL: Record<Place, string> = {
  asleep: "/mascot/sleep.webp",
  awake: "/mascot/rest.webp",
  covered: "/mascot/shy.webp",
  peek: "/mascot/shy.webp",
  kind: "/mascot/rest.webp",
  opened: "/mascot/happy.webp",
};

/** The sheet once it can be drawn without a pause; null until then, and for good if it doesn't come. */
function useSheet(): HTMLImageElement | null {
  const [sheet, setSheet] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    let gone = false;
    const image = new Image();
    image.src = "/mascot/cover.webp";
    image.decode().then(
      () => !gone && setSheet(image),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, []);
  return sheet;
}

/**
 * The mascot over a password field: it covers its eyes while there is a password, peeks when it is shown, and is found when the vault opens. It
 * moves only from one state to the next and can turn round half way. Decoration for a screen reader: the words of the form say all of it. It gets
 * no password, only that there is one. Give it a height.
 */
export function MascotCover({ className, ...state }: CoverState & { className?: string }) {
  const goal = placeFor(state);
  const calm = useMediaQuery("(prefers-reduced-motion: reduce)");
  const sheet = useSheet();
  const canvas = useRef<HTMLCanvasElement>(null);
  const spot = useRef<Spot>({ place: goal });

  useEffect(() => {
    const paper = canvas.current?.getContext("2d");
    if (!sheet || !paper || calm) spot.current = { place: goal };
    if (!sheet || !paper) return;
    const { side, columns } = SHEET;
    let shown = -1;
    const draw = () => {
      const cell = cellOf(spot.current);
      if (cell === shown) return;
      shown = cell;
      paper.clearRect(0, 0, side, side);
      paper.drawImage(sheet, (cell % columns) * side, Math.floor(cell / columns) * side, side, side, 0, 0, side, side);
    };
    const there = () => "place" in spot.current && spot.current.place === goal;
    let before = performance.now();
    let next = 0;
    const tick = (now: number) => {
      // After a stall it goes on from where it was, it doesn't leap.
      spot.current = walk(spot.current, goal, Math.min(Math.max(now - before, 0), 50) / 1000);
      before = now;
      draw();
      if (!there()) next = requestAnimationFrame(tick);
    };
    draw();
    if (!there()) next = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(next);
  }, [goal, calm, sheet]);

  return (
    <div aria-hidden="true" data-mascot={goal} className={cn("relative aspect-square select-none", className)}>
      {!sheet && <img src={STILL[goal]} alt="" draggable={false} className="absolute inset-0 size-full" />}
      <canvas ref={canvas} width={SHEET.side} height={SHEET.side} className="absolute inset-0 size-full" />
    </div>
  );
}
