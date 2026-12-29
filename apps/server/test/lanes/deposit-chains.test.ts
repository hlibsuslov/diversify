import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_CROSS_CHAIN, type ChainKey, type Strategy } from "@diversify/shared";
import { listBridgeOps } from "../../src/db/bridge-store.ts";
import type { WalletRow } from "../../src/db/store.ts";
import { owePots } from "../../src/engine/deposit-chains.ts";
import { LaneFunder } from "../../src/engine/lane-funder.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { reconcile } from "../../src/engine/reconcile.ts";
import { PASSWORD } from "../vault/helpers.ts";
import { units } from "./direct-rig.ts";
import { approveLanes, BSC_TOKEN, ETH_TOKEN, FakeRelay } from "./funder-rig.ts";
import { bootLanes, depositOf, deriveWallet, makeBasket, seedToken, stable, strategyBody, stubLaneChains, withSeed, type LaneRig } from "./rig.ts";

// A strategy may take USDT and USDC on chains it buys nothing on (ADR 0031): the money is owed to the chains it buys on.

const SOL_TOKEN = "So11111111111111111111111111111111111111112";

let rig: LaneRig;
let relay: FakeRelay;
let funder: LaneFunder;
beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  seedToken(rig.app, "solana", SOL_TOKEN, "SOLT", 9);
  await withSeed(rig);
  relay = new FakeRelay();
  const { store, prices, chains, scheduler, bus } = rig.app;
  funder = new LaneFunder({ store, prices, chains, scheduler, vault: { unlocked: true }, bus, config: { allowLive: true }, relay });
});
afterEach(() => rig.close());

type Items = { token: string; weightBps: number; chain?: ChainKey }[];
const ALL_ETH: Items = [{ token: ETH_TOKEN, weightBps: 10_000 }];
const store = () => rig.app.store;
const row = (id: string) => store().getStrategy(id)!;

/** A strategy on Ethereum that also takes deposits on BNB Smart Chain, with moves on, unless `over` says otherwise. */
async function world(over: Record<string, unknown> = {}, items: Items = ALL_ETH, homeChain: ChainKey = "ethereum") {
  const home = await deriveWallet(rig, homeChain);
  const basket = await makeBasket(rig, homeChain, items);
  const s = await rig.call<Strategy>("POST", "/api/strategies", strategyBody(home.id, basket.id, { depositChains: ["bsc"], ...over }));
  expect(s.body, JSON.stringify(s.body)).toMatchObject({ depositChains: over.depositChains ?? ["bsc"] });
  stubLaneChains(rig.app);
  store().updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, maxInTransitUsd: 10_000, dailyTransferUsd: 10_000 }, tradingMode: "live" });
  return { s: s.body, basket, home };
}
const walletOn = (s: Pick<Strategy, "id">, chain: ChainKey): WalletRow =>
  store().getWallet(
    store()
      .lanesOf(row(s.id))
      .find((l) => l.chain === chain)!.walletId,
  )!;
function land(s: Pick<Strategy, "id">, chain: ChainKey, usd: number, coin: "USDT" | "USDC" = "USDT") {
  const wallet = walletOn(s, chain);
  const d = depositOf(rig.app, wallet, stable(chain, coin), units(chain, usd));
  planDeposit(store(), wallet, d);
  return d;
}
/** Open credits: the chain they are on, their dollars, the lane as stored. */
const lines = (s: Pick<Strategy, "id">): [string, number, string | null][] =>
  (
    store()
      .db.prepare(
        "SELECT w.chain, c.amount, c.reserved_for_lane r FROM credits c JOIN wallets w ON w.id = c.wallet_id WHERE c.strategy_id = ? AND c.batch_id IS NULL ORDER BY c.rowid",
      )
      .all(s.id) as { chain: ChainKey; amount: string; r: string | null }[]
  ).map((c) => [c.chain, Number(c.amount) / Number(units(c.chain, 1)), c.r]);
const flip = (s: Pick<Strategy, "id">, on: boolean) => rig.call<Strategy>("PATCH", `/api/strategies/${s.id}/lane-transfers`, { on });
const edit = (s: Strategy, over: Record<string, unknown>, key?: string) => {
  const { depositChains: _kept, ...body } = s;
  return rig.call<Strategy & { error?: string }>("PUT", `/api/strategies/${s.id}`, { ...body, ...over }, key);
};

describe("what pays for a strategy on several chains is what its deposits are credited in", () => {
  const TWO: Items = [
    { token: ETH_TOKEN, weightBps: 5_000 },
    { token: BSC_TOKEN, weightBps: 5_000, chain: "bsc" },
  ];
  /** A look-alike: named like the coin, at another address. */
  const FAKE_USDC = "0x00000000000000000000000000000000000000fa";
  const usdc = stable("ethereum", "USDC");
  const usdt = stable("ethereum", "USDT");
  async function create(triggerAssets: string[], items: Items = TWO, over: Record<string, unknown> = {}) {
    const home = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", items);
    return {
      basket,
      ...(await rig.call<Strategy & { error?: string }>("POST", "/api/strategies", strategyBody(home.id, basket.id, { triggerAssets, ...over }))),
    };
  }

  it.each([
    ["USDC only", [usdc], ["USDC"]],
    ["USDT only", [usdt], ["USDT"]],
    ["both", [usdc, usdt], ["USDC", "USDT"]],
    ["any token", ["*"], ["USDC", "USDT"]],
  ] as const)("%s is taken on every chain, and nothing else is", async (_name, triggers, coins) => {
    const { body: s, status } = await create([...triggers]);
    expect(status, JSON.stringify(s)).toBeLessThan(300);
    for (const chain of ["ethereum", "bsc"] as const)
      for (const coin of ["USDC", "USDT"] as const) {
        const before = lines(s).length;
        land(s, chain, 100, coin);
        expect(lines(s).length > before, `${coin} on ${chain}`).toBe((coins as readonly string[]).includes(coin));
      }
  });

  it.each([
    ["the chain's coin", ["native"]],
    ["any token and the chain's coin", ["*", "native"]],
    ["another token", [ETH_TOKEN]],
    ["a stablecoin and another token", [usdc, ETH_TOKEN]],
    ["a token only named like one", [FAKE_USDC]],
  ])("%s is refused: it would never be credited", async (_name, triggers) => {
    const { status, body } = await create(triggers);
    expect([status, body.error]).toEqual([400, "bad_trigger"]);
  });

  it("counts a later basket of a rotation, and says nothing about a strategy on one chain", async () => {
    const one = await create(["native"], ALL_ETH);
    expect(one.status, JSON.stringify(one.body)).toBeLessThan(300);
    const later = await makeBasket(rig, "ethereum", TWO);
    const allocation = { mode: "rotation", basketIds: [one.basket.id, later.id], period: "week", anchor: "2026-12-01T00:00:00.000Z" };
    const refused = await edit(one.body, { allocation });
    expect([refused.status, refused.body.error]).toEqual([400, "bad_trigger"]);
    expect((await edit(one.body, { allocation, triggerAssets: [usdc] })).status).toBe(200);
  });

  it("a strategy saved with such a token before the check can still be edited, but not given another", async () => {
    const { body: s } = await create([usdc]);
    store()
      .db.prepare("UPDATE strategies SET config = json_set(config, '$.triggerAssets', json(?)) WHERE id = ?")
      .run(JSON.stringify([ETH_TOKEN]), s.id);
    const old = { ...s, triggerAssets: [ETH_TOKEN] };
    expect((await edit(old, { name: "renamed" })).status).toBe(200);
    expect((await edit(old, { triggerAssets: ["native"] })).status).toBe(400);
    expect((await edit(old, { depositChains: ["solana"] })).status).toBe(400);
    expect((await edit(old, { triggerAssets: [usdt] })).status).toBe(200);
  });
});

describe("a strategy that takes deposits on a chain it buys nothing on", () => {
  it("gets a wallet there from the same phrase; its own chain is never listed", async () => {
    const { s, home } = await world({ depositChains: ["bsc"] });
    expect(s.lanes.map((l) => l.chain)).toEqual(["ethereum", "bsc"]);
    expect(s.lanes[1]!.address).toBe(home.address);
    const same = await edit(s, { depositChains: ["ethereum", "bsc", "bsc"] });
    expect(same.body.depositChains).toEqual(["bsc"]);
  });

  it("owes a deposit there to the chain it buys on, whole, less the stablecoin share", async () => {
    const { s } = await world({}, [
      { token: ETH_TOKEN, weightBps: 9_000 },
      { token: "cash", weightBps: 1_000 },
    ]);
    land(s, "bsc", 20);
    expect(lines(s).sort()).toEqual([
      ["bsc", 18, "ethereum"],
      ["bsc", 2, "cash"],
    ]);
    land(s, "ethereum", 10);
    expect(lines(s).slice(2).sort()).toEqual([
      ["ethereum", 1, "cash"],
      ["ethereum", 9, null],
    ]);
  });

  it("splits it over every chain it buys on", async () => {
    const { s } = await world(
      {},
      [
        { token: SOL_TOKEN, weightBps: 7_000 },
        { token: ETH_TOKEN, weightBps: 3_000, chain: "ethereum" },
      ],
      "solana",
    );
    expect(s.lanes.map((l) => l.chain)).toEqual(["solana", "bsc", "ethereum"]);
    land(s, "bsc", 10);
    expect(lines(s)).toEqual([
      ["bsc", 7, "solana"],
      ["bsc", 3, "ethereum"],
    ]);
  });

  it("moves it there through the bridge, once the owner approved the first transfer", async () => {
    const { s } = await world();
    land(s, "bsc", 20);
    expect(await funder.tick()).toMatchObject([{ outcome: "proposed" }]);
    const [proposal] = listBridgeOps(store(), { strategyId: s.id, states: ["PLANNED"] });
    expect(proposal).toMatchObject({ kind: "lane", sourceChain: "bsc", destChain: "ethereum", amount: units("bsc", 20).toString() });
    expect(relay.asked[0]).toMatchObject({
      originChain: "bsc",
      destChain: "ethereum",
      user: walletOn(s, "bsc").address,
      recipient: walletOn(s, "ethereum").address,
    });
    expect(lines(s)).toEqual([]);
  });

  it("waits while the deposits are too small to move within the fee limit, then moves them together", async () => {
    const { s } = await world();
    approveLanes(store(), s.id);
    land(s, "bsc", 3);
    expect(await funder.tick()).toMatchObject([{ outcome: "waiting" }]);
    expect(relay.asked).toHaveLength(0);
    land(s, "bsc", 15);
    expect(await funder.tick()).toMatchObject([{ outcome: "started", paper: false }]);
    expect(relay.asked[0]?.amount).toBe(units("bsc", 18));
  });

  it("never sends money the other way, also when the basket used to buy there", async () => {
    const { s, basket } = await world({}, [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    approveLanes(store(), s.id);
    land(s, "ethereum", 100);
    expect(lines(s)).toContainEqual(["ethereum", 40, "bsc"]);
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, { name: "Mix", chain: "ethereum", items: ALL_ETH })).status).toBe(200);
    expect(await funder.tick()).toEqual([]);
    expect(
      store()
        .openCredits(s.id)
        .every((c) => c.reservedForLane === null),
    ).toBe(true);
    // And what lands on the chain it left goes to the one it still buys on.
    land(s, "bsc", 50);
    expect(lines(s).at(-1)).toEqual(["bsc", 50, "ethereum"]);
  });

  it("asks a forwarding strategy for no address on that chain", async () => {
    await rig.call("POST", "/api/address-book", { chain: "solana", address: SOL_TOKEN, label: "Cold", password: PASSWORD });
    const home = await deriveWallet(rig, "solana");
    const basket = await makeBasket(rig, "solana", [{ token: SOL_TOKEN, weightBps: 10_000 }]);
    const destination = { mode: "forward", address: SOL_TOKEN, delivery: "forward" };
    const s = await rig.call<Strategy>("POST", "/api/strategies", strategyBody(home.id, basket.id, { depositChains: ["bsc"], destination }));
    expect(s.body).toMatchObject({ depositChains: ["bsc"], destination: { address: SOL_TOKEN } });
  });
});

describe("money already on such a chain", () => {
  it("waits, says why, while moves are off, and is owed onward once the owner turns them on", async () => {
    const { s } = await world({ laneTransfers: false });
    approveLanes(store(), s.id);
    land(s, "bsc", 20);
    expect(lines(s)).toEqual([["bsc", 20, null]]);
    await rig.app.scheduler.run(row(s.id), false);
    expect(rig.app.scheduler.state(row(s.id)).waitingReason).toMatch(/only takes deposits there, and its moves between chains are off/);
    expect(await funder.tick()).toEqual([]);
    expect(lines(s)).toEqual([["bsc", 20, null]]);
    await flip(s, true);
    expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  });

  it("follows the basket: a share whose chain left it goes to the chains it buys on now", async () => {
    const { s, basket } = await world(
      {},
      [
        { token: SOL_TOKEN, weightBps: 7_000 },
        { token: ETH_TOKEN, weightBps: 3_000, chain: "ethereum" },
      ],
      "solana",
    );
    const d = land(s, "bsc", 10);
    // The Solana part has gone already: its place in the books is taken for good.
    const sol = store()
      .openCredits(s.id)
      .find((c) => c.reservedForLane === "solana")!;
    const put = (items: Items) => rig.call("PUT", `/api/baskets/${basket.id}`, { name: "Mix", chain: "solana", items });
    await put([{ token: SOL_TOKEN, weightBps: 10_000 }]);
    expect(lines(s)[1]![2]).toMatch(/^released:ethereum/);
    owePots(store(), row(s.id));
    // Joined to the part that was owed to Solana already: one part of a deposit per lane.
    expect(lines(s)).toEqual([["bsc", 10, "solana"]]);
    store().consumeCredits([sol.id], "lane:gone");
    const later = land(s, "bsc", 4);
    await flip(s, false);
    await flip(s, true);
    expect(owePots(store(), row(s.id))).toBe(1);
    expect(store().depositCredits(later.id)).toMatchObject([{ amount: units("bsc", 4).toString(), reservedForLane: "solana" }]);
    expect(store().depositCredits(d.id)).toHaveLength(1);
  });

  it("keeps every unit, and money put in by hand is split too", async () => {
    const { s } = await world(
      {},
      [
        { token: SOL_TOKEN, weightBps: 3_333 },
        { token: ETH_TOKEN, weightBps: 6_667, chain: "ethereum" },
      ],
      "solana",
    );
    const wallet = walletOn(s, "bsc");
    const amount = units("bsc", 9) + 7n;
    const asset = stable("bsc", "USDT");
    store().addCredit({
      strategyId: s.id,
      walletId: wallet.id,
      depositId: null,
      asset,
      amount: amount.toString(),
      simulated: false,
      note: "From wallet balance",
    });
    expect(owePots(store(), row(s.id))).toBe(1);
    expect(owePots(store(), row(s.id))).toBe(0);
    const parts = store().openCredits(s.id);
    expect(parts.map((c) => c.reservedForLane).sort()).toEqual(["ethereum", "solana"]);
    expect(parts.reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(amount);
  });

  it("leaves a dropped chain's money alone when it is not a deposit chain (ADR 0011)", async () => {
    const { s } = await world({ depositChains: [], laneTransfers: false }, [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    land(s, "bsc", 20);
    await flip(s, true);
    expect(owePots(store(), row(s.id))).toBe(0);
    expect(lines(s)).toEqual([["bsc", 20, null]]);
  });
});

describe("editing the deposit chains", () => {
  it("adds one to a strategy on one chain, with its moves off, by whoever edits; leaving it out keeps it", async () => {
    const { s } = await world({ depositChains: [] });
    expect(s.lanes).toEqual([]);
    const key = (await rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "full", scope: "full", password: PASSWORD })).body.secret;
    const added = await edit(s, { depositChains: ["bsc"] }, key);
    expect(added.body).toMatchObject({ depositChains: ["bsc"], laneTransfers: false, movesTurnedOff: [{ strategyId: s.id }] });
    expect(added.body.lanes).toHaveLength(2);
    expect((await edit(s, { name: "Renamed" })).body).toMatchObject({ name: "Renamed", depositChains: ["bsc"] });
    await flip(s, true);
    expect((await edit(s, { name: "Again" })).body).toMatchObject({ laneTransfers: true });
  });

  it("taken off again, its address still belongs to the strategy: a late deposit is not lost", async () => {
    const { s } = await world();
    expect((await edit(s, { depositChains: [] })).body).toMatchObject({ depositChains: [], lanes: [{ chain: "ethereum" }, { chain: "bsc" }] });
    land(s, "bsc", 20);
    expect(lines(s)).toEqual([["bsc", 20, "ethereum"]]);
  });

  it("uses the free wallet the owner names, and refuses one that is taken or can't be followed", async () => {
    const free = [await deriveWallet(rig, "bsc", "A"), await deriveWallet(rig, "bsc", "B")];
    const { s, basket } = await world({ laneWallets: { bsc: free[1]!.id } });
    expect(walletOn(s, "bsc").id).toBe(free[1]!.id);
    expect(store().db.prepare("SELECT config FROM strategies WHERE id = ?").get(s.id)).not.toMatchObject({ config: expect.stringContaining("laneWallets") });
    const create = (laneWallets: Record<string, string>) => {
      const { walletId: _pool, ...body } = strategyBody("", basket.id, { depositChains: ["bsc"], laneWallets });
      return rig.call<{ error: { code: string } }>("POST", "/api/strategies", body);
    };
    const count = store().listStrategies().length;
    expect((await create({ bsc: free[1]!.id })).status).toBe(409);
    expect((await create({ solana: free[0]!.id })).status).toBe(409);
    expect((await edit(s, { laneWallets: { bsc: free[0]!.id } })).status).toBe(409);
    expect((await edit(s, { laneWallets: { bsc: free[1]!.id } })).status).toBe(200);
    expect(store().listStrategies()).toHaveLength(count);
  });

  it("refuses a chain money can't move from, and payment in a coin that doesn't move", async () => {
    const { s } = await world();
    expect((await edit(s, { depositChains: ["mock"] })).status).toBe(400);
    expect((await edit(s, { triggerAssets: ["native"], depositChains: ["bsc"] })).status).toBe(400);
    // The kept list counts like a sent one.
    expect((await edit(s, { triggerAssets: ["native"] })).status).toBe(400);
  });
});

it("keeps the books balanced while money is owed, set aside later and on its way", async () => {
  const { s } = await world({ laneTransfers: false }, [
    { token: ETH_TOKEN, weightBps: 9_000 },
    { token: "cash", weightBps: 1_000 },
  ]);
  approveLanes(store(), s.id);
  const balanced = async () => expect((await reconcile(store())).balanced).toBe(true);
  land(s, "bsc", 20);
  await balanced();
  await flip(s, true);
  land(s, "bsc", 11);
  await balanced();
  expect(await funder.tick()).toMatchObject([{ outcome: "started" }]);
  await balanced();
});

describe("what the owner approved", () => {
  const TWO: Items = [
    { token: ETH_TOKEN, weightBps: 1_000 },
    { token: BSC_TOKEN, weightBps: 9_000, chain: "bsc" },
  ];
  const editBasket = (id: string, items: Items) => rig.call("PUT", `/api/baskets/${id}`, { name: "Two", chain: "ethereum", items });

  it("covers moves to the chains it bought on then: once the basket buys on a deposit chain, the first move there asks again", async () => {
    const { s, basket } = await world();
    approveLanes(store(), s.id);
    // Another edit of the basket, with the same chains, keeps the approval.
    expect((await editBasket(basket.id, ALL_ETH)).status).toBe(200);
    expect(store().db.prepare("SELECT COUNT(*) n FROM lane_approvals WHERE strategy_id = ?").get(s.id)).toEqual({ n: 1 });
    expect((await editBasket(basket.id, TWO)).status).toBe(200);
    land(s, "ethereum", 500);
    const out = await funder.tick();
    expect(out.filter((o) => o.outcome === "started")).toEqual([]);
    expect(out).toMatchObject([{ outcome: "proposed" }]);
    // Going back does not bring the old approval back.
    expect((await editBasket(basket.id, ALL_ETH)).status).toBe(200);
    expect(store().db.prepare("SELECT COUNT(*) n FROM lane_approvals WHERE strategy_id = ?").get(s.id)).toEqual({ n: 0 });
  });
});

it("leaves a coin that can't move where it is: it can be spent there again, or withdrawn", async () => {
  const { s } = await world({ laneTransfers: false });
  land(s, "bsc", 20);
  store().db.prepare("UPDATE credits SET asset = 'native' WHERE strategy_id = ?").run(s.id);
  await flip(s, true);
  expect(owePots(store(), row(s.id))).toBe(0);
  expect(lines(s)).toEqual([["bsc", 20, null]]);
});

it("says the smallest deposit of the chains it buys on, not of one it only takes money on", async () => {
  const { s } = await world();
  const r = await rig.call<{ basketMinimum?: { tokens: number; note: string | null } }>("GET", `/api/strategies/${s.id}/readiness`);
  expect(r.body.basketMinimum).toMatchObject({ tokens: 1 });
  expect(r.body.basketMinimum?.note ?? "").not.toMatch(/no token to buy/);
});

it("refuses a wallet named for a chain that a one-chain strategy doesn't use", async () => {
  const { s } = await world({ depositChains: [] });
  expect((await edit(s, { laneWallets: { bsc: "nonsense" } })).status).toBe(409);
});
