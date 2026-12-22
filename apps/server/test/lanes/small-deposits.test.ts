import { laneCoinAddress, laneRoutes, LANE_RUNNABLE, planOwed, type ChainKey } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { booksOf, creditTotals, directWorld, reservedElsewhere, units, type DirectWorld } from "./direct-rig.ts";

// A month of the owner's deposits: $5 a day on Solana and BNB Smart Chain, a basket of 8 and 3 tokens. Nothing moves that needn't.

let w: DirectWorld;
afterEach(() => w.rig.close());

const DAYS = 30;
const DAY = 86_400_000;

/** Runs the month and returns every quote that was asked for. The provider quotes nobody: what matters is what is asked. */
async function month(deposits: (day: number) => [on: "sol" | "bnb", usd: number][]) {
  const store = w.rig.app.store;
  const asked: { from: ChainKey; to: ChainKey; usd: number }[] = [];
  let clock = Date.now();
  const funder = new LaneFunder({
    store,
    prices: w.rig.app.prices,
    chains: w.rig.app.chains,
    scheduler: w.rig.app.scheduler,
    vault: { unlocked: true },
    bus: w.rig.app.bus,
    config: { allowLive: true },
    relay: {
      quote: async (m) => {
        asked.push({ from: m.originChain, to: m.destChain, usd: Number(m.amount) / (m.originChain === "bsc" ? 1e18 : 1e6) });
        throw new Error("no quote today");
      },
    },
    now: () => clock,
  });
  const put = { sol: 0, bnb: 0 };
  for (let day = 0; day < DAYS; day++) {
    for (const [on, usd] of deposits(day)) {
      w.deposit(on, usd);
      put[on] += usd;
      await funder.tick();
      if (!store.getStrategy(w.strategy.id)!.laneTransfers) expect(reservedElsewhere(w)).toEqual([]);
    }
    // Every unit deposited is on the wallet it landed on, and nowhere else.
    const totals = creditTotals(w);
    expect(totals[`${w.sol.id}:${laneCoinAddress("solana", "USDT")}`] ?? 0n).toBe(units("solana", put.sol));
    expect(totals[`${w.bnb.id}:${laneCoinAddress("bsc", "USDT")}`] ?? 0n).toBe(units("bsc", put.bnb));
    clock += DAY;
  }
  expect(await booksOf(w)).toEqual({ balanced: true, unexplained: [] });
  return asked;
}
const spendable = (on: "sol" | "bnb") => w.rig.app.store.spendableCredits(w.strategy.id, w[on].id).reduce((n, c) => n + BigInt(c.amount), 0n);

describe("a month of $5 deposits on two chains", () => {
  it("with moves off: every deposit is spendable where it landed, and nobody is asked for a quote", async () => {
    w = await directWorld({ on: false });
    const asked = await month((day) => [[day % 2 ? "bnb" : "sol", 5]]);
    expect(asked).toEqual([]);
    expect(spendable("sol")).toBe(units("solana", 75));
    expect(spendable("bnb")).toBe(units("bsc", 75));
  }, 60_000);

  it("with moves on and deposits in the basket's own proportion: the debts cancel out and nobody is asked for a quote", async () => {
    w = await directWorld(); // 70 / 30
    const asked = await month(() => [
      ["sol", 3.5],
      ["bnb", 1.5],
    ]);
    expect(asked).toEqual([]);
    expect(reservedElsewhere(w)).toEqual([]);
  }, 60_000);

  it("with moves on and the same sum on both: only the net debt is ever asked about, one way, and never below what the limit allows", async () => {
    w = await directWorld();
    const asked = await month(() => [
      ["sol", 5],
      ["bnb", 5],
    ]);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked.map((a) => `${a.from}>${a.to}`))).toEqual(new Set(["bsc>solana"]));
    const routes = laneRoutes(() => true, LANE_RUNNABLE);
    for (const a of asked)
      expect(planOwed([{ from: { chain: "bsc", coin: "USDT" }, toChain: "solana", usd: a.usd }], routes, 0.5, undefined, true).transfers).toHaveLength(1);
    // BNB Smart Chain's deposits owe Solana 3.5 a day, Solana's owe 1.5: 2 a day is left.
    expect(reservedElsewhere(w).reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(units("bsc", 60));
  }, 60_000);
});
