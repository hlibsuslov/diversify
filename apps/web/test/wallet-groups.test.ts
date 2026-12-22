import type { Strategy, Wallet } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { groupWallets, usesWallet } from "../src/features/wallets/wallet-groups.ts";

const wallet = (id: string, chain: Wallet["chain"], over: Partial<Wallet> = {}): Wallet => ({
  id,
  chain,
  address: chain === "solana" ? "So1ana1111111111111111111111111111111111111" : "0x0000000000000000000000000000000000000001",
  label: id,
  role: "deposit",
  hasKey: true,
  keySource: "seed",
  vault: null,
  derivationPath: "m/44'/60'/0'/0/1",
  enabled: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  ...over,
});
const strategy = (id: string, walletId: string, lanes: Strategy["lanes"] = []) => ({ id, name: id, walletId, lanes }) as Strategy;

describe("groupWallets", () => {
  // A basket on Ethereum, BNB Smart Chain and Solana: the strategy takes deposits on Ethereum and has a wallet on each other chain.
  const eth = wallet("eth", "ethereum");
  const bsc = wallet("bsc", "bsc");
  const sol = wallet("sol", "solana", { derivationPath: "m/44'/501'/1'/0'" });
  const spare = wallet("spare", "ethereum", { derivationPath: "m/44'/60'/0'/0/2" });
  const multi = strategy("Multi", "eth", [
    { chain: "ethereum", walletId: "eth", address: eth.address },
    { chain: "bsc", walletId: "bsc", address: bsc.address },
    { chain: "solana", walletId: "sol", address: sol.address },
  ]);

  it("puts every lane wallet of a strategy under it, none in Unassigned", () => {
    const groups = groupWallets([eth, bsc, sol, spare], [multi]);
    expect(groups.unassigned.map((w) => w.id)).toEqual(["spare"]);
    expect(groups.strategies.map((g) => g.wallet.id)).toEqual(["eth", "bsc", "sol"]);
  });

  it("names the strategy a lane wallet belongs to as a lane, not as a strategy that takes its deposits there", () => {
    const byId = new Map(groupWallets([eth, bsc, sol], [multi]).strategies.map((g) => [g.wallet.id, g]));
    expect(byId.get("eth")).toMatchObject({ strategies: [multi], lanes: [] });
    expect(byId.get("bsc")).toMatchObject({ strategies: [], lanes: [multi] });
    expect(byId.get("sol")).toMatchObject({ strategies: [], lanes: [multi] });
  });

  it("a wallet that takes one strategy's deposits and is another's lane lists both", () => {
    const shared = strategy("Shared", "eth");
    const onBsc = strategy("OnBsc", "bsc");
    const groups = groupWallets([eth, bsc, sol], [multi, onBsc, shared]);
    const bscGroup = groups.strategies.find((g) => g.wallet.id === "bsc");
    expect(bscGroup).toMatchObject({ strategies: [onBsc], lanes: [multi] });
    expect(groups.strategies.find((g) => g.wallet.id === "eth")).toMatchObject({ strategies: [multi, shared], lanes: [] });
  });

  it("a closed strategy's wallets, its lanes too, are listed as its own, never as unassigned", () => {
    const closed = { ...multi, lifecycle: "archived" } as Strategy;
    const groups = groupWallets([eth, bsc, sol, spare], [], [closed]);
    expect(groups.unassigned.map((w) => w.id)).toEqual(["spare"]);
    expect(groups.strategies).toEqual([]);
    expect(groups.closed.map((g) => g.wallet.id)).toEqual(["eth", "bsc", "sol"]);
    expect(groups.closed.find((g) => g.wallet.id === "bsc")).toMatchObject({ strategies: [], lanes: [closed] });
  });

  it("a wallet the pool has back is Free, not its closed strategy's", () => {
    const free = { ...eth, use: { state: "free" as const, strategies: [], before: [] } };
    const groups = groupWallets([free], [], [strategy("Old", "eth")]);
    expect(groups.free).toEqual([free]);
    expect(groups.closed).toEqual([]);
  });

  it("a wallet an open strategy uses stays under it, whatever closed strategies also used it", () => {
    const closed = strategy("Old", "eth");
    const groups = groupWallets([eth], [multi], [closed]);
    expect(groups.strategies.map((g) => g.wallet.id)).toEqual(["eth"]);
    expect(groups.closed).toEqual([]);
  });

  it("a keyless wallet no strategy uses is watch-only; one a strategy uses is that strategy's", () => {
    const watch = wallet("watch", "bsc", { keySource: "watch", hasKey: false });
    expect(groupWallets([watch], []).watch.map((w) => w.id)).toEqual(["watch"]);
    const onWatch = strategy("OnWatch", "watch");
    expect(groupWallets([watch], [onWatch]).strategies).toMatchObject([{ wallet: { id: "watch" }, strategies: [onWatch], lanes: [] }]);
  });

  it("usesWallet: a strategy uses its deposit wallet and every lane wallet, nothing else", () => {
    expect(["eth", "bsc", "sol", "spare"].map((id) => usesWallet(multi, id))).toEqual([true, true, true, false]);
    expect(usesWallet(strategy("Plain", "spare"), "spare")).toBe(true);
  });
});
