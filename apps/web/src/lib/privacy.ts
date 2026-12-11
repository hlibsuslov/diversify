import { useEffect, useSyncExternalStore } from "react";

/**
 * Privacy mode for screen sharing and presentations: blurs amounts, balances, addresses and QR codes across the
 * app. It is a class on <html> (set before first paint by index.html), so every screen follows it without changes:
 * numbers use `tabular-nums`, addresses `font-mono`, and anything else sensitive carries `data-private`.
 */
/** Read only by the inline script in index.html (before the first paint), which also moves a value saved as "accrue-privacy". */
const KEY = "diversify-privacy";
const listeners = new Set<() => void>();

function read(): boolean {
  return document.documentElement.classList.contains("privacy");
}

export function setPrivacy(on: boolean): void {
  document.documentElement.classList.toggle("privacy", on);
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* storage blocked: the class still applies for this tab */
  }
  for (const l of listeners) l();
}

export function usePrivacy(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => false,
  );
  return [on, setPrivacy];
}

/** Ctrl/Cmd + Shift + H toggles privacy anywhere in the app. */
export function usePrivacyShortcut(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        setPrivacy(!read());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
