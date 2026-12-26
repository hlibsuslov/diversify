import {
  CHAIN_STABLES,
  DEFAULT_BUY_USD,
  type AvailabilityCheck,
  type AvailabilityDepth,
  LIQUIDITY_LADDER_USD,
  liquidityStep,
  type MeasureWait,
  NO_FILL_STATUSES,
  type Token,
  type Tradability,
  tradabilitySummary,
} from "@diversify/shared";

/**
 * The checks a person starts (server: engine/availability-checks.ts), by the clock instead of a venue: a quick one answers in about a
 * second, a full one gives a size every 0.8 s. One check of a kind per token; an answer of the last five minutes is given again.
 */
type Size = Tradability["sizes"][number];
/** What stops the mock's checks (?mock=): the day's budget, a venue that doesn't answer, a buy that runs for the first seconds. */
export interface MockHold {
  budget: MeasureWait | null;
  noAnswer: boolean;
  buyMs: number;
}

const FRESH_MS = 5 * 60_000;
const QUICK_MS = 1_200;
const SIZE_MS = 800;
const WAY = { source: "mock", router: null, executable: true, amountOut: "1000000", priceImpactBps: 10, error: null };

/** What a venue would say of one size: as the last check found it, else by the pools' size, the same every time. */
function quoted(t: Token, usd: number, record: Tradability | null): Size {
  const known = record?.sizes.find((s) => s.usd >= usd);
  const pools = t.market?.liquidityUsd ?? 0;
  const status = t.stock?.halted ? "HALTED" : known ? known.status : pools >= usd * 200 ? "TRADABLE" : "NO_BUY_ROUTE";
  const works = status === "TRADABLE" || status === "TRADABLE_WITH_LIMITS";
  return {
    usd,
    amountIn: String(usd * 1_000_000),
    status,
    reason: null,
    buy: works ? WAY : null,
    sell: works ? WAY : null,
    alternatives: [],
    roundTripCostPct: works ? Math.round((0.2 + (usd / Math.max(pools, 1)) * 200) * 100) / 100 : null,
    referenceDeviationPct: null,
    checkedAt: new Date().toISOString(),
  };
}

export class MockChecks {
  private readonly started = new Map<string, number>();
  private readonly records: Record<string, Tradability>;
  private readonly hold: MockHold;
  constructor(records: Record<string, Tradability>, hold: MockHold) {
    this.records = records;
    this.hold = hold;
  }

  start(t: Token, depth: AvailabilityDepth): AvailabilityCheck {
    const now = this.view(t, depth);
    if (now.state === "waiting" || now.state === "running" || now.state === "done") return now;
    this.started.set(this.key(t, depth), Date.now());
    return this.view(t, depth);
  }

  view(t: Token, depth: AvailabilityDepth): AvailabilityCheck {
    const key = this.key(t, depth);
    const since = this.started.get(key);
    const answer = (state: AvailabilityCheck["state"], wait: MeasureWait | null = null, sizes: Size[] = []): AvailabilityCheck => ({
      chain: t.chain,
      address: t.address,
      depth,
      state,
      wait,
      steps: sizes.map(liquidityStep),
      availability: tradabilitySummary(this.record(t)),
    });
    if (since === undefined) return answer(this.fresh(t, depth) ? "done" : "idle");
    if (this.hold.budget) return answer("failed", this.hold.budget);
    const ran = Date.now() - since - this.hold.buyMs;
    if (ran < 0) return answer("waiting", { why: "buys", until: null });
    const sizes = depth === "quick" ? [quoted(t, DEFAULT_BUY_USD, this.record(t))] : this.ladder(t);
    const ready = depth === "quick" ? Number(ran >= QUICK_MS) : Math.floor(ran / SIZE_MS);
    if (ready < sizes.length) return answer("running", null, depth === "full" && !this.hold.noAnswer ? sizes.slice(0, ready) : []);
    if (this.hold.noAnswer) return answer("failed");
    this.started.delete(key);
    this.store(t, depth, sizes);
    return answer("done");
  }

  private key = (t: Token, depth: AvailabilityDepth) => `${depth}:${t.chain}:${t.address}`;
  private record = (t: Token): Tradability | null => this.records[`${t.chain}:${t.address}`] ?? null;

  private ladder(t: Token): Size[] {
    const all = LIQUIDITY_LADDER_USD.map((usd) => quoted(t, usd, this.record(t)));
    const stop = all.findIndex((s) => NO_FILL_STATUSES.has(s.status));
    return stop === -1 ? all : all.slice(0, stop + 1);
  }

  private fresh(t: Token, depth: AvailabilityDepth): boolean {
    const record = this.record(t);
    const young = (s: Size | undefined) => s?.checkedAt !== undefined && Date.now() - Date.parse(s.checkedAt) < FRESH_MS;
    return depth === "quick" ? young(record?.quick) : young(record?.sizes[0]);
  }

  private store(t: Token, depth: AvailabilityDepth, sizes: Size[]): void {
    const last = this.record(t);
    const of = { chain: t.chain, token: t.address, symbol: t.symbol, quoteAsset: CHAIN_STABLES[t.chain][0]?.address ?? "" };
    const none = { checkedAt: new Date().toISOString(), sizes: [], maxTradableUsd: null, status: "UNKNOWN" as const };
    const [first] = sizes;
    if (!first) return;
    if (depth === "quick") this.records[`${t.chain}:${t.address}`] = { ...(last ?? { ...of, ...none }), quick: first };
    else {
      const working = sizes.filter((s) => s.buy !== null).map((s) => s.usd);
      const measured = { ...of, ...none, sizes, maxTradableUsd: working.length ? Math.max(...working) : null, status: first.status };
      this.records[`${t.chain}:${t.address}`] = last?.quick ? { ...measured, quick: last.quick } : measured;
    }
  }
}
