import { describe, expect, it } from "vitest";
import { owedAfter, splitBatch, type SplitInput } from "../src/engine/allocator.ts";
import { approvalsOf, feeFloor, legNeeds, legsFeeUsd, legsWithin, PLAN_FEE_ROOM, type AssetFee, type PlannedRoute } from "../src/engine/fees.ts";

/**
 * One approval serves every buy of a batch through one router (docs/design/evm-small-buys.md, option A). The basket of issue #26 on
 * Ethereum with ETH at $1,440: 150k gas a swap, 50k an approval.
 */
const BASKET = [
  ["AAVE", 2250],
  ["UNI", 1950],
  ["LINK", 1450],
  ["ENA", 1450],
  ["ONDO", 1450],
  ["LIT", 770],
  ["FT", 680],
].map(([token, weightBps]) => ({ token: token as string, weightBps: weightBps as number }));
const EVEN = BASKET.map((b, i) => ({ token: b.token, weightBps: i < 6 ? 1430 : 1420 }));

const usdOfGas = (gas: number, gwei: number) => gas * gwei * 1e-9 * 1_440;
const feesAt = (gwei: number, usd: number): AssetFee[] => {
  const swapUsd = usdOfGas(150_000, gwei);
  const approvalUsd = usdOfGas(50_000, gwei);
  return [{ asset: "USDT", usd, feeUsd: swapUsd + approvalUsd, swapUsd, approvalUsd }];
};
const via = (router: string | null, feeRatio = 1): PlannedRoute => ({ router, feeRatio });
const allVia = (router: string | null) => new Map(BASKET.map((b) => [b.token, via(router)]));

/** The legs of a batch, USD by token in the order they are bought; `routes` null: every leg is planned with its own approval, as before. */
function plan(usd: number, fees: AssetFee[], pct: number, routes: Map<string, PlannedRoute> | null, more: Partial<SplitInput> = {}): [string, number][] {
  const floor = feeFloor(fees, pct, BASKET.length);
  if (!floor) return [];
  const legs = splitBatch({
    items: BASKET,
    catchUpBps: 0,
    holdingsUsd: null,
    batchUsd: usd,
    maxAssets: "auto",
    minLegUsd: floor.minLegUsd,
    ...(routes ? { needs: legNeeds(fees, pct, 0, routes) } : {}),
    ...more,
  });
  return legs.filter((l) => !l.small).map((l) => [l.token, (l.shareBps / 10_000) * usd]);
}

describe("the table of evm-small-buys.md", () => {
  const POTS = [4.4, 10, 25, 50, 100, 500];
  it.each([
    [0.1, 2, [2, 5, 7, 7, 7, 7]],
    [0.1, 1, [1, 2, 5, 7, 7, 7]],
    [1, 2, [0, 0, 1, 2, 5, 7]],
    [8, 2, [0, 0, 0, 0, 0, 3]],
  ])("at %s gwei and %s%% the shared approval and the room for a rising fee cost no leg", (gwei, pct, today) => {
    const count = (routes: Map<string, PlannedRoute> | null) => POTS.map((usd) => plan(usd, feesAt(gwei, usd), pct, routes).length);
    expect(count(null)).toEqual(today);
    expect(count(allVia("uniswap-v3"))).toEqual(today);
    // Nothing known about the routes yet: planned as before.
    expect(count(allVia(null))).toEqual(today);
  });

  it("never makes fewer legs than one approval a leg does, whatever the pot, the weights, the fee and the routes", () => {
    let more = 0;
    for (const items of [BASKET, EVEN])
      for (const gwei of [0.05, 0.1, 0.3, 1])
        for (const routes of [allVia("a"), new Map(BASKET.map((b, i) => [b.token, via(i % 2 ? "a" : "b")])), new Map([["UNI", via("a")]])])
          for (let usd = 1; usd < 40; usd += 0.37) {
            const before = plan(usd, feesAt(gwei, usd), 2, null, { items }).length;
            const now = plan(usd, feesAt(gwei, usd), 2, routes, { items }).length;
            expect(now, `${usd} at ${gwei}`).toBeGreaterThanOrEqual(before);
            if (now > before) more++;
          }
    expect(more).toBeGreaterThan(0);
  });
});

describe("which leg pays the approval", () => {
  const fees = feesAt(0.1, 4.4); // $0.0216 a swap, $0.0072 an approval

  it("the largest leg of each router clears the swap and the approval alone, the others their swap, all with room for the fee to rise", () => {
    const routes = new Map([...allVia("uniswap-v3"), ["UNI", via("uniswap-v2")], ["LINK", via(null)]]);
    const legs = plan(12, feesAt(0.1, 12), 2, routes);
    const opened = new Set<string>();
    for (const [token, usd] of legs) {
      const router = routes.get(token)!.router;
      const pays = router === null || !opened.has(router);
      if (router) opened.add(router);
      const fee = 0.0216 + (pays ? 0.0072 : 0);
      expect(usd, token).toBeGreaterThanOrEqual(router === null ? fee / 0.02 : Math.min(0.0288 / 0.02, (fee * PLAN_FEE_ROOM) / 0.02) - 1e-9);
    }
    expect(legs.length).toBeGreaterThan(3);
  });

  it("holds the legs under their own minimum where the owner asked for every token, and buys one its approval used to keep out", () => {
    // $1.40 is under a swap with its approval ($1.44) and over the swap with room ($1.35).
    const items = [
      { token: "AAVE", weightBps: 7_000 },
      { token: "UNI", weightBps: 3_000 },
    ];
    const usd = 1.4 / 0.3;
    const split = (routes: Map<string, PlannedRoute> | null) => plan(usd, feesAt(0.1, usd), 2, routes, { items, hold: true }).map(([t]) => t);
    expect(split(null)).toEqual(["AAVE"]);
    expect(split(allVia("uniswap-v3"))).toEqual(["AAVE", "UNI"]);
    expect(
      split(
        new Map([
          ["AAVE", via("uniswap-v3")],
          ["UNI", via("uniswap-v2")],
        ]),
      ),
    ).toEqual(["AAVE"]);
  });

  it("a token whose route costs more gas needs a larger leg, and gets none in a pot that can't pay for it", () => {
    const routes = new Map([["AAVE", via("uniswap-v3", 4)]]);
    expect(plan(4.4, fees, 2, routes).map(([t]) => t)).toEqual(["UNI", "LINK"]);
    expect(legNeeds(fees, 2, 0, routes).get("AAVE")!.alone).toBeCloseTo((4 * 0.0216 + 0.0072) / 0.02, 9);
    // A route that costs less than a typical swap lowers nothing.
    expect(legNeeds(fees, 2, 0, new Map([["AAVE", via(null, 0.5)]])).get("AAVE")!.alone).toBeCloseTo(1.44, 9);
  });

  it("asks for the smallest trade the owner set, and for no more room than a leg of its own had", () => {
    const [need] = [...legNeeds(fees, 2, 5, allVia("a")).values()];
    expect(need).toEqual({ router: "a", feeRatio: 1, alone: 5, opening: 5, after: 5 });
    // A native pot approves nothing: its legs need what they always did.
    const native = legNeeds([{ asset: "native", usd: 10, feeUsd: 0.0216, swapUsd: 0.0216, approvalUsd: 0 }], 2, 0, allVia("a")).get("UNI")!;
    expect(native.after).toBe(native.alone);
  });
});

describe("what a batch pays together", () => {
  const legs = (...tokens: string[]) => tokens.map((token) => ({ token }));
  const needs = legNeeds(feesAt(0.1, 10), 2, 0, new Map([...allVia("a"), ["UNI", via("b")], ["LINK", via(null)]]));
  const fee: AssetFee[] = [{ asset: "USDT", usd: 10, feeUsd: 0.025, swapUsd: 0.02, approvalUsd: 0.005 }];

  it("counts one approval a router, and one for each token whose router isn't known", () => {
    expect(approvalsOf(legs("AAVE", "ENA", "UNI", "LINK", "OTHER"), needs)).toBe(4);
    expect(approvalsOf(legs("AAVE", "ENA"), undefined)).toBe(2);
    expect(legsFeeUsd(legs("AAVE", "ENA", "UNI"), fee, needs)).toBeCloseTo(3 * 0.02 + 2 * 0.005, 12);
    expect(legsFeeUsd(legs("AAVE", "ENA", "UNI"), fee, undefined)).toBeCloseTo(3 * 0.025, 12);
  });
  it("fits as many legs into a budget as their swaps and those approvals allow", () => {
    const one = { items: legs("AAVE", "ENA", "ONDO", "LIT", "FT"), needs };
    expect(legsWithin(0.1, fee, { items: one.items })).toBe(4);
    expect(legsWithin(0.105, fee, one)).toBe(5);
    expect(legsWithin(0.03, fee, one)).toBe(1);
    expect(legsWithin(0.02, fee, one)).toBe(0);
  });
  it("counts the gas the plan knows of a route", () => {
    const dear = legNeeds(feesAt(0.1, 10), 2, 0, new Map([...allVia("a"), ["AAVE", via("a", 3)]]));
    // Three swaps' worth for AAVE, one for ENA, and one approval.
    expect(legsFeeUsd(legs("AAVE", "ENA"), fee, dear)).toBeCloseTo(3 * 0.02 + 0.02 + 0.005, 12);
    // $0.105 pays for five typical legs and their approval; with the dear one among them for three.
    const items = legs("AAVE", "ENA", "ONDO", "LIT", "FT");
    expect(legsWithin(0.105, fee, { items, needs: dear })).toBe(3);
    expect(legsWithin(0.145, fee, { items, needs: dear })).toBe(5);
    expect(legsWithin(0.06, fee, { items, needs: dear })).toBe(0);
    // It isn't among the legs to be bought.
    expect(legsWithin(0.105, fee, { items, needs: dear }, legs("ENA", "ONDO", "LIT", "FT"))).toBe(5);
  });
});

describe("a plan counts what its legs send (evm-cheaper-buys.md, D3 and D4)", () => {
  const legs = (...tokens: string[]) => tokens.map((token) => ({ token }));
  // A swap, the two approvals a route nobody knows may need (the Uniswap API's), and the send of the output: 2c + 1c + 0.6c.
  const fee: AssetFee[] = [{ asset: "USDT", usd: 10, feeUsd: 0.036, swapUsd: 0.02, approvalUsd: 0.01, oneApprovalUsd: 0.005, deliveryUsd: 0.006 }];
  const needs = (route: Partial<PlannedRoute>) => legNeeds(fee, 2, 0, new Map([["AAVE", { ...via("a"), ...route }]])).get("AAVE")!;

  it("a token whose last buy was paid to the recipient is planned without the send, any other with it", () => {
    expect(needs({}).alone).toBeCloseTo(0.036 / 0.02, 9);
    expect(needs({ direct: true }).alone).toBeCloseTo(0.03 / 0.02, 9);
    expect(needs({ direct: true }).after).toBeCloseTo((0.02 * PLAN_FEE_ROOM) / 0.02, 9);
    // Where nothing is sent on (the output stays on the wallet) there is no send to leave out.
    const held: AssetFee[] = [{ ...fee[0]!, feeUsd: 0.03, deliveryUsd: 0 }];
    const need = (direct: boolean) => legNeeds(held, 2, 0, new Map([["AAVE", { ...via("a"), direct }]])).get("AAVE")!.alone;
    expect(need(true)).toBe(need(false));
  });

  it("a router that takes one approval is planned with one, the Uniswap API with its two, and never more than any route may need", () => {
    expect(needs({ approvals: 1 }).alone).toBeCloseTo(0.031 / 0.02, 9);
    expect(needs({ approvals: 1 }).opening).toBeCloseTo((0.031 * PLAN_FEE_ROOM) / 0.02, 9);
    expect(needs({ approvals: 2 })).toEqual({ ...needs({}), approvals: 2 });
    expect(needs({ approvals: 3 }).alone).toBe(needs({}).alone);
    // A later leg is spared the approval its own route would have sent: the swap and the send with room, and never more than alone.
    expect(needs({}).after).toBeCloseTo((0.026 * PLAN_FEE_ROOM) / 0.02, 9);
    expect(needs({ approvals: 1 }).after).toBeCloseTo(0.031 / 0.02, 9);
    // Where one approval is all any route needs, nothing changes.
    const single: AssetFee[] = [{ ...fee[0]!, feeUsd: 0.031, approvalUsd: 0.005 }];
    const of = (route: Partial<PlannedRoute>) => legNeeds(single, 2, 0, new Map([["AAVE", { ...via("a"), ...route }]])).get("AAVE")!.alone;
    expect(of({ approvals: 1 })).toBe(of({}));
  });

  it("a batch pays each router's own approval once, and no send for the legs paid to the recipient", () => {
    const routes = new Map<string, PlannedRoute>([
      ["AAVE", { ...via("a"), approvals: 1, direct: true }],
      ["ENA", { ...via("a"), approvals: 1, direct: true }],
      ["UNI", { ...via("uniswap-api"), approvals: 2 }],
      ["LINK", { ...via("uniswap-api"), approvals: 2 }],
    ]);
    const all = legNeeds(fee, 2, 0, routes);
    // Four swaps, one approval for router a, two for the API, and the two sends of the legs bought through the API.
    expect(legsFeeUsd(legs("AAVE", "ENA", "UNI", "LINK"), fee, all)).toBeCloseTo(4 * 0.02 + 0.005 + 0.01 + 2 * 0.006, 12);
    // Never more legs in a shared budget than the plan without this knowledge fits.
    expect(legsWithin(0.1, fee, { items: legs("AAVE", "ENA", "UNI", "LINK"), needs: all })).toBe(
      legsWithin(0.1, fee, { items: legs("AAVE", "ENA", "UNI", "LINK"), needs: legNeeds(fee, 2, 0, new Map([...routes].map(([t, r]) => [t, via(r.router)]))) }),
    );
  });
});

describe("money one token got early is remembered (owedAfter, ADR 0016)", () => {
  it("a pot that pays for one buy at a time goes round all seven tokens and ends within 2 points of the weights", () => {
    const fees = feesAt(0.1, 2);
    const input = (owedUsd: Map<string, number>): SplitInput => ({
      items: BASKET,
      catchUpBps: 0,
      holdingsUsd: null,
      batchUsd: 2,
      maxAssets: "auto",
      minLegUsd: feeFloor(fees, 2, 7)!.minLegUsd,
      needs: legNeeds(fees, 2, 0, allVia("uniswap-v3")),
      owedUsd,
    });
    let owed = new Map<string, number>();
    const bought = new Map<string, number>();
    for (let i = 0; i < 100; i++) {
      const legs = splitBatch(input(owed));
      expect(legs).toHaveLength(1);
      owed = owedAfter(input(owed), legs, owed);
      bought.set(legs[0]!.token, (bought.get(legs[0]!.token) ?? 0) + 2);
    }
    for (const { token, weightBps } of BASKET) expect(Math.abs((bought.get(token) ?? 0) / 200 - weightBps / 10_000), token).toBeLessThan(0.02);
  });
});
