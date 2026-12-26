import { LIQUIDITY_CAP_MAX_AGE_MS, NO_FILL_STATUSES, quotedBothWays, type ChainKey, type Tradability } from "@diversify/shared";
import type { Store } from "../db/store.ts";

/**
 * How a token's quotes are kept: one record per token (`tradability:<chain>:<address>`). `sizes` is the measurement placement, the slice
 * cap (ADR 0004) and the liquidity profile read; `quick` is the last quick check, which none of them reads. A new answer is merged with
 * what is stored, each size keeping its own time, and a venue that didn't answer erases nothing.
 */

type Size = Tradability["sizes"][number];

const keyOf = (chain: ChainKey, token: string) => `tradability:${chain}:${token}`;
const timeOf = (s: Size, t: Tradability) => s.checkedAt ?? t.checkedAt;

export const unanswered = (s: Size): boolean => s.status === "PROVIDER_UNAVAILABLE";
/** The venue is shut: it said nothing about the token. */
const shut = (s: Size) => s.status === "MARKET_CLOSED" && !quotedBothWays(s);

/** The token's record as stored, a quick check without a measurement included. `token` as the catalog spells it. */
export function storedRecord(store: Store, chain: ChainKey, token: string): Tradability | null {
  return store.getKv<Tradability>(keyOf(chain, token));
}

/** Stores a measurement (null: there is none) and keeps the token's quick check. */
export function saveMeasurement(store: Store, chain: ChainKey, token: string, measured: Tradability | null): void {
  const last = storedRecord(store, chain, token);
  const quick = last?.quick;
  if (measured) {
    const { quick: _read, ...rest } = measured;
    store.setKv(keyOf(chain, token), quick ? { ...rest, quick } : rest);
  } else if (quick) store.setKv(keyOf(chain, token), { ...last, sizes: [], maxTradableUsd: null, status: "UNKNOWN" });
  else store.db.prepare("DELETE FROM settings WHERE key = ?").run(keyOf(chain, token));
}

/** Stores a quick check beside the token's measurement, which stays as it is; a token without one has no sizes. */
export function saveQuick(store: Store, of: Pick<Tradability, "chain" | "token" | "symbol" | "quoteAsset">, quick: Size & { checkedAt: string }): void {
  const none = { checkedAt: quick.checkedAt, sizes: [], maxTradableUsd: null, status: "UNKNOWN" as const };
  store.setKv(keyOf(of.chain, of.token), { ...(storedRecord(store, of.chain, of.token) ?? { ...of, ...none }), quick });
}

/**
 * Stores an assessment somebody asked for (get_tradability, a full check, the benchmark) without losing what it didn't ask about: the
 * measured sizes less than a day old stay beside its own. `ladder`: it stopped at the first size that doesn't fill, so larger ones go.
 * When the venue answered none of its sizes, the last measurement stands.
 */
export function keepAssessment(store: Store, next: Tradability, ladder: boolean, now = Date.now()): void {
  const last = storedRecord(store, next.chain, next.token);
  if (last && last.sizes.length > 0 && next.sizes.every(unanswered)) return;
  const young = last?.sizes.filter((s) => now - Date.parse(timeOf(s, last)) < LIQUIDITY_CAP_MAX_AGE_MS) ?? [];
  const merged = mergeMeasurement(last && young.length > 0 ? { ...last, sizes: young } : null, next, true, now, ladder);
  saveMeasurement(store, next.chain, next.token, merged ?? next);
}

/**
 * One measurement out of the last one and a new one (ADR 0007, partial profiles). A full measurement keeps from the last one only
 * the sizes it asked about and the venue didn't answer or was shut for, and only when they are less than a day old; a retry of missing sizes keeps
 * everything else of the last one. Of one size the later answer stands: another check may have ended while this one was quoting. Sizes past one
 * that doesn't fill are dropped (the ladder stops there), unless they were quoted after it or `stops` is false: sizes somebody named, each its
 * own answer. An older failure below a size that fills now is dropped too. Each size keeps when it was quoted; the measurement's own time is
 * the oldest of them. Null when no size is answered at all.
 */
export function mergeMeasurement(prev: Tradability | null, next: Tradability, retry: boolean, now: number, stops = true): Tradability | null {
  type Timed = Size & { checkedAt: string };
  const bySize = new Map<number, Timed>();
  const asked = new Set<number>();
  const at = (s: Timed) => Date.parse(s.checkedAt);
  const since = Date.parse(next.checkedAt);
  if (prev)
    for (const s of prev.sizes) {
      const old = { ...s, checkedAt: timeOf(s, prev) };
      if (retry || at(old) > since) bySize.set(s.usd, old);
    }
  for (const s of next.sizes) {
    const old = prev?.sizes.find((p) => p.usd === s.usd);
    const young = old !== undefined && prev !== null && !unanswered(old) && !shut(old) && now - Date.parse(timeOf(old, prev)) < LIQUIDITY_CAP_MAX_AGE_MS;
    const later = old !== undefined && prev !== null && !unanswered(old) && Date.parse(timeOf(old, prev)) > Date.parse(timeOf(s, next));
    if (later) bySize.set(s.usd, { ...old, checkedAt: timeOf(old, prev) });
    else if (!unanswered(s) && !(shut(s) && young)) {
      bySize.set(s.usd, { ...s, checkedAt: timeOf(s, next) });
      asked.add(s.usd);
    } else if (young && prev) bySize.set(s.usd, { ...old, checkedAt: timeOf(old, prev) });
    else if (!bySize.has(s.usd)) bySize.set(s.usd, { ...s, checkedAt: timeOf(s, next) });
  }
  const fills = (s: Timed) => s.status === "TRADABLE" || s.status === "TRADABLE_WITH_LIMITS";
  const all = [...bySize.values()].sort((a, b) => a.usd - b.usd);
  const current = all.filter((s) => asked.has(s.usd) || !NO_FILL_STATUSES.has(s.status) || !all.some((x) => x.usd > s.usd && asked.has(x.usd) && fills(x)));
  const failed = stops ? current.filter((s) => NO_FILL_STATUSES.has(s.status)) : [];
  const sizes = current.filter((s) => !failed.some((f) => f.usd < s.usd && (unanswered(s) || at(s) <= at(f))));
  if (!sizes.some((s) => !unanswered(s))) return null;
  const ok = sizes.filter(fills);
  const oldest = Math.min(...sizes.map(at));
  return {
    ...next,
    checkedAt: new Date(oldest).toISOString(),
    sizes,
    maxTradableUsd: ok.length ? Math.max(...ok.map((s) => s.usd)) : null,
    status: sizes[0]?.status ?? "UNKNOWN",
  };
}
