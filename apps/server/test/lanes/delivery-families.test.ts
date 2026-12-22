import { createHash } from "node:crypto";
import {
  addressFamily,
  Destination,
  destinationAddresses,
  destinationOn,
  normalizeAsset,
  type ChainKey,
  type ErrorAbout,
  type Strategy,
} from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainDriver } from "../../src/chains/types.ts";
import type { StrategyRow } from "../../src/db/store.ts";
import { sameDestination } from "../../src/engine/delivery.ts";
import { BOOK_KEY } from "../../src/engine/address-book.ts";
import { laneViews } from "../../src/engine/lanes.ts";
import { planDeposit } from "../../src/engine/planner.ts";
import { configFingerprint } from "../../src/engine/replan.ts";
import {
  bootLanes,
  deriveWallet,
  depositOf,
  makeBasket,
  makeStrategy,
  seedToken,
  stable,
  stubLaneChains,
  withSeed,
  strategyBody,
  type LaneRig,
} from "./rig.ts";

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const SOL_TOKEN = "So11111111111111111111111111111111111111112";
const EVM_TO = `0x${"9".repeat(40)}`;
const SOL_TO = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const usd = (n: number) => BigInt(Math.round(n * 1e6));

let rig: LaneRig;
beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  seedToken(rig.app, "solana", SOL_TOKEN, "SOLT", 9);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

/** The owner's address book: one entry per (chain, address). */
function book(...entries: [ChainKey, string][]): void {
  rig.app.store.setKv(
    BOOK_KEY,
    entries.map(([chain, address], i) => ({
      id: `b${i}`,
      chain,
      address: normalizeAsset(chain, address),
      label: `Cold ${i}`,
      createdAt: new Date().toISOString(),
    })),
  );
}

const walletsOn = (chain: string) => rig.app.store.listWallets().filter((w) => w.chain === chain);
type Err = { error: string; message: string; about?: ErrorAbout };

const ethSol = () =>
  makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: SOL_TOKEN, weightBps: 4_000, chain: "solana" },
  ]);
const ethBsc = () =>
  makeBasket(rig, "ethereum", [
    { token: ETH_TOKEN, weightBps: 6_000 },
    { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
  ]);
const forward = (over: Record<string, unknown> = {}) => ({ mode: "forward", address: EVM_TO, delivery: "forward", ...over });

describe("a strategy that forwards, with a basket across chain families", () => {
  it("needs an address for every family its basket buys on, and says which one is missing", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    book(["ethereum", EVM_TO]);
    const res = await rig.call<Err>("POST", "/api/strategies", strategyBody(eth.id, basket.id, { destination: forward() }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_destination");
    expect(res.body.message).toMatch(/Solana/);
    // Nothing was half saved: no strategy, no Solana wallet.
    expect(rig.app.store.listStrategies()).toHaveLength(0);
    expect(walletsOn("solana")).toHaveLength(0);
  });

  it("checks each family's address against that family and the address book of that chain", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    const post = (family: Record<string, string>) =>
      rig.call<Err>("POST", "/api/strategies", strategyBody(eth.id, basket.id, { destination: forward({ family }) }));

    book(["ethereum", EVM_TO]);
    // A Solana address that is not in the book.
    let res = await post({ solana: SOL_TO });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_in_address_book");
    expect(res.body.message).toMatch(/Solana/);
    // An address of the wrong family (an EVM address for Solana), even one that is in the book.
    book(["ethereum", EVM_TO], ["solana", EVM_TO]);
    res = await post({ solana: EVM_TO });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_destination");
    // The strategy's own family goes in `address`, never in `family`.
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    res = await post({ evm: EVM_TO, solana: SOL_TO });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_destination");
    expect(rig.app.store.listStrategies()).toHaveLength(0);
  });

  it("is saved with an address for each family, and each lane gets its wallet", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    const destination = forward({ delivery: "direct_or_defer", family: { solana: SOL_TO } });
    const res = await rig.call<Strategy>("POST", "/api/strategies", strategyBody(eth.id, basket.id, { destination }));
    expect(res.status).toBe(200);
    expect(res.body.destination).toEqual(destination);
    expect(res.body.lanes.map((l) => l.chain)).toEqual(["ethereum", "solana"]);
  });

  it("counts every basket of a rotation: a family any of them buys on needs its address", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const single = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const across = await ethSol();
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    const allocation = { mode: "rotation", period: "week", basketIds: [single.id, across.id], anchor: new Date().toISOString() };
    let res = await rig.call<Err>("POST", "/api/strategies", strategyBody(eth.id, single.id, { allocation, destination: forward() }));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Solana/);
    expect(rig.app.store.listStrategies()).toHaveLength(0);
    res = (await rig.call(
      "POST",
      "/api/strategies",
      strategyBody(eth.id, single.id, { allocation, destination: forward({ family: { solana: SOL_TO } }) }),
    )) as never;
    expect(res.status).toBe(200);
  });

  it("needs nothing when it holds", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    expect((await rig.call("POST", "/api/strategies", strategyBody(eth.id, basket.id))).status).toBe(200);
  });

  it("covers Ethereum and BNB Smart Chain with one EVM address, in the book on both", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethBsc();
    book(["ethereum", EVM_TO]);
    let res = await rig.call<Err>("POST", "/api/strategies", strategyBody(eth.id, basket.id, { destination: forward() }));
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_in_address_book");
    expect(res.body.message).toMatch(/BNB Smart Chain/);
    book(["ethereum", EVM_TO], ["bsc", EVM_TO]);
    res = (await rig.call("POST", "/api/strategies", strategyBody(eth.id, basket.id, { destination: forward() }))) as never;
    expect(res.status).toBe(200);
  });

  it("checks the address of a lane whose chain this server doesn't run now, so turning it back on can't strand buys", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethBsc();
    const created = await rig.call<{ id: string }>("POST", "/api/strategies", strategyBody(eth.id, basket.id));
    expect(created.status).toBe(200);
    book(["ethereum", EVM_TO]);
    const enabled = rig.app.chains.enabled.bind(rig.app.chains);
    vi.spyOn(rig.app.chains, "enabled").mockImplementation((c) => c !== "bsc" && enabled(c));
    const put = (destination: unknown) => rig.call<Err>("PUT", `/api/strategies/${created.body.id}`, strategyBody(eth.id, basket.id, { destination }));
    const res = await put(forward());
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_in_address_book");
    expect(res.body.message).toMatch(/BNB Smart Chain/);
    book(["ethereum", EVM_TO], ["bsc", EVM_TO]);
    expect((await put(forward())).status).toBe(200);
  });

  it("is refused a basket edit that adds a family it has no address for, and the edit is rolled back", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const single = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    const s = await makeStrategy(rig, eth.id, single.id, { destination: forward() });
    const edit = {
      name: single.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 6_000 },
        { token: SOL_TOKEN, weightBps: 4_000, chain: "solana" },
      ],
    };
    let res = await rig.call<Err>("PUT", `/api/baskets/${single.id}`, edit);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("bad_destination");
    expect(res.body.message).toMatch(/Solana/);
    // The basket editor names the strategy and opens its settings: the refusal says whose address is missing, and where.
    expect(res.body.about).toEqual({ strategies: [{ id: s.id, name: s.name }], missingAddressOn: "solana" });
    expect(rig.app.store.getBasket(single.id)?.items).toHaveLength(1);
    expect(walletsOn("solana")).toHaveLength(0);

    // The owner gives the strategy the Solana address first; then the edit goes through and the lane exists.
    const put = await rig.call("PUT", `/api/strategies/${s.id}`, strategyBody(eth.id, single.id, { destination: forward({ family: { solana: SOL_TO } }) }));
    expect(put.status).toBe(200);
    res = (await rig.call("PUT", `/api/baskets/${single.id}`, edit)) as never;
    expect(res.status).toBe(200);
    expect(rig.app.store.lanesOf(rig.app.store.getStrategy(s.id)!).map((l) => l.chain)).toEqual(["ethereum", "solana"]);
  });

  it("names the strategies in every refusal of a basket edit that comes from them", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const single = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const s = await makeStrategy(rig, eth.id, single.id);
    const about = { strategies: [{ id: s.id, name: s.name }] };
    const items = [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: SOL_TOKEN, weightBps: 4_000, chain: "solana" },
    ];
    rig.app.vault.lock();
    const locked = await rig.call<Err>("PUT", `/api/baskets/${single.id}`, { name: single.name, chain: "ethereum", items });
    expect(locked.body).toMatchObject({ error: "vault_locked", about });
    const moved = await rig.call<Err>("PUT", `/api/baskets/${single.id}`, {
      name: single.name,
      chain: "bsc",
      items: [{ token: BSC_TOKEN, weightBps: 10_000 }],
    });
    expect(moved.body).toMatchObject({ error: "in_use", about });
  });

  it("keeps an address for a family it doesn't buy on yet only if it is valid and in the book", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const single = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const put = (family: Record<string, string>) =>
      rig.call<Err>("POST", "/api/strategies", strategyBody(eth.id, single.id, { destination: forward({ family }) }));
    book(["ethereum", EVM_TO]);
    expect((await put({ solana: SOL_TO })).body.error).toBe("not_in_address_book");
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    expect((await put({ solana: "not-an-address-but-long-enough" })).body.error).toBe("bad_destination");
    expect((await put({ solana: SOL_TO })).status).toBe(200);
  });

  it("can't have its address-book entry removed while a family address uses it", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    await makeStrategy(rig, eth.id, basket.id, { destination: forward({ family: { solana: SOL_TO } }) });
    const res = await rig.call<Err>("DELETE", "/api/address-book/b1");
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("in_use");
  });

  it("is the owner's call to point it at another family's address: an API key may resend it unchanged, never change it", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    const other = "Vote111111111111111111111111111111111111111";
    const otherEvm = `0x${"8".repeat(40)}`;
    book(["ethereum", EVM_TO], ["ethereum", otherEvm], ["solana", SOL_TO], ["solana", other]);
    const s = await makeStrategy(rig, eth.id, basket.id, { destination: forward({ family: { solana: SOL_TO } }) });
    const secret = "acr_family_admin";
    rig.app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
      .run("k-family", "agent", "admin", createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
    const put = async (destination: unknown, name: string) => {
      const res = await rig.server.inject({
        method: "PUT",
        url: `/api/strategies/${s.id}`,
        payload: strategyBody(eth.id, basket.id, { name, destination }) as object,
        headers: { authorization: `Bearer ${secret}` },
      });
      return { status: res.statusCode, error: (res.json() as { error?: string }).error };
    };
    expect(await put(forward({ family: { solana: other } }), "Lanes")).toEqual({ status: 403, error: "owner_required" });
    expect(await put(forward({ address: otherEvm, family: { solana: SOL_TO } }), "Lanes")).toEqual({ status: 403, error: "owner_required" });
    expect((await put(forward({ family: { solana: SOL_TO } }), "Renamed")).status).toBe(200);
    expect(rig.app.store.getStrategy(s.id)!.destination).toEqual(forward({ family: { solana: SOL_TO } }));
  });
});

describe("each lane delivers on its own chain", () => {
  async function setup(basket: () => ReturnType<typeof ethBsc>, destination: Record<string, unknown>, ...entries: [ChainKey, string][]) {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const b = await basket();
    book(...entries);
    const strategy = await makeStrategy(rig, eth.id, b.id, { destination });
    return { strategy, eth, row: rig.app.store.getStrategy(strategy.id) as StrategyRow };
  }

  it("sends Ethereum's and BNB Smart Chain's buys to the same EVM address under the strategy's policy", async () => {
    const { row } = await setup(ethBsc, forward({ delivery: "direct_or_defer" }), ["ethereum", EVM_TO], ["bsc", EVM_TO]);
    const views = laneViews(rig.app.store, row);
    expect(views.map((v) => [v.chain, v.destination])).toEqual([
      ["ethereum", { mode: "forward", address: EVM_TO, delivery: "direct_or_defer" }],
      ["bsc", { mode: "forward", address: EVM_TO, delivery: "direct_or_defer" }],
    ]);
  });

  it("sends a Solana lane's buys to the Solana address, never the EVM one", async () => {
    const { row } = await setup(ethSol, forward({ delivery: "direct_or_forward", family: { solana: SOL_TO } }), ["ethereum", EVM_TO], ["solana", SOL_TO]);
    const views = laneViews(rig.app.store, row);
    expect(views.map((v) => [v.chain, v.destination])).toEqual([
      ["ethereum", { mode: "forward", address: EVM_TO, delivery: "direct_or_forward", family: { solana: SOL_TO } }],
      ["solana", { mode: "forward", address: SOL_TO, delivery: "direct_or_forward" }],
    ]);
  });

  it("holds on a lane whose family has no address, and on every lane when the strategy holds", async () => {
    const { row, strategy } = await setup(ethSol, { mode: "hold" });
    expect(laneViews(rig.app.store, row).map((v) => v.destination)).toEqual([{ mode: "hold" }, { mode: "hold" }]);
    // A forwarding strategy stored without the family's address (it can't be saved so): the lane holds rather than guess.
    rig.app.store.db
      .prepare("UPDATE strategies SET config = json_set(config, '$.destination', json(?)) WHERE id = ?")
      .run(JSON.stringify(forward()), strategy.id);
    const stored = rig.app.store.getStrategy(strategy.id)!;
    expect(laneViews(rig.app.store, stored).map((v) => v.destination.mode)).toEqual(["forward", "hold"]);
  });

  it("buys to the address of its family in the scheduler: the planned buys of both EVM lanes name it", async () => {
    const { strategy, eth, row } = await setup(ethBsc, forward({ delivery: "direct_or_defer" }), ["ethereum", EVM_TO], ["bsc", EVM_TO]);
    stubLaneChains(rig.app);
    const bscWalletId = strategy.lanes.find((l) => l.chain === "bsc")!.walletId;
    const wallet = (id: string) => rig.app.store.getWallet(id)!;
    planDeposit(rig.app.store, wallet(eth.id), depositOf(rig.app, wallet(eth.id), stable("ethereum", "USDC"), usd(10)));
    planDeposit(rig.app.store, wallet(bscWalletId), depositOf(rig.app, wallet(bscWalletId), stable("bsc", "USDT"), usd(10)));
    expect(await rig.app.scheduler.run(row, "owner")).toHaveLength(2);
    const buys = rig.app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).items;
    expect(buys.map((e) => [e.chain, e.toAddress, e.params.delivery]).sort()).toEqual([
      ["bsc", EVM_TO, "direct_or_defer"],
      ["ethereum", EVM_TO, "direct_or_defer"],
    ]);
  });

  it("buys to the Solana address on the Solana lane and to the EVM address on the Ethereum lane", async () => {
    const { strategy, eth, row } = await setup(
      ethSol,
      forward({ delivery: "direct_or_defer", family: { solana: SOL_TO } }),
      ["ethereum", EVM_TO],
      ["solana", SOL_TO],
    );
    stubLaneChains(rig.app);
    const stubbed = vi.mocked(rig.app.chains.get).getMockImplementation()!;
    const solana = {
      kind: "solana",
      getBalance: async () => 10n ** 12n,
      estimateSwapFee: async () => 5_000n,
      isValidAddress: () => true,
    } as unknown as ChainDriver;
    vi.spyOn(rig.app.chains, "get").mockImplementation((chain) => (chain === "solana" ? solana : stubbed(chain)));
    const solWalletId = strategy.lanes.find((l) => l.chain === "solana")!.walletId;
    const wallet = (id: string) => rig.app.store.getWallet(id)!;
    planDeposit(rig.app.store, wallet(eth.id), depositOf(rig.app, wallet(eth.id), stable("ethereum", "USDC"), usd(10)));
    planDeposit(rig.app.store, wallet(solWalletId), depositOf(rig.app, wallet(solWalletId), stable("solana", "USDC"), usd(10)));
    await rig.app.scheduler.run(row, "owner");
    const buys = rig.app.store.listExecutions({ strategyId: strategy.id, limit: 50, offset: 0 }).items;
    expect(buys.map((e) => [e.chain, e.toAddress]).sort()).toEqual([
      ["ethereum", EVM_TO],
      ["solana", SOL_TO],
    ]);
  });
});

describe("the configuration and the stored form", () => {
  it("is one fingerprint whichever lane reads it, and a family's address is part of it", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await ethSol();
    book(["ethereum", EVM_TO], ["solana", SOL_TO]);
    const other = "Vote111111111111111111111111111111111111111";
    const s = await makeStrategy(rig, eth.id, basket.id, { destination: forward({ family: { solana: SOL_TO } }) });
    const row = () => rig.app.store.getStrategy(s.id)!;
    const views = laneViews(rig.app.store, row());
    expect(new Set(views.map((v) => configFingerprint(rig.app.store, v)))).toEqual(new Set([configFingerprint(rig.app.store, row())]));
    const before = configFingerprint(rig.app.store, row());
    book(["ethereum", EVM_TO], ["solana", SOL_TO], ["solana", other]);
    const put = await rig.call("PUT", `/api/strategies/${s.id}`, strategyBody(eth.id, basket.id, { destination: forward({ family: { solana: other } }) }));
    expect(put.status).toBe(200);
    expect(configFingerprint(rig.app.store, row())).not.toBe(before);
    expect(new Set(laneViews(rig.app.store, row()).map((v) => configFingerprint(rig.app.store, v))).size).toBe(1);
  });

  it("reads every stored destination as before: no family means none, and a single-chain strategy has no lanes", async () => {
    expect(Destination.parse({ mode: "forward", address: EVM_TO })).toEqual({ mode: "forward", address: EVM_TO, delivery: "forward" });
    expect(Destination.parse({ mode: "hold" })).toEqual({ mode: "hold" });
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const single = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    book(["ethereum", EVM_TO]);
    const s = await makeStrategy(rig, eth.id, single.id, { destination: { mode: "forward", address: EVM_TO } });
    expect(s.destination).toEqual({ mode: "forward", address: EVM_TO, delivery: "forward" });
    expect(laneViews(rig.app.store, rig.app.store.getStrategy(s.id)!)).toEqual([]);
    // No `family` key appears, so the fingerprint of a strategy saved before families is the one it always had.
    expect(Object.keys(rig.app.store.getStrategy(s.id)!.destination)).toEqual(["mode", "address", "delivery"]);
  });

  it("compares destinations by what they send where", () => {
    const a = { mode: "forward", address: EVM_TO, delivery: "forward", family: { solana: SOL_TO } } as const;
    expect(sameDestination("ethereum", a, { ...a, address: EVM_TO.toUpperCase().replace("0X", "0x") })).toBe(true);
    expect(sameDestination("ethereum", a, { ...a, family: { solana: `${SOL_TO.slice(0, -1)}x` } })).toBe(false);
    expect(sameDestination("ethereum", a, { mode: "forward", address: EVM_TO, delivery: "forward" })).toBe(false);
    expect(sameDestination("ethereum", a, { ...a, delivery: "direct_or_defer" })).toBe(false);
    expect(sameDestination("ethereum", { mode: "hold" }, { mode: "hold" })).toBe(true);
    expect(sameDestination("ethereum", { mode: "hold" }, a)).toBe(false);
  });
});

describe("which address a destination names for a chain", () => {
  const d = { mode: "forward", address: EVM_TO, delivery: "forward", family: { solana: SOL_TO } } as const;

  it("is `address` on the strategy's own family and the family's entry on another", () => {
    expect(destinationOn(d, "ethereum", "ethereum")).toBe(EVM_TO);
    expect(destinationOn(d, "ethereum", "bsc")).toBe(EVM_TO);
    expect(destinationOn(d, "ethereum", "solana")).toBe(SOL_TO);
    // A strategy on Solana: its own address is `address`, the EVM chains read the family entry.
    const home = { mode: "forward", address: SOL_TO, delivery: "forward", family: { evm: EVM_TO } } as const;
    expect([destinationOn(home, "solana", "solana"), destinationOn(home, "solana", "ethereum"), destinationOn(home, "solana", "bsc")]).toEqual([
      SOL_TO,
      EVM_TO,
      EVM_TO,
    ]);
  });

  it("is none for a family with no address, for hold, and for the simulator", () => {
    expect(destinationOn({ mode: "forward", address: EVM_TO, delivery: "forward" }, "ethereum", "solana")).toBeNull();
    expect(destinationOn({ mode: "hold" }, "ethereum", "ethereum")).toBeNull();
    expect(addressFamily("mock")).toBeNull();
    expect([addressFamily("ethereum"), addressFamily("bsc"), addressFamily("solana")]).toEqual(["evm", "evm", "solana"]);
  });

  it("lists every address a destination forwards to", () => {
    expect(destinationAddresses(d)).toEqual([EVM_TO, SOL_TO]);
    expect(destinationAddresses({ mode: "forward", address: EVM_TO, delivery: "forward" })).toEqual([EVM_TO]);
    expect(destinationAddresses({ mode: "hold" })).toEqual([]);
  });
});
