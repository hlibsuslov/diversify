/** Home's deposit addresses: a strategy on several chains is one entry, not one row per wallet. */
import { describe, expect, it } from "vitest";
import type { Strategy, Wallet } from "@diversify/shared";
import { addressRows } from "../src/features/home/address-rows.ts";

const wallet = (id: string, chain: Wallet["chain"]) => ({ id, chain, role: "deposit", enabled: true }) as Wallet;
const strategy = (id: string, walletId: string, lanes: string[] = []) => ({ id, walletId, lanes: lanes.map((w) => ({ walletId: w })) }) as unknown as Strategy;

const wallets = [wallet("w_eth", "ethereum"), wallet("w_sol", "solana"), wallet("w_bsc", "bsc")];
const shape = (list: Strategy[]) =>
  addressRows(wallets, list).map((r) =>
    r.kind === "lanes" ? `${r.strategy.id}:${r.wallets.map((w) => w.id)}` : `${r.wallet.id}(${r.strategies.map((s) => s.id)})`,
  );

describe("addressRows", () => {
  it("one entry for a strategy with lanes, in place of its wallets", () => {
    expect(shape([strategy("two", "w_sol", ["w_sol", "w_bsc"])])).toEqual(["two:w_sol,w_bsc", "w_eth()"]);
  });

  it("a lane wallet another strategy uses keeps its own row for that one", () => {
    expect(shape([strategy("two", "w_sol", ["w_sol", "w_bsc"]), strategy("one", "w_bsc")])).toEqual(["w_bsc(one)", "two:w_sol,w_bsc", "w_eth()"]);
  });
});
