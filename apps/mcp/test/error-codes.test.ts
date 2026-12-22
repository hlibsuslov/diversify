import { describe, expect, it } from "vitest";
import { executionsText } from "../src/format.ts";

const lookup = () => ({ symbol: "TOK", decimals: 6 });

const failed = {
  id: "e1",
  kind: "auto_buy",
  mode: "live",
  status: "skipped",
  chain: "solana",
  walletId: "w1",
  depositId: null,
  strategyId: "s1",
  batchId: "b",
  parentId: null,
  assetIn: "native",
  assetOut: "Mint111",
  amountIn: "1000000000",
  expectedOut: null,
  minOut: null,
  actualOut: null,
  toAddress: null,
  dex: null,
  route: null,
  priceImpactBps: null,
  usdValue: 10,
  txHash: null,
  feeNative: null,
  feeUsd: 0,
  error: "Deferred: no route: Jupiter quote failed (HTTP 400): No routes found; returned to the pot",
  dvfCode: "DVF-BUY-001",
  attempts: 1,
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
};

describe("error codes in the agent's view", () => {
  it("an execution's error carries its public code, then the RPC code when there is one", () => {
    expect(executionsText([failed as never], 1, lookup)).toContain("| error No route for this token (DVF-BUY-001): «Deferred: no route");
    const rpc = { ...failed, error: "Waiting for the network: rate limited", dvfCode: "DVF-RPC-001", errorCode: "RPC_RATE_LIMITED" };
    expect(executionsText([rpc as never], 1, lookup)).toContain("| error Network node is busy (DVF-RPC-001) RPC_RATE_LIMITED: «Waiting");
  });
});
