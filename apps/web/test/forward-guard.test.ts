/** Where a strategy may send purchases: only to an address saved for its own chain, never one picked on another chain. */
import { describe, expect, it } from "vitest";
import { forwardAllowed, forwardOnChain } from "../src/features/strategies/forward-guard.ts";

const COLD = "0x5ad3b8e1c72f94a06db3e5c1f8a790d24b6c3e1f";
const SOL = "4Nd1mYQq7qkL3vTn8WcJ6pXeA2sRzHuB9fKtGoDyVa5E";
const book = [
  { chain: "ethereum", address: COLD },
  { chain: "solana", address: SOL },
] as const;

describe("forward address guard", () => {
  it("allows an address saved for the strategy's chain", () => {
    expect(forwardAllowed(COLD, "ethereum", book)).toBe(true);
    expect(forwardAllowed(` ${SOL} `, "solana", book)).toBe(true);
  });

  it("refuses an address saved for another chain, an unknown one, or any while the chain is unknown", () => {
    expect(forwardAllowed(COLD, "bsc", book)).toBe(false);
    expect(forwardAllowed(SOL, "ethereum", book)).toBe(false);
    expect(forwardAllowed("0x0000000000000000000000000000000000000001", "ethereum", book)).toBe(false);
    expect(forwardAllowed(COLD, undefined, book)).toBe(false);
    expect(forwardAllowed("", "ethereum", book)).toBe(false);
    // base58 is case-sensitive: a different case is a different address.
    expect(forwardAllowed(SOL.toLowerCase(), "solana", book)).toBe(false);
  });

  it("keeps the strategy's own saved address on its own chain only", () => {
    const legacy = "0x1111111111111111111111111111111111111111";
    expect(forwardAllowed(legacy, "ethereum", book, { address: legacy, chain: "ethereum" })).toBe(true);
    expect(forwardAllowed(legacy, "bsc", book, { address: legacy, chain: "ethereum" })).toBe(false);
    expect(forwardAllowed(legacy, "ethereum", book, { address: legacy, chain: undefined })).toBe(false);
  });

  it("drops the picked address once the strategy's chain is not the one it was picked on", () => {
    expect(forwardOnChain(COLD, "ethereum", "ethereum")).toBe(COLD);
    expect(forwardOnChain(COLD, "sepolia", "ethereum")).toBe("");
    expect(forwardOnChain(COLD, "ethereum", undefined)).toBe("");
    expect(forwardOnChain("", "sepolia", "ethereum")).toBe("");
  });
});
