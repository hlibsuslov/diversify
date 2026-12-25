import { LANE_RUNNABLE, laneRoutes, minTransferUsd, NATIVE, type ChainKey, type LaneRoute } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import type { ChainDriver } from "../../src/chains/types.ts";
import {
  followRouteGas,
  GAS_HELD_MS,
  GAS_LAST_USED_MS,
  GAS_READ_EVERY_MS,
  GAS_READ_WAIT_MS,
  GAS_RETRY_MS,
  heldRouteGas,
  laneRoutesHeld,
  laneRoutesNow,
  readRouteGas,
} from "../../src/engine/lane-route-gas.ts";

const MIN = 60_000;
const ETH_USD = 1_560;

/** Three chains whose Ethereum fee the test sets, in gwei; every read is counted. */
function rig() {
  const state = { gwei: 0.0685 as number | null, reads: 0, delayMs: 0 };
  const wei = (gas: bigint) => {
    state.reads++;
    if (state.gwei === null) throw new Error("the node does not answer");
    return gas * BigInt(Math.round(state.gwei * 1e9));
  };
  const ethereum = {
    estimateDeliveryFee: async () => {
      if (state.delayMs > 0) await new Promise((r) => setTimeout(r, state.delayMs));
      return wei(65_000n);
    },
    estimateApprovalFee: async () => wei(50_000n),
    estimateSwapFee: async () => wei(150_000n),
  } as unknown as ChainDriver;
  const chains = {
    enabled: (c: ChainKey) => c === "ethereum" || c === "bsc" || c === "solana",
    get: (c: ChainKey) => {
      if (c !== "ethereum") throw new Error(`${c} has no node here`);
      return ethereum;
    },
  };
  const prices = {
    limitValueUsd: async (_c: ChainKey, asset: string, amount: bigint) => (asset === NATIVE ? (Number(amount) / 1e18) * ETH_USD : null),
    limitGoodUntil: () => Number.POSITIVE_INFINITY,
  };
  followRouteGas(chains, prices);
  return { state, chains };
}

const toBsc = (routes: LaneRoute[]) =>
  routes.find((r) => r.from.chain === "ethereum" && r.from.coin === "USDC" && r.to.chain === "bsc" && r.to.coin === "USDC")!;
const smallest = (routes: LaneRoute[]) => minTransferUsd(toBsc(routes), 0.5)!;

describe("the network fees the route model is priced at", () => {
  it("are the engine's own estimate: a send, and the approval and deposit a transfer starts with", async () => {
    const { chains } = rig();
    await readRouteGas(chains, ["ethereum"], 0);
    const gas = heldRouteGas(chains, 0).ethereum!;
    expect(gas.sendUsd).toBeCloseTo(65_000 * 0.0685e-9 * ETH_USD, 6);
    expect(gas.originUsd).toBeCloseTo(115_000 * 0.0685e-9 * ETH_USD, 6);
    expect(toBsc(laneRoutesHeld(chains, 0))).toEqual(toBsc(laneRoutes(() => true, LANE_RUNNABLE, { gas: { ethereum: gas } })));
  });

  it("without a reading the model stays at its measured day, and a chain that can't be read never fails the caller", async () => {
    const { chains, state } = rig();
    state.gwei = null;
    const routes = await laneRoutesNow(chains, ["ethereum", "bsc", "solana"], 0);
    expect(heldRouteGas(chains, 0)).toEqual({});
    expect(routes).toEqual(laneRoutes(() => true, LANE_RUNNABLE));
    const unknown = { enabled: () => true };
    expect(await laneRoutesNow(unknown, ["ethereum"], 0)).toEqual(laneRoutes(() => true, LANE_RUNNABLE));
  });

  it("nothing is read on a timer or twice in five minutes: only when routes are asked for and the reading is due", async () => {
    const { chains, state } = rig();
    await laneRoutesNow(chains, ["ethereum"], 0);
    const once = state.reads;
    expect(once).toBe(2); // the deposit and the approval
    for (let t = MIN; t < GAS_READ_EVERY_MS; t += MIN) await laneRoutesNow(chains, ["ethereum"], t);
    laneRoutesHeld(chains, 4 * MIN);
    expect(state.reads).toBe(once);
    await laneRoutesNow(chains, ["bsc"], GAS_READ_EVERY_MS); // another chain's routes: Ethereum is not asked
    expect(state.reads).toBe(once);
    await laneRoutesNow(chains, ["ethereum"], GAS_READ_EVERY_MS);
    expect(state.reads).toBe(2 * once);
  });

  it("a fall counts only once it has lasted: a dip of a few minutes makes no sum big enough, so nobody is asked for a quote", async () => {
    const { chains, state } = rig();
    state.gwei = 0.4;
    const before = smallest(await laneRoutesNow(chains, ["ethereum"], 0));
    state.gwei = 0.05; // the dip
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 5 * MIN))).toBe(before);
    state.gwei = 0.4; // and back
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 10 * MIN))).toBe(before);
    // A fall that stays is followed once the last high reading is fifteen minutes old.
    state.gwei = 0.05;
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 15 * MIN))).toBe(before);
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 20 * MIN))).toBe(before);
    const after = smallest(await laneRoutesNow(chains, ["ethereum"], 10 * MIN + GAS_HELD_MS));
    expect(after).toBeLessThan(before / 3);
  });

  it("a rise counts at once and is forgotten fifteen minutes after it ends: no sum is held to a spike that is over", async () => {
    const { chains, state } = rig();
    const calm = smallest(await laneRoutesNow(chains, ["ethereum"], 0));
    state.gwei = 8; // 2026-12-04's fee
    const spike = smallest(await laneRoutesNow(chains, ["ethereum"], 5 * MIN));
    expect(spike).toBeGreaterThan(calm * 30);
    state.gwei = 0.0685;
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 10 * MIN))).toBe(spike);
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 5 * MIN + GAS_HELD_MS))).toBe(calm);
  });

  it("when the node stops answering, its last reading stands for an hour, then the measured day; asking or not changes nothing", async () => {
    const { chains, state } = rig();
    state.gwei = 0.4;
    await laneRoutesNow(chains, ["ethereum"], 0);
    state.gwei = 8;
    const last = smallest(await laneRoutesNow(chains, ["ethereum"], 5 * MIN));
    state.gwei = null;
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 30 * MIN))).toBe(last);
    expect(smallest(laneRoutesHeld(chains, 5 * MIN + GAS_LAST_USED_MS - 1))).toBe(last);
    const measuredDay = smallest(laneRoutes(() => true, LANE_RUNNABLE));
    expect(smallest(await laneRoutesNow(chains, ["ethereum"], 5 * MIN + GAS_LAST_USED_MS))).toBe(measuredDay);
    expect(smallest(laneRoutesHeld(chains, 24 * 60 * MIN))).toBe(measuredDay);
  });

  it("a read that failed is tried again after half a minute, when somebody asks, not after five", async () => {
    const { chains, state } = rig();
    state.gwei = null;
    await laneRoutesNow(chains, ["ethereum"], 0);
    const failed = state.reads;
    await laneRoutesNow(chains, ["ethereum"], GAS_RETRY_MS - 1);
    expect(state.reads).toBe(failed);
    state.gwei = 7;
    await laneRoutesNow(chains, ["ethereum"], GAS_RETRY_MS);
    expect(heldRouteGas(chains, GAS_RETRY_MS).ethereum).toBeDefined();
  });

  // Found in review: the second caller got the measured day's fee while the first one's read ran ($13.05 against $775.84 at 7 gwei).
  it("callers that ask while a read runs share it: the panel and the funder are priced at one fee", async () => {
    const { chains, state } = rig();
    state.gwei = 7;
    state.delayMs = 150;
    const first = laneRoutesNow(chains, ["ethereum", "bsc"], 0);
    await new Promise((r) => setTimeout(r, 20));
    const second = await laneRoutesNow(chains, ["ethereum", "bsc"], 0);
    expect(smallest(second)).toBe(smallest(await first));
    expect(smallest(second)).toBe(smallest(laneRoutesHeld(chains, 0)));
    expect(smallest(second)).toBeGreaterThan(500);
    expect(state.reads).toBe(2);
  });

  it("a node slower than a caller waits is not waited for, and its answer is kept when it comes", async () => {
    const { chains, state } = rig();
    state.gwei = 7;
    state.delayMs = GAS_READ_WAIT_MS + 300;
    const t0 = Date.now();
    const routes = await laneRoutesNow(chains, ["ethereum"], 0);
    expect(Date.now() - t0).toBeLessThan(GAS_READ_WAIT_MS + 250);
    expect(routes).toEqual(laneRoutes(() => true, LANE_RUNNABLE));
    await new Promise((r) => setTimeout(r, 600));
    expect(smallest(laneRoutesHeld(chains, MIN))).toBeGreaterThan(500);
    expect(state.reads).toBe(2);
  }, 10_000);
});
