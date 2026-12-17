import { normalizeDecimal } from "@/lib/format";

/**
 * What a global USD limit field means as typed. The server reads null as "no limit"; 0 is a real limit that leaves nothing
 * to trade, so every buy stops (engine/limits.ts). The panel says which one the owner is about to save.
 */
export type UsdLimitState = { kind: "none" } | { kind: "zero" } | { kind: "amount"; value: number } | { kind: "invalid" };

export function usdLimitState(input: string): UsdLimitState {
  if (input.trim() === "") return { kind: "none" };
  const n = Number(normalizeDecimal(input));
  if (!Number.isFinite(n) || n < 0) return { kind: "invalid" };
  return n === 0 ? { kind: "zero" } : { kind: "amount", value: n };
}

/** The value a limit field sends: null for none, a number, or "invalid" when it can't be saved. */
export function usdLimitValue(input: string): number | null | "invalid" {
  const s = usdLimitState(input);
  return s.kind === "none" ? null : s.kind === "zero" ? 0 : s.kind === "amount" ? s.value : "invalid";
}

/**
 * Where a venue stands, kept apart: the owner's permission (enabled), and whether the key it needs is there.
 * `unknown` when the key's state could not be read; the panel then says nothing about it instead of guessing.
 */
export type VenueState = "off" | "on" | "onWaitingForKey";
export type KeyState = "notNeeded" | "set" | "missing" | "unknown";

export function venueState(enabled: boolean, key: KeyState): VenueState {
  if (!enabled) return "off";
  return key === "missing" ? "onWaitingForKey" : "on";
}

/**
 * The in-app path a click on a link would open, or null when the click should not be held back by the unsaved-changes
 * guard: another origin, a new tab, a download, or the same page (only the hash differs).
 */
export function leaveTarget(link: { href: string; target?: string; download?: boolean }, current: string): string | null {
  if (link.download || (link.target && link.target !== "_self")) return null;
  let to: URL;
  let from: URL;
  try {
    from = new URL(current);
    to = new URL(link.href, from);
  } catch {
    return null;
  }
  if (to.origin !== from.origin) return null;
  if (to.pathname === from.pathname && to.search === from.search) return null;
  return `${to.pathname}${to.search}${to.hash}`;
}
