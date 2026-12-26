import { useRef, type TouchEvent } from "react";

/** Dragged this far down, or flicked this fast, a sheet closes. */
const CLOSE_PX = 80;
const CLOSE_PX_PER_MS = 0.5;

/** A bottom sheet follows a finger down and closes; a short drag springs back. Spread on the sheet; content scrolled down scrolls first. */
export function useSwipeDown(onClose: () => void) {
  const start = useRef<{ y: number; at: number } | null>(null);
  const moveTo = (el: HTMLElement, y: number, animate: boolean) => {
    el.style.transition = animate ? "transform 160ms ease-out" : "none";
    el.style.transform = y > 0 ? `translateY(${y}px)` : "";
  };
  const dragged = (e: TouchEvent<HTMLElement>) => (start.current ? (e.changedTouches[0]?.clientY ?? 0) - start.current.y : 0);
  return {
    onTouchStart: (e: TouchEvent<HTMLElement>) => {
      const touch = e.touches[0];
      start.current = touch && e.touches.length === 1 && e.currentTarget.scrollTop <= 0 ? { y: touch.clientY, at: e.timeStamp } : null;
    },
    onTouchMove: (e: TouchEvent<HTMLElement>) => start.current && moveTo(e.currentTarget, dragged(e), false),
    onTouchEnd: (e: TouchEvent<HTMLElement>) => {
      if (!start.current) return;
      const y = dragged(e);
      const speed = y / Math.max(1, e.timeStamp - start.current.at);
      start.current = null;
      if (y > CLOSE_PX || (y > 24 && speed > CLOSE_PX_PER_MS)) onClose();
      else moveTo(e.currentTarget, 0, true);
    },
    onTouchCancel: (e: TouchEvent<HTMLElement>) => {
      start.current = null;
      moveTo(e.currentTarget, 0, true);
    },
  };
}
