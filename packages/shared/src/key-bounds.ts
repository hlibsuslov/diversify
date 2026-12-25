import { z } from "zod";
import type { ApiKeyScope } from "./api.ts";

/**
 * Bounds of one API key (ADR 0020): what narrows it beside its scope. Each is optional and only takes away; the limits all keys share
 * (ADR 0009) stay the ceiling. A key without bounds is one with every field null.
 */

const DailyUsd = z.number().min(0).max(1_000_000);

export const KeyBounds = z.object({
  /** The only strategies it may change, fund or run; one it creates joins them. null: all. An empty list: only those it creates. */
  strategies: z.array(z.string()).nullable(),
  /** Its own part of the daily limit for buying, USD in any 24 hours; 0 stops its buys. */
  dailyBuyUsd: DailyUsd.nullable(),
  /** Its own part of the daily limit for sends, network fees included. */
  dailySendUsd: DailyUsd.nullable(),
  /** From then on it is refused like a revoked key. */
  expiresAt: z.string().nullable(),
});
export type KeyBounds = z.infer<typeof KeyBounds>;

export const NO_KEY_BOUNDS: KeyBounds = { strategies: null, dailyBuyUsd: null, dailySendUsd: null, expiresAt: null };

/** Bounds as they are given: what is left out is not bounded (a new key) or stays as it is (a change); null takes a bound off. */
export const KeyBoundsInput = z.strictObject({
  strategies: z.array(z.string().min(1).max(64)).max(500).nullable().optional(),
  dailyBuyUsd: DailyUsd.nullable().optional(),
  dailySendUsd: DailyUsd.nullable().optional(),
  expiresAt: z.iso.datetime({ offset: true }).nullable().optional(),
});
export type KeyBoundsInput = z.infer<typeof KeyBoundsInput>;

/** Changing the bounds of a key. Widening one takes what creating such a key takes: for a `full` key the master password too. */
export const ApiKeyBoundsChange = z.strictObject({ bounds: KeyBoundsInput, password: z.string().min(1).max(1024).optional() });
export type ApiKeyBoundsChange = z.infer<typeof ApiKeyBoundsChange>;

export const isBounded = (b: KeyBounds): boolean => b.strategies !== null || b.dailyBuyUsd !== null || b.dailySendUsd !== null || b.expiresAt !== null;

/** The bounds after a change, in the form they are stored: no id twice, the time in UTC. */
export function withBounds(before: KeyBounds, change: KeyBoundsInput): KeyBounds {
  const { strategies = before.strategies, dailyBuyUsd = before.dailyBuyUsd, dailySendUsd = before.dailySendUsd, expiresAt = before.expiresAt } = change;
  return {
    strategies: strategies && [...new Set(strategies)],
    dailyBuyUsd,
    dailySendUsd,
    expiresAt: expiresAt && new Date(expiresAt).toISOString(),
  };
}

/** Whether a key with the bounds `after` may do anything that one with `before` may not. */
export function widensBounds(before: KeyBounds, after: KeyBounds): boolean {
  const higher = (was: number | null, is: number | null) => was !== null && (is === null || is > was);
  const at = (time: string | null) => (time === null ? null : Date.parse(time));
  const { strategies } = before;
  return (
    (strategies !== null && (after.strategies === null || after.strategies.some((id) => !strategies.includes(id)))) ||
    higher(before.dailyBuyUsd, after.dailyBuyUsd) ||
    higher(before.dailySendUsd, after.dailySendUsd) ||
    higher(at(before.expiresAt), at(after.expiresAt))
  );
}

/** How long a key for the internet may last: its holder keeps it on machines the owner has no view of. */
export const REMOTE_MAX_DAYS = 90;
const DAY_MS = 86_400_000;

/** What a key for the internet lacks (ADR 0023): an end, and a daily limit of its own on whatever its scope can spend. */
export function remoteBoundsProblems(scope: ApiKeyScope, bounds: KeyBounds, now = Date.now()): ("end" | "buy" | "send")[] {
  // One more day: a last day is chosen as a date and ends with it, in the owner's time zone.
  const ends = bounds.expiresAt !== null && Date.parse(bounds.expiresAt) <= now + (REMOTE_MAX_DAYS + 1) * DAY_MS;
  const buys = scope === "admin" || scope === "full";
  return [
    ...(ends ? [] : ["end" as const]),
    ...(buys && bounds.dailyBuyUsd === null ? ["buy" as const] : []),
    ...(scope === "full" && bounds.dailySendUsd === null ? ["send" as const] : []),
  ];
}
