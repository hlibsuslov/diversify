import { describe, expect, it } from "vitest";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, textOf, tool } from "./helpers.ts";

const now = "2026-12-14T12:00:00.000Z";
const option = (over: Record<string, unknown>) => ({
  kind: "local_buy",
  label: "Buy NVDAx on Ethereum",
  feasible: true,
  executable: true,
  blockers: [],
  token: { chain: "ethereum", address: "0x1", symbol: "NVDAx", provider: "xstocks" },
  chain: "ethereum",
  costs: [{ code: "price_impact", label: "Price impact", usd: 1.5 }],
  totalCostUsd: 1.5,
  totalCostPct: 1.5,
  timeSec: { min: 15, max: 180 },
  operations: 2,
  steps: ["swap"],
  risks: [],
  needs: [],
  ...over,
});
const preview = {
  generatedAt: now,
  sourceChain: "ethereum",
  amountUsd: 100,
  speed: "standard",
  settings: { enabled: false, maxBridgeFeePct: 0.5, minGainPct: 1 },
  target: { underlying: "NVDA", representations: [{ chain: "ethereum", address: "0x1", symbol: "NVDAx", provider: "xstocks", halted: false }] },
  freeStableUsd: null,
  options: [
    option({}),
    option({
      kind: "bridge_then_buy",
      label: "Bridge USDC to Solana, then buy NVDAx",
      executable: false,
      blockers: ["Not executable yet: the Solana destination leg of CCTP is plan-only here"],
      risks: ["Two transactions on two chains, never atomic"],
    }),
    option({ kind: "accumulate", label: "Wait", totalCostUsd: 0, totalCostPct: 0, timeSec: null, operations: 0 }),
  ],
  recommended: { kind: "local_buy", reason: "Local first: the purchase on the chain the money is on" },
  notes: ["Preview only: nothing was sent, signed or approved."],
};

describe("preview_cross_chain_route", () => {
  it("posts the target as asked, reads only, and says what can't run and why", async () => {
    const { api, calls } = fakeApi({ "POST /api/crosschain/preview": { body: preview } });
    const res = await tool("preview_cross_chain_route").call(
      { sourceChain: "ethereum", amountUsd: 100, underlying: "NVDA", speed: "standard" },
      createToolContext(api),
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "POST", body: { sourceChain: "ethereum", amountUsd: 100, target: { underlying: "NVDA" }, speed: "standard" } });
    const text = textOf(res);
    expect(text).toContain("Preview only: nothing was sent");
    expect(text).toContain("Cross-chain execution is OFF");
    expect(text).toContain("can't run now");
    expect(text).toContain("Not executable yet");
    expect(text).toContain("Recommended: local_buy");
    expect(res.isError).toBeFalsy();
  });

  it("names a token by chain and address", async () => {
    const { api, calls } = fakeApi({ "POST /api/crosschain/preview": { body: preview } });
    await tool("preview_cross_chain_route").call(
      { sourceChain: "ethereum", amountUsd: 50, chain: "solana", token: "Abc", walletId: "w1" },
      createToolContext(api),
    );
    expect(calls[0]!.body).toEqual({ sourceChain: "ethereum", amountUsd: 50, target: { chain: "solana", token: "Abc" }, walletId: "w1" });
  });

  it("is a read-only tool: it can only ask the server for a comparison", () => {
    const t = tool("preview_cross_chain_route");
    expect(t.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect(t.description).toMatch(/Nothing is sent, signed or approved/);
  });

  it("carries the server's refusal to the agent", async () => {
    const { api } = fakeApi({
      "POST /api/crosschain/preview": {
        status: 400,
        body: { error: "not_in_catalog", message: "0x1 is not in the catalog of Ethereum", nextAction: "Find it with search_tokens." },
      },
    });
    const res = await tool("preview_cross_chain_route").call(
      { sourceChain: "ethereum", amountUsd: 5, chain: "ethereum", token: "0x1" },
      createToolContext(api),
    );
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("not in the catalog");
  });
});
