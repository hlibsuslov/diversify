import { addDays, type ChainKey, cleanCloses, daysBetween, knownSharesPerToken, NATIVE, utcDayOf } from "@diversify/shared";
import type { TokenRef } from "../db/market-store.ts";
import { type BoughtToken, type DayPrice, PriceDaysStore } from "../db/price-days-store.ts";
import type { Store } from "../db/store.ts";
import { isStable, WRAPPED_NATIVE } from "../engine/prices.ts";
import { fetchLlamaCloses, LLAMA_BATCH, LLAMA_CHART_POINTS } from "../tokens/providers/defillama.ts";

/** With nothing missing it looks again this often. */
const IDLE_MS = 10 * 60_000;
/** How often the day's own price is noted. */
const NOTE_MS = 10 * 60_000;
/** A day is asked for once it is over by this much, so that a price from after midnight exists too. */
const SETTLE_MS = 3_600_000;
/** The last days are asked for again with each new one: a close that was late the first time comes then. */
const OVERLAP_DAYS = 2;
/** The history of a token bought longer ago than one request can cover starts here. */
const MAX_DAYS = LLAMA_CHART_POINTS;

/** The token whose price history stands for a bought one: a chain's coin has its wrapped token's. Null: it needs none, or has none. */
function historyRef(chain: ChainKey, address: string): TokenRef | null {
  if (isStable(chain, address)) return null;
  const token = address === NATIVE ? WRAPPED_NATIVE[chain] : address;
  return token ? { chain, address: token } : null;
}

/**
 * Closing prices by day for what was bought, from the day of its first buy. DefiLlama answers for days that are over; the market price
 * this server sees is noted for today, and stays for tokens DefiLlama has nothing on.
 */
export class PriceHistory {
  private readonly days: PriceDaysStore;
  private readonly store: Store;
  private restUntil = 0;
  private noteAt = 0;
  /** Requests that failed in a row: the next round starts after them, so that one that always fails can't hold back the rest. */
  private failed = 0;

  constructor(store: Store) {
    this.store = store;
    this.days = new PriceDaysStore(store);
  }

  /** At most `requests` requests. A failure is reported through `fail` and its days stay due. */
  async refresh(chains: readonly ChainKey[], requests: number, fail: (message: string) => void, stopped: () => boolean): Promise<void> {
    const now = Date.now();
    if (now < this.restUntil && now < this.noteAt) return;
    const tokens = this.tokens(chains);
    if (now >= this.noteAt) {
      this.noteToday(tokens);
      this.noteAt = now + NOTE_MS;
    }
    if (now < this.restUntil) return;
    const due = this.due(tokens);
    if (due.length === 0) {
      this.restUntil = now + IDLE_MS;
      return;
    }
    const first = this.failed % due.length;
    for (const { from, to, refs } of [...due.slice(first), ...due.slice(0, first)].slice(0, requests)) {
      const closes = await fetchLlamaCloses(refs, from, daysBetween(from, to) + 1, { onError: fail });
      if (stopped()) return;
      if (!closes) {
        this.failed++;
        return;
      }
      this.failed = 0;
      this.days.saveCloses(
        refs,
        from,
        to,
        refs.flatMap((ref) => this.clean(ref, closes)),
      );
    }
  }

  /** A token's closes in the unit it is held in. */
  private clean({ chain, address }: TokenRef, closes: readonly DayPrice[]): DayPrice[] {
    const token = this.store.getToken(chain, address);
    const mine = closes.filter((c) => c.chain === chain && c.address === address);
    return cleanCloses(mine, token ? knownSharesPerToken(token) : null, token?.market?.priceUsd ?? null);
  }

  private tokens(chains: readonly ChainKey[]): BoughtToken[] {
    const out = new Map<string, BoughtToken>();
    for (const t of this.days.bought()) {
      const ref = chains.includes(t.chain) ? historyRef(t.chain, t.address) : null;
      if (!ref) continue;
      const key = `${ref.chain}:${ref.address}`;
      const had = out.get(key);
      if (!had || t.since < had.since) out.set(key, { ...ref, since: t.since });
    }
    return [...out.values()];
  }

  /** Requests for the missing days: tokens that miss the same days share one. */
  private due(tokens: readonly BoughtToken[]): { from: string; to: string; refs: TokenRef[] }[] {
    const to = addDays(utcDayOf(Date.now() - SETTLE_MS), -1);
    const oldest = addDays(to, 1 - MAX_DAYS);
    const byStart = new Map<string, TokenRef[]>();
    for (const { since, ...ref } of tokens) {
      const first = since < oldest ? oldest : since;
      const asked = this.days.asked(ref);
      if (first > to || (asked && asked.from <= first && asked.to >= to)) continue;
      // One the provider had nothing on is asked for all of its days again, once a day: it may have been left out by accident.
      const again = asked && asked.from <= first && this.days.hasCloses(ref) ? addDays(asked.to, 1 - OVERLAP_DAYS) : first;
      const from = again < first ? first : again;
      byStart.set(from, [...(byStart.get(from) ?? []), ref]);
    }
    return [...byStart].flatMap(([from, refs]) => {
      const size = Math.min(LLAMA_BATCH, Math.floor(LLAMA_CHART_POINTS / (daysBetween(from, to) + 1)));
      return Array.from({ length: Math.ceil(refs.length / size) }, (_, i) => ({ from, to, refs: refs.slice(i * size, (i + 1) * size) }));
    });
  }

  private noteToday(tokens: readonly TokenRef[]): void {
    const day = utcDayOf(Date.now());
    this.days.saveOwn(
      tokens.flatMap(({ chain, address }) => {
        const market = this.store.getToken(chain, address)?.market;
        // A price of another day is no price of today.
        return market?.priceUsd && market.updatedAt.slice(0, 10) === day ? [{ chain, address, day, priceUsd: market.priceUsd }] : [];
      }),
    );
  }
}
