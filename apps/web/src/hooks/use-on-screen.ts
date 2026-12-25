import { useEffect, useState } from "react";

/** The nearest ancestor that scrolls its content: what clips the element before the window does. */
function scrollParent(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return null;
}

/**
 * Whether the element is on screen, or within a few rows of it in the list that scrolls it. For what a long list asks the server per
 * row: a basket holds up to 60 rows, and the server answers 120 placements a minute. True where the browser can't tell.
 */
export function useOnScreen(element: Element | null, rootMargin = "300px"): boolean {
  const [onScreen, setOnScreen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => setOnScreen(entries.at(-1)?.isIntersecting ?? false), { root: scrollParent(element), rootMargin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, rootMargin]);
  return onScreen;
}
