import { describe, expect, it } from "vitest";
import type { Deposit } from "@diversify/shared";
import { depositLine } from "../src/features/live/toast-model.ts";
import { tNow } from "../src/lib/i18n/index.ts";

const deposit: Deposit = {
  id: "d1",
  chain: "bsc",
  walletId: "w1",
  txHash: "0x1",
  logIndex: 0,
  asset: "0x55d398326f99059ff775485246999027b3197955",
  symbol: "USDT",
  decimals: 18,
  amount: "5000000000000000000",
  fromAddress: null,
  blockNumber: "1",
  status: "confirmed",
  usdValue: 5,
  simulated: false,
  detectedAt: "2026-12-22T09:00:00.000Z",
};

describe("a deposit's pop-up line", () => {
  it("says the amount in the coin", () => {
    expect(depositLine(deposit, tNow)).toBe("5 USDT on BNB Smart Chain");
  });

  it("never prints base units when the decimals are unknown", () => {
    const line = depositLine({ ...deposit, symbol: null, decimals: null }, tNow);
    expect(line).not.toContain("5000000000000000000");
    expect(line).toBe("A deposit of an unknown token on BNB Smart Chain");
  });
});
