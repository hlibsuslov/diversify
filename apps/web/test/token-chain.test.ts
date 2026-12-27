import type { Basket } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { tokenChain } from "@/features/strategies/basket-mix";

const basket = {
  chain: "solana",
  items: [
    { token: "SoLToken", weightBps: 6000 },
    { token: "0xgold", weightBps: 4000, chain: "ethereum" },
  ],
} as Basket;

describe("tokenChain", () => {
  it("is the chain the basket buys the token on", () => {
    expect(tokenChain({ chain: "solana" }, basket, "0xgold")).toBe("ethereum");
    expect(tokenChain({ chain: "solana" }, basket, "SoLToken")).toBe("solana");
  });
  it("is the strategy's own chain for a token the basket doesn't hold", () => {
    expect(tokenChain({ chain: "bsc" }, basket, "0xother")).toBe("bsc");
    expect(tokenChain({ chain: "bsc" }, undefined, "0xgold")).toBe("bsc");
  });
});
