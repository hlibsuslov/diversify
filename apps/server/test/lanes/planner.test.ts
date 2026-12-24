import {
  BasketInput,
  basketChains,
  cashBps,
  isMultiChain,
  itemChain,
  laneShares,
  minTransferUsd,
  movableOwed,
  planLanes,
  planOwed,
  previewLanes,
  routeCostUsd,
  smallestTransferUsd,
  splitDeposit,
  subBasket,
  type ChainKey,
  type LaneAsset,
  type LanePlanInput,
  type LaneRoute,
} from "@diversify/shared";
import { describe, expect, it } from "vitest";

const A = (chain: LaneAsset["chain"], coin: LaneAsset["coin"]): LaneAsset => ({ chain, coin });
const route = (from: LaneAsset, to: LaneAsset, over: Partial<LaneRoute> = {}): LaneRoute => ({
  from,
  to,
  provider: from.chain === to.chain ? "local_swap" : "relay",
  fixedUsd: 0.05,
  bps: 0,
  timeSec: 5,
  executable: true,
  reason: null,
  basis: "measured",
  asOf: "2026-12-17",
  ...over,
});

function input(over: Partial<LanePlanInput> = {}): LanePlanInput {
  return {
    shares: [
      { chain: "solana", bps: 5_000 },
      { chain: "ethereum", bps: 5_000 },
    ],
    deposit: { chain: "solana", coin: "USDT", usd: 100 },
    routes: [route(A("solana", "USDT"), A("ethereum", "USDT")), route(A("solana", "USDT"), A("ethereum", "USDC"), { bps: 1 })],
    maxFeePct: 0.5,
    executableOnly: true,
    ...over,
  };
}

describe("lane cost model", () => {
  it("prices a fixed part and a share, and finds the smallest amount within a limit", () => {
    expect(routeCostUsd({ fixedUsd: 0.05, bps: 10 }, 100)).toBeCloseTo(0.15);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 0 }, 0.5)).toBeCloseTo(10);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 25 }, 0.5)).toBeCloseTo(20);
    expect(minTransferUsd({ fixedUsd: 0.05, bps: 50 }, 0.5)).toBeNull();
  });

  it("takes the smallest minimum of the routes, up to the next cent, and none when every route is over the limit", () => {
    const routes = [
      { fixedUsd: 0.05, bps: 25 },
      { fixedUsd: 0.06, bps: 0 },
      { fixedUsd: 0.01, bps: 60 },
    ];
    expect(smallestTransferUsd(routes, 0.5)).toBe(12);
    expect(smallestTransferUsd([{ fixedUsd: 0.07, bps: 0 }], 0.5)).toBe(14);
    expect(
      smallestTransferUsd(
        [
          { fixedUsd: 0.05, bps: 50 },
          { fixedUsd: 0.01, bps: 60 },
        ],
        0.5,
      ),
    ).toBeNull();
    expect(smallestTransferUsd([], 0.5)).toBeNull();
  });
});

describe("planLanes", () => {
  it("moves nothing when every lane is on the chain the money landed on", () => {
    const p = planLanes(input({ shares: [{ chain: "solana", bps: 10_000 }] }));
    expect(p.transfers).toEqual([]);
    expect(p.waits).toEqual([]);
    expect(p.lanes).toEqual([{ chain: "solana", bps: 10_000, usd: 100, local: true }]);
  });

  it("moves another lane's share on the cheapest route within the limit", () => {
    const p = planLanes(input());
    expect(p.transfers).toHaveLength(1);
    expect(p.transfers[0]).toMatchObject({ from: A("solana", "USDT"), to: A("ethereum", "USDT"), usd: 50, costUsd: 0.05, providers: ["relay"] });
    expect(p.costPct).toBeCloseTo(0.05);
  });

  it("lets a small share wait and says the amount it waits for", () => {
    const p = planLanes(input({ deposit: { chain: "solana", coin: "USDT", usd: 2 } }));
    expect(p.transfers).toEqual([]);
    expect(p.waits).toEqual([
      expect.objectContaining({ toChain: "ethereum", usd: 1, minTransferUsd: 10, reason: expect.stringContaining("Waits until $10.00") }),
    ]);
    expect(p.costUsd).toBe(0);
  });

  it("moves what waited together with the new share: one fixed fee", () => {
    const p = planLanes(input({ deposit: { chain: "solana", coin: "USDT", usd: 2 }, owed: [{ from: A("solana", "USDT"), toChain: "ethereum", usd: 9 }] }));
    expect(p.waits).toEqual([]);
    expect(p.transfers).toEqual([expect.objectContaining({ usd: 10, costUsd: 0.05 })]);
  });

  it("keeps owed money from another chain apart from this deposit", () => {
    const routes = [...input().routes, route(A("bsc", "USDT"), A("ethereum", "USDT"))];
    const p = planLanes(input({ routes, owed: [{ from: A("bsc", "USDT"), toChain: "ethereum", usd: 30 }] }));
    expect(p.transfers.map((t) => [t.from.chain, t.usd])).toEqual([
      ["bsc", 30],
      ["solana", 50],
    ]);
  });

  it("adds the swap on arrival when a route delivers a coin the lane doesn't buy with", () => {
    const routes = [
      route(A("solana", "USDT"), A("ethereum", "USDT"), { fixedUsd: 0.02 }),
      route(A("ethereum", "USDT"), A("ethereum", "USDC"), { fixedUsd: 0.3, bps: 1 }),
      route(A("solana", "USDT"), A("ethereum", "USDC"), { fixedUsd: 0.03, bps: 1 }),
    ];
    const p = planLanes(input({ routes, preferredCoin: { ethereum: "USDC" } }));
    // Straight to USDC ($0.035) beats USDT then a swap on Ethereum ($0.325).
    expect(p.transfers[0]).toMatchObject({ to: A("ethereum", "USDC"), providers: ["relay"], costUsd: 0.035 });

    const onlyVia = planLanes(input({ routes: routes.slice(0, 2), preferredCoin: { ethereum: "USDC" }, maxFeePct: 1 }));
    expect(onlyVia.transfers[0]).toMatchObject({ to: A("ethereum", "USDC"), providers: ["relay", "local_swap"], costUsd: 0.325 });
  });

  it("plans only routes the engine can run, and prices the others in a preview", () => {
    const routes = [route(A("solana", "USDT"), A("ethereum", "USDT"), { executable: false, reason: "plan-only" })];
    const run = planLanes(input({ routes }));
    expect(run.transfers).toEqual([]);
    expect(run.waits[0]?.reason).toBe("No route this engine can run yet");

    const preview = planLanes(input({ routes, executableOnly: false }));
    expect(preview.transfers[0]).toMatchObject({ executable: false, usd: 50 });
  });

  it("says when no size ever moves within the limit", () => {
    const routes = [route(A("solana", "USDT"), A("ethereum", "USDT"), { bps: 80 })];
    const p = planLanes(input({ routes }));
    expect(p.waits[0]).toMatchObject({ minTransferUsd: null, reason: "Moving it costs more than 0.5% at any size" });
  });

  it("refuses shares that are not a whole basket", () => {
    expect(() => planLanes(input({ shares: [{ chain: "solana", bps: 4_000 }] }))).toThrow(/100%/);
    expect(() =>
      planLanes(
        input({
          shares: [
            { chain: "solana", bps: 5_000 },
            { chain: "solana", bps: 5_000 },
          ],
        }),
      ),
    ).toThrow(/once/);
  });
});

describe("previewLanes", () => {
  it("prices the basket fed from every stablecoin of its chains, and the split deposit", () => {
    const routes = [
      route(A("solana", "USDT"), A("ethereum", "USDT")),
      route(A("solana", "USDC"), A("ethereum", "USDT")),
      route(A("ethereum", "USDT"), A("solana", "USDT"), { fixedUsd: 0.1 }),
      route(A("ethereum", "USDC"), A("solana", "USDT"), { fixedUsd: 0.1, executable: false, reason: "plan-only" }),
    ];
    const p = previewLanes({ shares: input().shares, deposit: { chain: "solana", coin: "USDT", usd: 100 }, sizesUsd: [2, 100] }, routes, 0.5);
    expect(p.maxFeePct).toBe(0.5);
    expect(p.splitDeposit).toEqual([
      { chain: "solana", usd: 50 },
      { chain: "ethereum", usd: 50 },
    ]);
    // 2 chains x 2 coins x 2 sizes.
    expect(p.scenarios).toHaveLength(8);
    const small = p.scenarios.find((s) => s.deposit.chain === "solana" && s.deposit.coin === "USDT" && s.usd === 2);
    // $1 waits for $10; once it moves it pays $0.05 per $10: $0.005 of a $2 deposit. It moves later on a route that runs here.
    expect(small).toMatchObject({ costUsd: 0, movedUsd: 0, waitingUsd: 1, steadyCostPct: 0.25, executable: true });
    const big = p.scenarios.find((s) => s.deposit.chain === "ethereum" && s.deposit.coin === "USDC" && s.usd === 100);
    expect(big).toMatchObject({ costUsd: 0.1, movedUsd: 50, executable: false });
    expect(p.notes[0]).toMatch(/can't run/);
  });
});

// Token addresses are placeholders: the pure functions never read them.
const SOL_A = "A".repeat(32);
const SOL_B = "B".repeat(32);
const EVM_A = `0x${"a".repeat(40)}`;
const EVM_B = `0x${"b".repeat(40)}`;
const EVM_C = `0x${"c".repeat(40)}`;
const basket = (chain: ChainKey, items: { token: string; weightBps: number; chain?: ChainKey }[]) => ({ chain, items });

describe("a basket across chains", () => {
  const multi = basket("solana", [
    { token: SOL_A, weightBps: 3_000 },
    { token: EVM_A, weightBps: 2_500, chain: "ethereum" },
    { token: EVM_B, weightBps: 1_500, chain: "ethereum" },
    { token: EVM_C, weightBps: 2_000, chain: "bsc" },
    { token: "cash", weightBps: 1_000 },
  ]);

  it("puts an item without a chain, and the stablecoin share, on the basket's own chain", () => {
    expect(itemChain({ token: SOL_A }, multi)).toBe("solana");
    expect(itemChain({ token: EVM_A, chain: "ethereum" }, multi)).toBe("ethereum");
    expect(itemChain({ token: "cash" }, multi)).toBe("solana");
    expect(isMultiChain(multi)).toBe(true);
    expect(isMultiChain(basket("solana", [{ token: SOL_A, weightBps: 10_000 }]))).toBe(false);
    // Naming its own chain on an item changes nothing.
    expect(isMultiChain(basket("solana", [{ token: SOL_A, weightBps: 10_000, chain: "solana" }]))).toBe(false);
  });

  it("lists the home chain first, then the others as they appear", () => {
    expect(basketChains(multi)).toEqual(["solana", "ethereum", "bsc"]);
  });

  it("sums the weights of the tokens per chain: the lane shares; the stablecoin share is no lane's", () => {
    expect(laneShares(multi)).toEqual([
      { chain: "solana", bps: 3_000 },
      { chain: "ethereum", bps: 4_000 },
      { chain: "bsc", bps: 2_000 },
    ]);
    expect(cashBps(multi)).toBe(1_000);
    expect(cashBps(basket("solana", [{ token: SOL_A, weightBps: 10_000 }]))).toBe(0);
  });

  it("leaves a home chain that holds only the stablecoin share out of the lane shares", () => {
    const cashHome = basket("solana", [
      { token: EVM_A, weightBps: 8_000, chain: "ethereum" },
      { token: "cash", weightBps: 2_000 },
    ]);
    expect(laneShares(cashHome)).toEqual([{ chain: "ethereum", bps: 8_000 }]);
    expect(basketChains(cashHome)).toEqual(["solana", "ethereum"]);
  });

  it("leaves out a home chain with no weight, but keeps it first in the chain list", () => {
    const away = basket("solana", [{ token: EVM_A, weightBps: 10_000, chain: "ethereum" }]);
    expect(laneShares(away)).toEqual([{ chain: "ethereum", bps: 10_000 }]);
    expect(basketChains(away)).toEqual(["solana", "ethereum"]);
  });

  it("hands each lane its own items with the weights scaled back to 100%", () => {
    const eth = subBasket(multi, "ethereum");
    expect(eth.chain).toBe("ethereum");
    expect(eth.items).toEqual([
      { token: EVM_A, weightBps: 6_250 },
      { token: EVM_B, weightBps: 3_750 },
    ]);
    // The stablecoin share is kept where a deposit lands (planner.ts), so no lane's plan holds it back a second time.
    const home = subBasket(multi, "solana");
    expect(home.items).toEqual([{ token: SOL_A, weightBps: 10_000 }]);
    expect(subBasket(multi, "bsc").items).toEqual([{ token: EVM_C, weightBps: 10_000 }]);
    expect(subBasket(multi, "mock").items).toEqual([]);
  });

  it("gives what rounding leaves to the largest item, so every lane still adds up to 100%", () => {
    const b = basket("ethereum", [
      { token: EVM_A, weightBps: 1_000 },
      { token: EVM_B, weightBps: 1_000 },
      { token: EVM_C, weightBps: 1_000 },
      { token: SOL_A, weightBps: 7_000, chain: "solana" },
    ]);
    const home = subBasket(b, "ethereum").items;
    expect(home.map((i) => i.weightBps)).toEqual([3_334, 3_333, 3_333]);
    expect(home.reduce((s, i) => s + i.weightBps, 0)).toBe(10_000);
    // A basket that is on one chain is its own sub-basket.
    const single = basket("solana", [
      { token: SOL_A, weightBps: 2_500 },
      { token: SOL_B, weightBps: 7_500 },
    ]);
    expect(subBasket(single, "solana").items).toEqual(single.items);
  });

  it("keeps the rest of the basket (id, name) in the sub-basket", () => {
    const named = { id: "b1", name: "Mix", ...multi };
    expect(subBasket(named, "bsc")).toMatchObject({ id: "b1", name: "Mix", chain: "bsc" });
  });
});

describe("BasketInput with items on several chains", () => {
  const parse = (items: object[], chain = "solana") => BasketInput.safeParse({ name: "Mix", chain, items });

  it("reads a basket saved before lanes, where no item names a chain, as it is", () => {
    const r = parse([
      { token: SOL_A, weightBps: 6_000 },
      { token: "cash", weightBps: 4_000 },
    ]);
    expect(r.success).toBe(true);
    expect(r.success && r.data.items[0]).toEqual({ token: SOL_A, weightBps: 6_000 });
  });

  it("takes the same address on two chains for two tokens, and the same address twice on one chain for one", () => {
    expect(
      parse([
        { token: EVM_A, weightBps: 5_000, chain: "ethereum" },
        { token: EVM_A, weightBps: 5_000, chain: "bsc" },
      ]).success,
    ).toBe(true);
    expect(
      parse([
        { token: EVM_A, weightBps: 5_000, chain: "ethereum" },
        { token: EVM_A.toUpperCase().replace("0X", "0x"), weightBps: 5_000, chain: "ethereum" },
      ]).success,
    ).toBe(false);
  });

  it("gives the stablecoin share no chain of its own", () => {
    expect(
      parse([
        { token: SOL_A, weightBps: 5_000 },
        { token: "cash", weightBps: 5_000, chain: "ethereum" },
      ]).success,
    ).toBe(false);
  });

  it("lists an alternative on the item's chain", () => {
    const ok = parse([
      { token: EVM_A, weightBps: 5_000, chain: "ethereum", alternatives: [EVM_B] },
      { token: EVM_B, weightBps: 5_000, chain: "bsc" },
    ]);
    expect(ok.success).toBe(true);
    const clash = parse([
      { token: EVM_A, weightBps: 5_000, chain: "ethereum", alternatives: [EVM_B] },
      { token: EVM_B, weightBps: 5_000, chain: "ethereum" },
    ]);
    expect(clash.success).toBe(false);
  });
});

describe("splitDeposit", () => {
  const shares = [
    { chain: "solana" as const, bps: 3_333 },
    { chain: "ethereum" as const, bps: 3_333 },
    { chain: "bsc" as const, bps: 3_334 },
  ];
  const sum = (parts: { amount: bigint }[]) => parts.reduce((s, p) => s + p.amount, 0n);

  it("rounds the other lanes down and gives the lane the money landed on the rest: the parts add up exactly", () => {
    for (const amount of [1n, 2n, 7n, 100n, 1_000_003n, 10n ** 18n + 12_345n]) {
      for (const on of ["solana", "ethereum", "bsc"] as const) {
        const parts = splitDeposit(amount, shares, on);
        expect(sum(parts)).toBe(amount);
        // The landing lane comes first.
        expect(parts[0]?.chain).toBe(on);
      }
    }
    expect(splitDeposit(1_000_003n, shares, "solana")).toEqual([
      { chain: "solana", amount: 1_000_003n - 333_300n - 333_401n },
      { chain: "ethereum", amount: 333_300n },
      { chain: "bsc", amount: 333_401n },
    ]);
  });

  it("leaves a part of 0 out and keeps a deposit on a single lane whole", () => {
    expect(splitDeposit(5n, [{ chain: "solana", bps: 10_000 }], "solana")).toEqual([{ chain: "solana", amount: 5n }]);
    expect(splitDeposit(1n, shares, "solana")).toEqual([{ chain: "solana", amount: 1n }]);
  });

  it("gives the left-over of a deposit on a chain the basket has no weight on to its largest lane", () => {
    const away = [
      { chain: "ethereum" as const, bps: 4_000 },
      { chain: "bsc" as const, bps: 6_000 },
    ];
    expect(splitDeposit(1_000n, away, "solana")).toEqual([
      { chain: "ethereum", amount: 400n },
      { chain: "bsc", amount: 600n },
    ]);
    const odd = splitDeposit(1_001n, away, "solana");
    expect(sum(odd)).toBe(1_001n);
    expect(odd.find((p) => p.chain === "bsc")?.amount).toBe(601n);
  });

  it("refuses shares that are not 100%", () => {
    expect(() => splitDeposit(10n, [{ chain: "solana", bps: 9_000 }], "solana")).toThrow(/100%/);
  });
});

describe("planOwed", () => {
  it("is what planLanes does with the shares owed: the same transfers and waits", () => {
    const owed = [{ from: A("bsc", "USDT"), toChain: "ethereum" as const, usd: 30 }];
    const routes = [...input().routes, route(A("bsc", "USDT"), A("ethereum", "USDT"))];
    const plan = planLanes(input({ routes, owed }));
    // The deposit's own share of the other lane is owed money like any other.
    const all = planOwed([...owed, { from: A("solana", "USDT"), toChain: "ethereum", usd: 50 }], routes, 0.5, undefined, true);
    expect(all.transfers).toEqual(plan.transfers);
    expect(all.waits).toEqual(plan.waits);
  });

  it("adds rows of one source and destination into one amount, and skips what is already on the chain or empty", () => {
    const r = planOwed(
      [
        { from: A("solana", "USDT"), toChain: "ethereum", usd: 4 },
        { from: A("solana", "USDT"), toChain: "ethereum", usd: 6 },
        { from: A("solana", "USDT"), toChain: "solana", usd: 99 },
        { from: A("solana", "USDT"), toChain: "bsc", usd: 0 },
      ],
      input().routes,
      0.5,
      undefined,
      true,
    );
    expect(r.transfers).toHaveLength(1);
    expect(r.transfers[0]).toMatchObject({ usd: 10, costUsd: 0.05 });
    expect(r.waits).toEqual([]);
  });

  it("waits, saying for how much, when the money is not worth moving yet", () => {
    const r = planOwed([{ from: A("solana", "USDT"), toChain: "ethereum", usd: 3 }], input().routes, 0.5, undefined, true);
    expect(r.transfers).toEqual([]);
    expect(r.waits[0]).toMatchObject({ toChain: "ethereum", usd: 3, minTransferUsd: 10 });
  });
  it("a remainder smaller than any sum shown waits with no share of a cost, never an infinite one", () => {
    const r = planOwed([{ from: A("solana", "USDT"), toChain: "ethereum", usd: 0.000001 }], input().routes, 0.5, undefined, true);
    expect(r.transfers).toEqual([]);
    expect(r.waits).toMatchObject([{ usd: 0, reason: "Too little to move", wait: { costPct: null } }]);
  });
});

describe("movableOwed", () => {
  const owed = (usd: number, id = "", toChain: ChainKey = "ethereum") => ({ from: A("solana", "USDT"), toChain, usd, id });

  it("keeps what moves within the limit, each row as the transfer of its own it would be", () => {
    // From $10 at 0.5%: two rows of $6 are two transfers (real and test money, say), and neither moves, though planOwed would add them up.
    const rows = [owed(6, "a"), owed(6, "b"), owed(10, "c"), owed(9.99, "d")];
    expect(movableOwed(rows, input().routes, 0.5).map((r) => r.id)).toEqual(["c"]);
    expect(planOwed(rows.slice(0, 2), input().routes, 0.5, undefined, true).transfers).toHaveLength(1);
  });

  it("leaves out what no route this engine can run would carry, and what is nothing", () => {
    const planOnly = [route(A("solana", "USDT"), A("ethereum", "USDT"), { executable: false })];
    expect(movableOwed([owed(100)], planOnly, 0.5)).toEqual([]);
    expect(movableOwed([owed(100, "", "bsc"), owed(0)], input().routes, 0.5)).toEqual([]);
  });

  it("follows the owner's limit: a higher one lets a smaller sum move", () => {
    expect(movableOwed([owed(6)], input().routes, 1)).toHaveLength(1);
  });
});
