import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  COIN_PRICE,
  LANE_RUNNABLE,
  laneRoutes,
  minTransferUsd,
  movesWithin,
  planOwed,
  relayRouteParts,
  routeCostUsd,
  type ChainKey,
  type CoinPrice,
  type LaneAsset,
  type LaneGasNow,
  type LaneRouteParts,
  type StableCoin,
} from "@diversify/shared";

/** What a quote of this size is expected to cost on the route, the day's price between the coins counted as it is (gain or loss). */
function routePartsCostUsd(p: LaneRouteParts, usd: number): number {
  return p.flatUsd + p.originUsd + p.destinationUsd + (usd * (p.serviceBps + p.priceBps)) / 10_000;
}

const SHORT: Record<string, ChainKey> = { eth: "ethereum", bsc: "bsc", sol: "solana" };
interface Row {
  src: string;
  dst: string;
  usd: number;
  costUsd: number;
}
const rows = (day: string): Row[] =>
  readFileSync(join(import.meta.dirname, `../fixtures/relay-quotes-${day}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Row);
/** Null for a chain this installation has no lane on (Base, in the second fixture). */
const asset = (s: string): LaneAsset | null => {
  const [c, coin] = s.split(".") as [string, StableCoin];
  return SHORT[c] ? { chain: SHORT[c], coin } : null;
};

/**
 * The facts of each day the quotes were read. 2026-12-24 is the model's own day. For 2026-12-17 nobody read a gas price: the send on
 * Ethereum and on BNB Smart Chain is the one number per chain that the day's quotes imply (Ethereum's network fees were 2.75 times
 * those of 12-24), and the price between the coins is the one inside them.
 */
const DAYS: { day: string; quotes: number; priced: number; gas: LaneGasNow; coinPrice: CoinPrice }[] = [
  { day: "2026-12-24", quotes: 96, priced: 72, gas: {}, coinPrice: COIN_PRICE },
  {
    day: "2026-12-17",
    quotes: 60,
    priced: 60,
    gas: { ethereum: { sendUsd: 0.0191 }, bsc: { sendUsd: 0.0012 } },
    coinPrice: { asOf: "2026-12-17", usdtToUsdcBps: 9.3, usdcToUsdtBps: -7.1 },
  },
];

/** The stated error: between chains two cents and 0.2 bps of the amount; a swap on one chain (measured once) five cents and 1.5 bps. */
const tolerance = (from: LaneAsset, to: LaneAsset, usd: number) => (from.chain === to.chain ? 0.05 + usd * 0.00015 : 0.02 + usd * 0.00002);

describe("the route model against Relay's recorded quotes", () => {
  for (const d of DAYS)
    it(`${d.day}: every quote from 10 to 1,000 dollars is reproduced within the stated error`, () => {
      const all = rows(d.day);
      expect(all).toHaveLength(d.quotes);
      let priced = 0;
      for (const q of all) {
        const from = asset(q.src);
        const to = asset(q.dst);
        if (!from || !to) continue;
        const parts = relayRouteParts(from, to, d);
        expect(parts, `${q.src}>${q.dst}`).not.toBeNull();
        const off = routePartsCostUsd(parts!, q.usd) - q.costUsd;
        expect(Math.abs(off), `${q.src}>${q.dst} at ${q.usd}: off by ${off.toFixed(4)}`).toBeLessThanOrEqual(tolerance(from, to, q.usd));
        priced++;
      }
      expect(priced).toBe(d.priced);
    });

  it("a route never counts on a gain: it costs what the quotes did, or more where the coin was bought at a discount", () => {
    for (const d of DAYS) {
      const routes = laneRoutes(() => true, LANE_RUNNABLE, d);
      for (const q of rows(d.day)) {
        const from = asset(q.src);
        const to = asset(q.dst);
        if (!from || !to) continue;
        const r = routes.find(
          (x) => x.provider !== "cctp" && x.from.chain === from.chain && x.from.coin === from.coin && x.to.chain === to.chain && x.to.coin === to.coin,
        );
        expect(r, `${q.src}>${q.dst}`).toBeDefined();
        const parts = relayRouteParts(from, to, d)!;
        const gain = (q.usd * Math.max(0, -parts.priceBps)) / 10_000;
        expect(routeCostUsd(r!, q.usd)).toBeCloseTo(routePartsCostUsd(parts, q.usd) + gain, 3);
        expect(routeCostUsd(r!, q.usd)).toBeGreaterThanOrEqual(q.costUsd - tolerance(from, to, q.usd));
      }
    }
  });
});

describe("the route model follows the network fee", () => {
  const usdc = (chain: ChainKey): LaneAsset => ({ chain, coin: "USDC" });
  const route = (gas: LaneGasNow, from: ChainKey, to: ChainKey) =>
    laneRoutes(() => true, LANE_RUNNABLE, { gas }).find(
      (r) => r.provider === "relay" && r.from.chain === from && r.from.coin === "USDC" && r.to.chain === to && r.to.coin === "USDC",
    )!;

  it("only the network fees of the two chains move: Relay's flat fee and its share stay, and so does every other pair", () => {
    const dearEth: LaneGasNow = { ethereum: { sendUsd: 0.0695 } };
    const base = relayRouteParts(usdc("ethereum"), usdc("solana"))!;
    const dear = relayRouteParts(usdc("ethereum"), usdc("solana"), { gas: dearEth })!;
    expect(dear.originUsd).toBeCloseTo(base.originUsd * 10, 6);
    expect(dear).toMatchObject({ flatUsd: base.flatUsd, destinationUsd: base.destinationUsd, serviceBps: base.serviceBps, priceBps: base.priceBps });
    const toEth = relayRouteParts(usdc("solana"), usdc("ethereum"), { gas: dearEth })!;
    expect(toEth.destinationUsd).toBeCloseTo(relayRouteParts(usdc("solana"), usdc("ethereum"))!.destinationUsd * 10, 6);
    expect(route(dearEth, "solana", "bsc")).toEqual(route({}, "solana", "bsc"));
  });

  it("the research's case: at 8 gwei the smallest transfer to Ethereum is hundreds of dollars, at the measured day's fee under ten", () => {
    // 2026-12-04: 8 gwei, 117 times the 0.0685 gwei of the measured day (docs/research/2026-12-24-bridge-routes.md).
    const calm = minTransferUsd(route({}, "solana", "ethereum"), 0.5)!;
    const busy = minTransferUsd(route({ ethereum: { sendUsd: 0.00695 * 117 } }, "solana", "ethereum"), 0.5)!;
    expect(calm).toBeGreaterThan(6);
    expect(calm).toBeLessThan(8);
    expect(busy).toBeGreaterThan(300);
  });

  it("from Ethereum the smallest transfer leaves room for twice the engine's own network fee, as the funder does before it signs", () => {
    // The engine's own estimate: an approval and a deposit, 1.2 cents here; Relay's figure for the same day is 1.72 cents.
    const own = 0.012;
    const gas: LaneGasNow = { ethereum: { sendUsd: 0.00695, originUsd: own } };
    const r = route(gas, "ethereum", "bsc");
    const parts = relayRouteParts(usdc("ethereum"), usdc("bsc"), { gas })!;
    expect(parts.originUsd).toBeCloseTo(0.0172, 6); // the cost counts the larger figure
    expect(r.roomUsd).toBeCloseTo(2 * own - 0.0172, 4);
    const kept = parts.flatUsd + parts.destinationUsd; // what Relay keeps beside its share
    const min = minTransferUsd(r, 0.5)!;
    expect(min).toBeCloseTo((kept + 2 * own) / (0.005 - r.bps / 10_000), 2);
    // The funder's own rule (lane-funder.ts): the limit less what the provider keeps has room for twice the fee.
    const roomAt = (usd: number) => usd * 0.005 - (kept + (usd * r.bps) / 10_000);
    expect(roomAt(min + 0.01)).toBeGreaterThanOrEqual(2 * own);
    expect(roomAt(min - 0.01)).toBeLessThan(2 * own);
    expect(movesWithin(r, min + 0.01, 0.5)).toBe(true);
    expect(movesWithin(r, min - 0.01, 0.5)).toBe(false);
    // A sum whose cost alone is under the limit still waits, and says the figure that moves.
    const usd = Math.floor(min * 100 - 5) / 100;
    const plan = planOwed([{ from: usdc("ethereum"), toChain: "bsc", usd }], [r], 0.5, undefined, true);
    expect((100 * routeCostUsd(r, usd)) / usd).toBeLessThan(0.5);
    expect(plan.transfers).toEqual([]);
    expect(plan.waits[0]).toMatchObject({ minTransferUsd: Math.ceil(min * 100 - 1e-9) / 100, wait: { code: "size" } });
    expect(plan.waits[0]?.reason).toMatch(/too close to the 0\.5% bridge fee limit/);
  });

  it("no other chain asks for room: only Ethereum's fee floats under a signature", () => {
    const gas: LaneGasNow = { bsc: { sendUsd: 0.0015, originUsd: 0.004 }, solana: { sendUsd: 0.00035, originUsd: 0.00035 } };
    for (const r of laneRoutes(() => true, LANE_RUNNABLE, { gas }))
      if (r.from.chain !== "ethereum") expect(r.roomUsd, `${r.from.chain}>${r.to.chain}`).toBeUndefined();
  });
});
