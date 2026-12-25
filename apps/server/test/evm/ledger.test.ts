import { describe, expect, it } from "vitest";
import { CHAINS } from "@diversify/shared";
import { eip1559Fees, signingRoom, TOKEN_TRANSFER_GAS, TYPICAL_APPROVAL_GAS, TYPICAL_SWAP_GAS } from "../../src/chains/evm/fees.ts";
import { splitBatch } from "../../src/engine/allocator.ts";
import { legsCoinPaysFor } from "../../src/engine/fee-coin.ts";
import { type AssetFee, feeFloor, legNeeds, type PlannedRoute } from "../../src/engine/fees.ts";

/**
 * The ledger of docs/design/evm-cheaper-buys.md: the planner's own functions (feeFloor, legNeeds, splitBatch) with the gas model of
 * chains/evm/fees.ts, at the prices and gas of 2026-12-24 (sources in the document). Nothing here touches a chain.
 */
const [S, A, F] = [TYPICAL_SWAP_GAS, TYPICAL_APPROVAL_GAS, TOKEN_TRANSFER_GAS].map(Number) as [number, number, number];
interface Scen {
  usd: number;
  gwei: number;
}
const BSC: Scen = { usd: 463, gwei: 0.05 };
const eth = (gwei: number): Scen => ({ usd: 1562, gwei });
const usdOf = (gas: number, s: Scen) => gas * s.gwei * 1e-9 * s.usd;

/** Legs a deposit split over `n` equal weights buys now at a 1% limit, every route through one router. */
function legsBought(n: number, deposit: number, s: Scen, forward: boolean, direct = false): number {
  const swapUsd = usdOf(S, s);
  const approvalUsd = usdOf(A, s);
  const deliveryUsd = forward ? usdOf(F, s) : 0;
  const fees: AssetFee[] = [{ asset: "USDT", usd: deposit, feeUsd: swapUsd + approvalUsd + deliveryUsd, swapUsd, approvalUsd, deliveryUsd }];
  const items = Array.from({ length: n }, (_, i) => ({ token: `T${i}`, weightBps: Math.floor(10_000 / n) + (i < 10_000 % n ? 1 : 0) }));
  const floor = feeFloor(fees, 1, n);
  if (!floor) return 0;
  const routes = new Map<string, PlannedRoute>(items.map((i) => [i.token, { router: "r", feeRatio: 1, direct }]));
  const needs = legNeeds(fees, 1, 0, routes);
  return splitBatch({ items, catchUpBps: 0, holdingsUsd: null, batchUsd: deposit, maxAssets: "auto", minLegUsd: floor.minLegUsd, needs }).length;
}

describe("the ledger of a batch on BNB Smart Chain and Ethereum (2026-12-24)", () => {
  it("BNB Smart Chain at 0.05 gwei: $10 buys 20 of 20 tokens held on the wallet, 21 of 50", () => {
    expect([legsBought(20, 10, BSC, false), legsBought(50, 10, BSC, false), legsBought(50, 50, BSC, false)]).toEqual([20, 21, 50]);
  });

  it("a send planned with every leg costs a $10 batch of 20 tokens four of them", () => {
    expect(legsBought(20, 10, BSC, true)).toBe(16);
  });

  it("a token whose last buy was paid to the recipient is planned without the send: 20 legs again (D3)", () => {
    expect([legsBought(20, 10, BSC, true, true), legsBought(20, 10, BSC, true, false)]).toEqual([20, 16]);
  });

  it("Ethereum: the hour decides. $50 into 20 tokens buys 16 legs at the median fee, 3 at 15:00 UTC, none at the highest sample", () => {
    expect([0.1, 0.46, 2.63].map((gwei) => legsBought(20, 50, eth(gwei), false))).toEqual([16, 3, 0]);
  });
});

describe("what a signature must find on the wallet (D2)", () => {
  const swapAt = (gwei: number) => {
    const fees = eip1559Fees(BigInt(Math.round(gwei * 1e9)) - 10_000_000n, 10_000_000n);
    const fee = TYPICAL_SWAP_GAS * fees.effectiveGasPrice;
    return { fee, room: signingRoom(fee, fees) };
  };
  const reserve = BigInt(CHAINS.ethereum.defaultGasReserve);

  it("is 1.2 times the gas at twice the base fee plus the tip: about 2.4 times what the swap pays", () => {
    const { fee, room } = swapAt(8.33);
    // sign(): the estimate x 1.2 at the ceiling price, which a node wants the sender to hold.
    expect(fee + room).toBe((TYPICAL_SWAP_GAS * 12n * (2n * 8_320_000_000n + 10_000_000n)) / 10n);
    expect(Number(fee + room) / 1e18).toBeCloseTo(0.002997, 6);
  });

  it("is a fifth of the fee where the gas price is fixed (BNB Smart Chain)", () => {
    expect(signingRoom(1_000n, { type: "legacy", gasPrice: 50n, effectiveGasPrice: 50n })).toBe(200n);
  });

  it("a wallet refilled to the default ceiling (3 reserves) signs no swap at the gas of 2026-12-04, and the plan knows it", () => {
    const { fee, room } = swapAt(8.33);
    expect(legsCoinPaysFor(3n * reserve, { floor: reserve / 4n, perLeg: fee, room })).toBe(0);
    const calm = swapAt(0.1);
    expect(legsCoinPaysFor(3n * reserve, { floor: reserve / 4n, perLeg: calm.fee, room: calm.room })).toBeGreaterThan(50);
  });
});

describe("legsCoinPaysFor", () => {
  it("plans exactly the legs the executor's rule lets start, for any coin, fee and room", () => {
    let seed = 42;
    const next = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return BigInt(seed % max);
    };
    for (let i = 0; i < 2_000; i++) {
      const b = { floor: next(1_000), perLeg: next(200) + 1n, room: next(400) };
      let coin = next(5_000);
      const planned = legsCoinPaysFor(coin, b);
      // The executor: a buy starts with the floor left, and its transaction must find the fee and the signing room.
      let started = 0;
      while (coin >= b.floor && coin >= b.perLeg + b.room) {
        coin -= b.perLeg;
        started++;
      }
      expect(planned, `${b.floor} ${b.perLeg} ${b.room}`).toBe(started);
    }
  });
});
