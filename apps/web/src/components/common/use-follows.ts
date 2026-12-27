import { useEffect, useState } from "react";

/** How long it looks where the mouse stopped before it goes back to its own. */
const CALMS_MS = 4_000;

/** Whether the mouse is moving over `on` (the window: anywhere on the page), or did a moment ago. */
export function useFollows(on: Window | HTMLElement | null): boolean {
  const [follows, setFollows] = useState(false);
  useEffect(() => {
    if (!on) return;
    let calms: ReturnType<typeof setTimeout>;
    const move = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(calms);
      calms = setTimeout(() => setFollows(false), CALMS_MS);
      setFollows(true);
    };
    const listener = move as EventListener;
    on.addEventListener("pointermove", listener, { passive: true });
    return () => {
      clearTimeout(calms);
      on.removeEventListener("pointermove", listener);
      setFollows(false);
    };
  }, [on]);
  return follows;
}
