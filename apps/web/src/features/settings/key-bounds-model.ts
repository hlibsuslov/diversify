import { type KeyBounds, type KeyBoundsInput, NO_KEY_BOUNDS, REMOTE_MAX_DAYS, remoteBoundsProblems, type Settings, withBounds } from "@diversify/shared";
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
export type BoundsErrors = Partial<Record<"buy" | "send" | "lastDay", "amount" | "past" | "missing">>;

const MAX_USD = 1_000_000;
const two = (n: number) => String(n).padStart(2, "0");
const dayOf = (iso: string | number): string => {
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

/** What a key for the internet starts with (ADR 0023): only strategies of its own, a small amount a day, and the longest end there is. */
const REMOTE_DAILY_USD = 100;
export const remoteDraft = (s: Pick<Settings, "keyBuys" | "keySends">, now = Date.now()): BoundsDraft => ({
  strategies: [],
  buy: String(Math.min(REMOTE_DAILY_USD, s.keyBuys.dailyUsd)),
  send: String(Math.min(REMOTE_DAILY_USD, s.keySends.dailyUsd)),
  lastDay: dayOf(now + REMOTE_MAX_DAYS * 86_400_000),
});

/** The fields a key for the internet still lacks, by the server's own rule. */
export function missingFor(scope: ApiKeyScope, change: KeyBoundsInput, before: KeyBounds = NO_KEY_BOUNDS): BoundsErrors {
  const lacks = remoteBoundsProblems(scope, withBounds(before, change));
  return Object.fromEntries(lacks.map((what) => [what === "end" ? "lastDay" : what, "missing"]));
}

/** As `changeOf` for a new key, without the bounds that mean nothing for its scope. */
export function chosenBounds(draft: BoundsDraft, scope: ApiKeyScope): ReturnType<typeof changeOf> {
  const means = boundsFor(scope);
  return changeOf({ ...draft, ...(!means.strategies && { strategies: null }), ...(!means.buy && { buy: "" }), ...(!means.send && { send: "" }) });
}

export const isExpired = (b: KeyBounds, now = Date.now()): boolean => b.expiresAt !== null && !(Date.parse(b.expiresAt) > now);

/** What one row of the closed limits block says. */
export type SummaryValue =
  | { kind: "usd"; usd: number }
  | { kind: "day"; iso: string }
  | { kind: "chosen"; count: number }
  | { kind: "all" | "own" | "view" | "shared" | "never" | "noEnd" | "unset" | "check" };

/** What applies to a key of this scope as the form stands. `remote`: a key for the internet, where empty is missing. */
export function summaryOf(draft: BoundsDraft, scope: ApiKeyScope, remote: boolean): Record<"strategies" | "buy" | "send" | "until", SummaryValue> {
  const means = boundsFor(scope);
  const { change, errors } = chosenBounds(draft, scope);
  const usd = (field: "buy" | "send", value: number | null | undefined): SummaryValue => {
    if (!means[field]) return { kind: "never" };
    if (errors[field]) return { kind: "check" };
    return value === null || value === undefined ? { kind: remote ? "unset" : "shared" } : { kind: "usd", usd: value };
  };
  const chosen = (list: string[] | null): SummaryValue => {
    if (!means.strategies) return { kind: "view" };
    if (list === null) return { kind: "all" };
    return list.length === 0 ? { kind: "own" } : { kind: "chosen", count: list.length };
  };
  const until = (): SummaryValue => {
    if (errors.lastDay) return { kind: "check" };
    return change.expiresAt ? { kind: "day", iso: change.expiresAt } : { kind: remote ? "unset" : "noEnd" };
  };
  return { strategies: chosen(draft.strategies), buy: usd("buy", change.dailyBuyUsd), send: usd("send", change.dailySendUsd), until: until() };
}
