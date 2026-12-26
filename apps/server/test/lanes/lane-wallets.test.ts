import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { derivationPath } from "../../src/vault/hd.ts";
import { bootLanes, deriveWallet, makeBasket, makeStrategy, seedToken, strategyBody, withSeed, type LaneRig } from "./rig.ts";

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const BSC_TOKEN = `0x${"2".repeat(40)}`;
const SOL_TOKEN = "So11111111111111111111111111111111111111112";

let rig: LaneRig;
beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
  seedToken(rig.app, "solana", SOL_TOKEN, "SOLT", 9);
});
afterEach(() => rig.close());

const walletsOn = (chain: string) => rig.app.store.listWallets().filter((w) => w.chain === chain);

describe("a strategy with a basket on Ethereum and BNB Smart Chain", () => {
  it("gets a wallet on each chain, with the same address and account, from the same recovery phrase", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);

    expect(s.lanes.map((l) => l.chain)).toEqual(["ethereum", "bsc"]);
    expect(s.lanes[0]).toMatchObject({ walletId: eth.id, address: eth.address });
    const bsc = walletsOn("bsc");
    expect(bsc).toHaveLength(1);
    expect(s.lanes[1]).toMatchObject({ walletId: bsc[0]?.id, address: eth.address });
    // A wallet like any the vault derives: in the vault's list of derived wallets, with the path and account of the first.
    const ethRow = rig.app.store.getWallet(eth.id);
    expect(bsc[0]).toMatchObject({ role: "deposit", keySource: "seed", hdIndex: ethRow?.hdIndex, derivationPath: ethRow?.derivationPath, enabled: true });
    expect(bsc[0]?.derivationPath).toBe(derivationPath("evm", ethRow?.hdIndex ?? -1));
    expect(bsc[0]?.hasKey).toBe(true);
    expect(rig.app.store.lanesOf(rig.app.store.getStrategy(s.id)!)).toEqual([
      { chain: "ethereum", walletId: eth.id },
      { chain: "bsc", walletId: bsc[0]?.id },
    ]);
  });

  it("is saved again without making wallets again, and an edit of the basket that adds nothing changes nothing", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const before = rig.app.store.listWallets().length;
    expect((await rig.call("PUT", `/api/strategies/${s.id}`, strategyBody(eth.id, basket.id, { name: "Renamed" }))).status).toBe(200);
    const edit = {
      name: basket.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 5_000 },
        { token: BSC_TOKEN, weightBps: 5_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, edit)).status).toBe(200);
    expect(rig.app.store.listWallets()).toHaveLength(before);
    expect(rig.app.store.lanesOf(rig.app.store.getStrategy(s.id)!)).toHaveLength(2);
  });

  it("uses the wallet that already has that address on the other chain", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const bsc = await deriveWallet(rig, "bsc", "Already there");
    // The vault hands out account 1 on each chain: the same address.
    expect(bsc.address).toBe(eth.address);
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    expect(walletsOn("bsc")).toHaveLength(1);
    expect(s.lanes[1]?.walletId).toBe(bsc.id);
  });

  it("never takes the wallet of another strategy that has that address on the other chain", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const bsc = await deriveWallet(rig, "bsc", "Another strategy's");
    expect(bsc.address).toBe(eth.address);
    const bscBasket = await makeBasket(rig, "bsc", [{ token: BSC_TOKEN, weightBps: 10_000 }]);
    const other = await makeStrategy(rig, bsc.id, bscBasket.id);
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const lane = s.lanes[1]!;
    expect(lane.chain).toBe("bsc");
    expect(lane.walletId).not.toBe(bsc.id);
    expect(lane.address).not.toBe(bsc.address);
    // One deposit on that address feeds one strategy only.
    expect(rig.app.store.strategiesOnWallet(bsc.id).map((x) => x.id)).toEqual([other.id]);
  });

  it("gets its lanes when a basket it already uses gets a token on another chain, and not before", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    expect(s.lanes).toEqual([]);
    expect(walletsOn("bsc")).toHaveLength(0);

    const edit = {
      name: basket.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 7_000 },
        { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, edit)).status).toBe(200);
    expect(rig.app.store.lanesOf(rig.app.store.getStrategy(s.id)!).map((l) => l.chain)).toEqual(["ethereum", "bsc"]);
    expect(walletsOn("bsc")).toHaveLength(1);
  });

  it("takes a Solana lane on the primary's account when its address is free", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 5_000 },
      { token: SOL_TOKEN, weightBps: 5_000, chain: "solana" },
    ]);
    const first = await makeStrategy(rig, eth.id, basket.id);
    const sol = walletsOn("solana");
    expect(sol).toHaveLength(1);
    expect(sol[0]).toMatchObject({ keySource: "seed", hdIndex: rig.app.store.getWallet(eth.id)?.hdIndex });
    expect(sol[0]?.derivationPath).toMatch(/^m\/44'\/501'\/\d+'\/0'$/);
    expect(first.lanes[1]?.walletId).toBe(sol[0]?.id);
  });

  it("takes a free Solana wallet of the pool before making one, and a new account when another strategy has the primary's", async () => {
    await withSeed(rig);
    const [eth1, eth2] = [await deriveWallet(rig, "ethereum"), await deriveWallet(rig, "ethereum")];
    const free = await deriveWallet(rig, "solana", "Free");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 5_000 },
      { token: SOL_TOKEN, weightBps: 5_000, chain: "solana" },
    ]);
    // Account 2 is asked for first, but account 1 is free: no wallet is made.
    const first = await makeStrategy(rig, eth2.id, basket.id);
    expect(first.lanes[1]?.walletId).toBe(free.id);
    const second = await makeStrategy(rig, eth1.id, basket.id);
    const made = walletsOn("solana").find((w) => w.id !== free.id);
    expect(second.lanes[1]?.walletId).toBe(made?.id);
    expect(made?.hdIndex).toBe(2);
  });
});

describe("the wallet pool of a strategy on several chains", () => {
  it("one account for every chain when it can, given back whole when the strategy is archived", async () => {
    await withSeed(rig);
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 4_000 },
      { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      { token: SOL_TOKEN, weightBps: 3_000, chain: "solana" },
    ]);
    const solana = await makeBasket(rig, "solana", [{ token: SOL_TOKEN, weightBps: 10_000 }]);
    const auto = (basketId: string) => makeStrategy(rig, undefined as never, basketId);
    const indexes = (s: { walletId: string; lanes: { walletId: string }[] }) =>
      (s.lanes.length > 0 ? s.lanes : [s]).map((l) => rig.app.store.getWallet(l.walletId)?.hdIndex);
    const a = await auto(basket.id);
    expect(indexes(a)).toEqual([1, 1, 1]);
    const b = await auto(basket.id);
    expect(indexes(b)).toEqual([2, 2, 2]);
    rig.app.store.setStrategyLifecycle(a.id, "archived");
    rig.app.store.setStrategyLifecycle(b.id, "archived");
    // One chain only: the lowest there. The next on all three chains takes the account that is free on each.
    expect(indexes(await auto(solana.id))).toEqual([1]);
    expect(indexes(await auto(basket.id))).toEqual([2, 2, 2]);
    // No account is free on all: the lowest free per chain, and only what is missing is made.
    expect(indexes(await auto(basket.id))).toEqual([1, 1, 3]);
    expect(rig.app.store.listWallets()).toHaveLength(7);
  });
});

describe("a strategy that can't have a wallet on every chain of its basket", () => {
  const multi = () =>
    makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);

  it("is refused with the vault locked, and nothing is saved", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await multi();
    expect((await rig.call("POST", "/api/vault/lock")).status).toBe(200);
    const res = await rig.call<{ error: string; message: string }>("POST", "/api/strategies", strategyBody(eth.id, basket.id));
    expect(res.status).toBe(423);
    expect(res.body.error).toBe("vault_locked");
    expect(rig.app.store.listStrategies()).toHaveLength(0);
    expect(walletsOn("bsc")).toHaveLength(0);
  });

  it("is refused when a basket in use gets a new chain with the vault locked, and the basket stays as it was", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    await makeStrategy(rig, eth.id, basket.id);
    expect((await rig.call("POST", "/api/vault/lock")).status).toBe(200);
    const edit = {
      name: basket.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 7_000 },
        { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      ],
    };
    const res = await rig.call("PUT", `/api/baskets/${basket.id}`, edit);
    expect(res.status).toBe(423);
    expect(rig.app.store.getBasket(basket.id)?.items).toHaveLength(1);
  });

  it("isn't asked of a strategy that is archived: a basket only it uses can still be edited with the vault locked", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    rig.app.store.setStrategyLifecycle(s.id, "archived");
    expect((await rig.call("POST", "/api/vault/lock")).status).toBe(200);
    const edit = {
      name: basket.name,
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 7_000 },
        { token: BSC_TOKEN, weightBps: 3_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${basket.id}`, edit)).status).toBe(200);
    expect(rig.app.store.getBasket(basket.id)?.items).toHaveLength(2);
    expect(rig.app.store.lanesOf(rig.app.store.getStrategy(s.id)!)).toEqual([]);
    expect(walletsOn("bsc")).toHaveLength(0);
  });

  it("is refused on a wallet whose key isn't derived from the phrase", async () => {
    await withSeed(rig);
    const generated = await rig.call<{ id: string }>("POST", "/api/wallets", { mode: "generate", chain: "ethereum", label: "Loose", role: "deposit" });
    const basket = await multi();
    const res = await rig.call<{ error: string }>("POST", "/api/strategies", strategyBody(generated.body.id, basket.id));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_seed_wallet");
    expect(rig.app.store.listStrategies()).toHaveLength(0);
  });

  it("is refused when the chain of an item is not enabled on this server", async () => {
    await rig.close();
    rig = await bootLanes("mock,ethereum");
    seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
    seedToken(rig.app, "bsc", BSC_TOKEN, "BSCT");
    const res = await rig.call<{ error: string }>("POST", "/api/baskets", {
      name: "Mix",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 6_000 },
        { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
      ],
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("chain_disabled");
  });
});

describe("the wallet of a lane", () => {
  it("can't be deleted while a strategy runs a lane on it, and no wallet is lost", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const bscWallet = s.lanes[1]?.walletId ?? "";
    const res = await rig.call<{ error: string; about?: unknown }>("DELETE", `/api/wallets/${bscWallet}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("wallet_used");
    expect(res.body.about).toEqual({ strategies: [{ id: s.id, name: s.name }] });
    expect(rig.app.store.getWallet(bscWallet)).not.toBeNull();
  });

  it("is also a deposit address the strategy answers to", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const bscWallet = s.lanes[1]?.walletId ?? "";
    expect(rig.app.store.strategiesOnWallet(bscWallet).map((x) => x.id)).toEqual([s.id]);
    expect(rig.app.store.enabledStrategiesForWallet(bscWallet).map((x) => x.id)).toEqual([s.id]);
    expect(rig.app.store.strategiesOnWallet(eth.id).map((x) => x.id)).toEqual([s.id]);
  });
});

describe("a wallet that is a lane of another strategy", () => {
  /** A strategy on Ethereum and BNB Smart Chain, and a deposit wallet of the same recovery phrase on each chain that is not its own. */
  async function lanes() {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const bscWallet = s.lanes[1]?.walletId ?? "";
    const single = await makeBasket(rig, "bsc", [{ token: BSC_TOKEN, weightBps: 10_000 }], "BNB only");
    return { eth, basket, s, bscWallet, single };
  }

  it("is refused to a new strategy: one deposit there would credit both", async () => {
    const { bscWallet, single } = await lanes();
    const taken = await rig.call<{ error: string; message: string }>("POST", "/api/strategies", strategyBody(bscWallet, single.id));
    expect(taken.status).toBe(409);
    expect(taken.body.error).toBe("lane_wallet_taken");
    expect(taken.body.message).toMatch(/chain of the strategy 'Lanes'/);
    expect(rig.app.store.strategiesOnWallet(bscWallet)).toHaveLength(1);
  });

  it("is refused to a strategy that is moved onto it, and so is the primary wallet of a strategy with lanes", async () => {
    const { eth, bscWallet, single } = await lanes();
    const other = await makeStrategy(rig, (await deriveWallet(rig, "bsc", "Other")).id, single.id, { name: "Other" });
    const moved = await rig.call<{ error: string }>("PUT", `/api/strategies/${other.id}`, strategyBody(bscWallet, single.id, { name: "Other" }));
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe("lane_wallet_taken");
    const onPrimary = await rig.call<{ error: string }>("POST", "/api/strategies", strategyBody(eth.id, single.id));
    expect(onPrimary.status).toBe(409);
    expect(onPrimary.body.error).toBe("lane_wallet_taken");
  });

  it("is still the strategy's own: saving it again and a strategy on one chain sharing a plain wallet are untouched", async () => {
    const { eth, basket, s } = await lanes();
    expect((await rig.call("PUT", `/api/strategies/${s.id}`, strategyBody(eth.id, basket.id, { name: "Renamed" }))).status).toBe(200);
    const plain = await deriveWallet(rig, "bsc", "Plain");
    const single = await makeBasket(rig, "bsc", [{ token: BSC_TOKEN, weightBps: 10_000 }], "Plain basket");
    await makeStrategy(rig, plain.id, single.id, { name: "First", percentBps: 5_000 });
    await makeStrategy(rig, plain.id, single.id, { name: "Second", percentBps: 5_000 });
    expect(rig.app.store.strategiesOnWallet(plain.id)).toHaveLength(2);
  });

  // Whether a shared wallet may get lanes at all is an open question for the owner (docs/design/wallet-model.md, "A shared wallet and
  // lanes disagree"). Until then the other strategy on it stays editable, and its share stays within what the deposits hold.
  it("a shared wallet that later gets lanes: the other strategy on it can still be edited and paused, and not take more than is left", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const one = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }], "One");
    const two = await makeBasket(rig, "ethereum", [{ token: ETH_TOKEN, weightBps: 10_000 }], "Two");
    await makeStrategy(rig, eth.id, one.id, { name: "First", percentBps: 5_000 });
    const second = await makeStrategy(rig, eth.id, two.id, { name: "Second", percentBps: 5_000 });
    const onTwoChains = {
      name: "One",
      chain: "ethereum",
      items: [
        { token: ETH_TOKEN, weightBps: 6_000 },
        { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
      ],
    };
    expect((await rig.call("PUT", `/api/baskets/${one.id}`, onTwoChains)).status).toBe(200);
    const save = (patch: Record<string, unknown>) =>
      rig.call<{ error?: string }>("PUT", `/api/strategies/${second.id}`, strategyBody(eth.id, two.id, { percentBps: 5_000, ...patch }));
    expect((await save({ name: "Renamed" })).status).toBe(200);
    expect((await save({ percentBps: 6_000 })).body.error).toBe("over_allocated");
    expect((await save({ percentBps: 2_000 })).status).toBe(200);
    expect((await save({ enabled: false })).status).toBe(200);
    // A third one is still refused there.
    expect((await rig.call<{ error?: string }>("POST", "/api/strategies", strategyBody(eth.id, two.id, { name: "Third" }))).body.error).toBe(
      "lane_wallet_taken",
    );
  });
});

describe("a strategy with lanes and its own wallet", () => {
  it("can't be moved to another address, and can't run on a vault contract's wallet", async () => {
    await withSeed(rig);
    const eth = await deriveWallet(rig, "ethereum");
    const other = await deriveWallet(rig, "ethereum", "Other");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: BSC_TOKEN, weightBps: 4_000, chain: "bsc" },
    ]);
    const s = await makeStrategy(rig, eth.id, basket.id);
    const moved = await rig.call<{ error: string }>("PUT", `/api/strategies/${s.id}`, strategyBody(other.id, basket.id));
    expect(moved.status).toBe(409);
    expect(moved.body.error).toBe("wallet_locked");

    // A wallet that is a vault contract has no recovery phrase behind it: no lanes.
    rig.app.store.insertWallet({
      id: "vault-w",
      chain: "ethereum",
      address: `0x${"5".repeat(40)}`,
      label: "Vault",
      role: "deposit",
      secret: null,
      keySource: "contract",
    });
    const onVault = await rig.call<{ error: string }>("POST", "/api/strategies", strategyBody("vault-w", basket.id));
    expect(onVault.status).toBe(409);
    expect(onVault.body.error).toBe("not_seed_wallet");
  });
});
