import { randomUUID } from "node:crypto";
import { type ChainKey, isPriceOnly, type TradabilityStatus } from "@diversify/shared";
import type { ChainRegistry } from "../chains/registry.ts";
import type { Store } from "../db/store.ts";
import { withRpcPriority } from "../lib/rpc-priority.ts";
import type { TokenCatalog } from "../tokens/catalog.ts";
import { assessTradability } from "./tradability.ts";

/**
 * A reproducible measure of what the catalog really offers on a chain: the whole catalog counted per issuer (tokens, with a
 * price, with market data, with an icon), then a seeded random sample quoted both ways at each size through the executable route
 * (and the read-only venues alongside), as tradability does. Nothing is traded. The sample is seeded, so a run can be repeated
 * on the same tokens to compare before and after a change; each report is kept (benchmark:<chain>:<id>, the last 20).
 *
 * Quotes share the venue's rate limit with real buys: the run is a background operation that yields to due buys (tradability.ts)
 * and runs at the lowest RPC priority. A sample of 100 tokens at 3 sizes is about 900 quotes.
 */

export interface BenchmarkOptions {
  chain: ChainKey;
  /** Tokenized stocks only (default), or the whole catalog of the chain. */
  assetClass: "stock" | "any";
  sample: number;
  seed: number;
  sizesUsd: number[];
}

export interface BenchmarkReport {
  id: string;
  chain: ChainKey;
  startedAt: string;
  finishedAt: string;
  options: BenchmarkOptions;
  catalog: { provider: string; tokens: number; withPrice: number; withLiquidityData: number; withIcon: number }[];
  sampled: number;
  bySize: { usd: number; counts: Partial<Record<TradabilityStatus, number>>; usable: number; medianRoundTripPct: number | null }[];
  /** Sampled tokens a read-only venue quoted for more than the executable route (or where it had none) at the middle size. */
  betterElsewhere: number;
  usable: { token: string; symbol: string | null; maxTradableUsd: number | null }[];
  /** Assessments that failed outright (not a status: the assessment itself could not run). */
  errors: number;
}

/** A small, seeded PRNG (mulberry32): the same seed picks the same tokens. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function catalogCounts(store: Store, chain: ChainKey, assetClass: BenchmarkOptions["assetClass"]): BenchmarkReport["catalog"] {
  const where = assetClass === "stock" ? "AND asset_class = 'stock'" : "";
  const rows = store.db
    .prepare(
      `SELECT COALESCE(json_extract(stock, '$.provider'), 'crypto') provider, COUNT(*) n,
         SUM(CASE WHEN json_extract(market, '$.priceUsd') IS NOT NULL THEN 1 ELSE 0 END) priced,
         SUM(CASE WHEN liquidity_usd IS NOT NULL THEN 1 ELSE 0 END) liq,
         SUM(CASE WHEN logo_url IS NOT NULL AND logo_url != '' THEN 1 ELSE 0 END) icon
       FROM tokens WHERE chain = ? ${where} GROUP BY provider ORDER BY n DESC`,
    )
    .all(chain) as { provider: string; n: number; priced: number; liq: number; icon: number }[];
  return rows.map((r) => ({
    provider: r.provider,
    tokens: Number(r.n),
    withPrice: Number(r.priced),
    withLiquidityData: Number(r.liq),
    withIcon: Number(r.icon),
  }));
}

export async function runBenchmark(
  deps: { store: Store; chains: ChainRegistry; catalog: TokenCatalog },
  opts: BenchmarkOptions,
  step: (done: number) => void,
): Promise<BenchmarkReport> {
  const startedAt = new Date().toISOString();
  const where = opts.assetClass === "stock" ? "AND asset_class = 'stock'" : "";
  // The whole catalog of the chain, read in pages (never only the first N an API returns), then sampled with the seed.
  const all: string[] = [];
  for (let offset = 0; ; offset += 1_000) {
    const page = deps.store.db.prepare(`SELECT address FROM tokens WHERE chain = ? ${where} ORDER BY address LIMIT 1000 OFFSET ?`).all(opts.chain, offset) as {
      address: string;
    }[];
    all.push(...page.map((r) => r.address));
    if (page.length < 1_000) break;
  }
  const random = seeded(opts.seed);
  for (let i = all.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [all[i], all[j]] = [all[j]!, all[i]!];
  }
  const sample = all.slice(0, opts.sample);
  const middle = opts.sizesUsd[Math.floor(opts.sizesUsd.length / 2)]!;

  const bySize = new Map(opts.sizesUsd.map((usd) => [usd, { counts: {} as Partial<Record<TradabilityStatus, number>>, roundTrips: [] as number[] }]));
  const usable: BenchmarkReport["usable"] = [];
  let betterElsewhere = 0;
  let errors = 0;
  for (const [i, token] of sample.entries()) {
    try {
      const t = await withRpcPriority(3, () => assessTradability(deps, { chain: opts.chain, token, sizesUsd: opts.sizesUsd }));
      for (const s of t.sizes) {
        const b = bySize.get(s.usd);
        if (!b) continue;
        b.counts[s.status] = (b.counts[s.status] ?? 0) + 1;
        if (s.roundTripCostPct !== null) b.roundTrips.push(s.roundTripCostPct);
      }
      const mid = t.sizes.find((s) => s.usd === middle);
      const executableOut = mid?.buy?.amountOut ? BigInt(mid.buy.amountOut) : 0n;
      if (mid?.alternatives.some((a) => !isPriceOnly(a.source) && a.amountOut !== null && BigInt(a.amountOut) * 100n > executableOut * 105n)) betterElsewhere++;
      if (t.maxTradableUsd !== null) usable.push({ token, symbol: t.symbol, maxTradableUsd: t.maxTradableUsd });
    } catch {
      errors++;
    }
    step(i + 1);
  }

  const median = (v: number[]) => {
    if (!v.length) return null;
    const s = [...v].sort((a, b) => a - b);
    return Math.round(s[Math.floor(s.length / 2)]! * 100) / 100;
  };
  const report: BenchmarkReport = {
    id: randomUUID(),
    chain: opts.chain,
    startedAt,
    finishedAt: new Date().toISOString(),
    options: opts,
    catalog: catalogCounts(deps.store, opts.chain, opts.assetClass),
    sampled: sample.length,
    bySize: opts.sizesUsd.map((usd) => {
      const b = bySize.get(usd)!;
      return {
        usd,
        counts: b.counts,
        usable: (b.counts.TRADABLE ?? 0) + (b.counts.TRADABLE_WITH_LIMITS ?? 0),
        medianRoundTripPct: median(b.roundTrips),
      };
    }),
    betterElsewhere,
    usable,
    errors,
  };
  deps.store.setKv(`benchmark:${opts.chain}:${report.id}`, report);
  // Keep the last 20 reports of a chain: older ones go.
  const keys = deps.store.db
    .prepare("SELECT key FROM settings WHERE key LIKE ? ORDER BY json_extract(value, '$.finishedAt') DESC")
    .all(`benchmark:${opts.chain}:%`) as {
    key: string;
  }[];
  for (const k of keys.slice(20)) deps.store.db.prepare("DELETE FROM settings WHERE key = ?").run(k.key);
  return report;
}

export function benchmarkReports(store: Store, chain: ChainKey): BenchmarkReport[] {
  return (
    store.db.prepare("SELECT value FROM settings WHERE key LIKE ? ORDER BY json_extract(value, '$.finishedAt') DESC").all(`benchmark:${chain}:%`) as {
      value: string;
    }[]
  ).map((r) => JSON.parse(r.value) as BenchmarkReport);
}
