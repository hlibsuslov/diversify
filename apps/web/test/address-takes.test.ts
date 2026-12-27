import { CHAIN_STABLES, NATIVE, type Strategy } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { laneAssets, takenAt } from "../src/features/wallets/address-takes";

const coin = (chain: "solana" | "bsc" | "ethereum", symbol: string) => CHAIN_STABLES[chain].find((s) => s.symbol === symbol)!.address;
const strategy = (s: Partial<Strategy>) =>
  ({ chain: "solana", walletId: "own", lanes: [], triggerAssets: [], ...s }) as Pick<Strategy, "chain" | "walletId" | "lanes" | "triggerAssets">;
const lane = (chain: "solana" | "bsc", walletId: string) => ({ chain, walletId, address: "x" }) as Strategy["lanes"][number];

describe("what may be sent to an address", () => {
  it("is what its strategies pay with, each once", () => {
    const usdc = coin("solana", "USDC");
    const list = [strategy({ triggerAssets: [usdc] }), strategy({ triggerAssets: [usdc, NATIVE] }), strategy({ walletId: "other", triggerAssets: ["*"] })];
    expect(takenAt({ id: "own", chain: "solana" }, list)).toEqual({ invested: true, assets: [usdc, NATIVE] });
  });
  it("is nothing where no strategy takes deposits", () => {
    expect(takenAt({ id: "spare", chain: "solana" }, [strategy({ triggerAssets: ["*"] })])).toEqual({ invested: false, assets: [] });
  });
  it("on a lane's wallet is the same stablecoin under that chain's address, and never the coin", () => {
    const s = strategy({ triggerAssets: [coin("solana", "USDC"), NATIVE], lanes: [lane("solana", "own"), lane("bsc", "far")] });
    expect(takenAt({ id: "far", chain: "bsc" }, [s])).toEqual({ invested: true, assets: [coin("bsc", "USDC")] });
    expect(takenAt({ id: "own", chain: "solana" }, [s]).assets).toEqual([coin("solana", "USDC")]);
    expect(laneAssets({ chain: "solana", triggerAssets: ["*"] }, "ethereum")).toEqual([coin("ethereum", "USDC"), coin("ethereum", "USDT")]);
  });
});
