import { type KeyBounds, type KeyBoundsInput, NO_KEY_BOUNDS, type Settings } from "@diversify/shared";
import { normalizeDecimal } from "@/lib/format";
import type { ApiKeyScope } from "@/lib/types";

/** The form of a key's bounds (ADR 0020): texts as they are typed, empty for "no bound". */
export interface BoundsDraft {
  /** null: every strategy. */
  strategies: string[] | null;
  buy: string;
  send: string;
  /** The last day it works, as a date field has it. */
  lastDay: string;
}
export type BoundsErrors = Partial<Record<"buy" | "send" | "lastDay", "amount" | "past">>;

const MAX_USD = 1_000_000;
const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};
/** The end of that day where the owner is. */
const endOf = (day: string): Date => new Date(`${day}T23:59:59.999`);

export const draftOf = (b: KeyBounds): BoundsDraft => ({
  strategies: b.strategies,
  buy: b.dailyBuyUsd === null ? "" : String(b.dailyBuyUsd),
  send: b.dailySendUsd === null ? "" : String(b.dailySendUsd),
  lastDay: b.expiresAt ? dayOf(b.expiresAt) : "",
});
export const NO_BOUNDS_DRAFT = draftOf(NO_KEY_BOUNDS);

/** What to send: only what was changed, so that a time set to the minute elsewhere isn't rounded to the end of its day. */
export function changeOf(draft: BoundsDraft, before: KeyBounds = NO_KEY_BOUNDS, now = Date.now()): { change: KeyBoundsInput; errors: BoundsErrors } {
  const was = draftOf(before);
  const change: KeyBoundsInput = {};
  const errors: BoundsErrors = {};
  if (JSON.stringify(draft.strategies) !== JSON.stringify(was.strategies)) change.strategies = draft.strategies;
  for (const [field, bound] of [["buy", "dailyBuyUsd"] as const, ["send", "dailySendUsd"] as const]) {
    const text = draft[field].trim();
    if (text === was[field]) continue;
    const usd = text === "" ? null : Number(normalizeDecimal(text));
    if (usd !== null && !(usd >= 0 && usd <= MAX_USD)) errors[field] = "amount";
    else change[bound] = usd;
  }
  if (draft.lastDay !== was.lastDay) {
    const end = draft.lastDay ? endOf(draft.lastDay) : null;
    if (end && !(end.getTime() > now)) errors.lastDay = "past";
    else change.expiresAt = end && end.toISOString();
  }
  return { change, errors };
}

/** Which bounds mean something for a key of this scope: one that can't buy or send has no limit for it. */
export const boundsFor = (scope: ApiKeyScope) => ({ strategies: scope !== "read", buy: scope === "admin" || scope === "full", send: scope === "full" });

/** A key given by a code starts with limits of its own as high as the shared ones: each agent has its own count, and one number to lower. */
export const sharedAsOwn = (s: Pick<Settings, "keyBuys" | "keySends">): BoundsDraft => ({
  ...NO_BOUNDS_DRAFT,
  buy: String(s.keyBuys.dailyUsd),
  send: String(s.keySends.dailyUsd),
});

/** As `changeOf` for a new key, without the bounds that mean nothing for its scope. */
export function chosenBounds(draft: BoundsDraft, scope: ApiKeyScope): ReturnType<typeof changeOf> {
  const means = boundsFor(scope);
  return changeOf({ ...draft, ...(!means.strategies && { strategies: null }), ...(!means.buy && { buy: "" }), ...(!means.send && { send: "" }) });
}

export const isExpired = (b: KeyBounds, now = Date.now()): boolean => b.expiresAt !== null && !(Date.parse(b.expiresAt) > now);
