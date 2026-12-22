import { describe, expect, it } from "vitest";
import { executionsText, batchPreviewText, strategyLine } from "../src/format.ts";
import { createToolContext } from "../src/tools.ts";
import { strategyFixture, fakeApi, textOf, tool, walletFixture } from "./helpers.ts";

const COLD = "0x1111111111111111111111111111111111111111";
const lookup = () => ({ symbol: "TOK", decimals: 6 });

describe("delivery in the agent's view", () => {
  it("says how each policy delivers", () => {
    const line = (delivery: string) => strategyLine(strategyFixture({ destination: { mode: "forward", address: COLD, delivery } }) as never, []);
    expect(line("forward")).toContain("buys to the wallet, then forwards");
    expect(line("direct_or_defer")).toContain("pays it in the swap itself, waits in the pot where a route can't");
    expect(line("direct_or_forward")).toContain("buys then forwards where a route can't");
    expect(strategyLine(strategyFixture() as never, [])).toContain("holds in wallet");
  });

  it("create_strategy accepts the policy; leaving it out means the original behaviour", async () => {
    const { api, calls } = fakeApi({ "GET /api/wallets": { body: [walletFixture] }, "POST /api/strategies": { body: strategyFixture() } });
    const base = { name: "S", walletId: "w1", percentBps: 2500, allocation: { mode: "basket", basketId: "b1" } };
    await tool("create_strategy").call({ ...base, destination: { mode: "forward", address: COLD, delivery: "direct_or_forward" } }, createToolContext(api));
    await tool("create_strategy").call({ ...base, destination: { mode: "forward", address: COLD } }, createToolContext(api));
    expect(calls.filter((c) => c.method === "POST").map((c) => (c.body as { destination: unknown }).destination)).toEqual([
      { mode: "forward", address: COLD, delivery: "direct_or_forward" },
      { mode: "forward", address: COLD, delivery: "forward" },
    ]);
    const bad = await tool("create_strategy").call({ ...base, destination: { mode: "forward", address: COLD, delivery: "sometimes" } }, createToolContext(api));
    expect(bad.isError).toBe(true);
  });

  it("update_strategy sends the current destination and policy back unchanged, so the server accepts an agent's edit of other fields", async () => {
    const current = strategyFixture({ destination: { mode: "forward", address: COLD, delivery: "direct_or_defer" } });
    const { api, calls } = fakeApi({ "GET /api/strategies/s1": { body: current }, "PUT /api/strategies/s1": { body: current } });
    await tool("update_strategy").call({ strategyId: "s1", maxFeePct: 5 }, createToolContext(api));
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({
      maxFeePct: 5,
      destination: { mode: "forward", address: COLD, delivery: "direct_or_defer" },
    });
  });

  it("a basket across chain families has an address per family: create sends it, the line shows it, an edit of other fields sends it back", async () => {
    const SOL = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    const destination = { mode: "forward", address: COLD, delivery: "direct_or_defer", family: { solana: SOL } };
    const line = strategyLine(strategyFixture({ destination }) as never, []);
    expect(line).toContain("destination 0x1111...1111, Solana 9xQeWv...VFin");
    expect(strategyLine(strategyFixture({ destination: { mode: "forward", address: COLD, delivery: "forward" } }) as never, [])).toContain(
      "destination 0x1111...1111:",
    );

    const current = strategyFixture({ destination });
    const { api, calls } = fakeApi({
      "GET /api/wallets": { body: [walletFixture] },
      "POST /api/strategies": { body: current },
      "GET /api/strategies/s1": { body: current },
      "PUT /api/strategies/s1": { body: current },
    });
    const base = { name: "S", walletId: "w1", percentBps: 2500, allocation: { mode: "basket", basketId: "b1" } };
    await tool("create_strategy").call({ ...base, destination }, createToolContext(api));
    await tool("update_strategy").call({ strategyId: "s1", maxFeePct: 5 }, createToolContext(api));
    expect(calls.filter((c) => c.method === "POST" || c.method === "PUT").map((c) => (c.body as { destination: unknown }).destination)).toEqual([
      destination,
      destination,
    ]);
    const bad = await tool("create_strategy").call({ ...base, destination: { ...destination, family: { solana: 5 } } }, createToolContext(api));
    expect(bad.isError).toBe(true);
  });

  it("an execution shows a direct payment and never passes a minimum off as received", () => {
    const base = {
      id: "e1",
      kind: "auto_buy",
      mode: "live",
      status: "confirmed",
      chain: "ethereum",
      walletId: "w1",
      depositId: null,
      strategyId: "s1",
      batchId: "b",
      parentId: null,
      assetIn: "native",
      assetOut: COLD,
      amountIn: "1000000000000000000",
      expectedOut: "5000000",
      minOut: "4900000",
      actualOut: "4900000",
      toAddress: COLD,
      dex: "uniswap-v3",
      route: "x",
      priceImpactBps: 1,
      usdValue: 10,
      txHash: `0x${"ab".repeat(32)}`,
      feeNative: "1",
      feeUsd: 0.1,
      error: null,
      attempts: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const measured = executionsText([{ ...base, delivery: "direct", outMeasured: true } as never], 1, lookup);
    expect(measured).toContain("paid straight to 0x1111");
    expect(measured).not.toContain("not measured");
    const unproven = executionsText([{ ...base, delivery: "direct", outMeasured: false } as never], 1, lookup);
    expect(unproven).toContain("(guaranteed minimum, not measured)");
    expect(executionsText([{ ...base, delivery: "forward" } as never], 1, lookup)).not.toContain("paid straight");
    const kept = "Kept 0.0013 SOL on the wallet for network fees; it follows once the wallet has room";
    expect(executionsText([{ ...base, kind: "forward", assetOut: null, note: kept } as never], 1, lookup)).toContain(`| note: «${kept}»`);
  });

  it("a batch preview names the recipient, the plan and the cost of a forward", () => {
    const preview = {
      basketId: "b1",
      totalUsd: 10,
      feeEstimateUsd: 0.2,
      legs: [],
      delivery: {
        chain: "ethereum",
        source: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
        recipient: COLD,
        recipientLabel: "Ledger",
        policy: "direct_or_defer",
        plan: "direct",
        swapFeeUsd: 0.2,
        forwardFeeUsd: 0.15,
        transactions: 1,
      },
    };
    const text = batchPreviewText(preview as never, "ethereum", lookup);
    expect(text).toContain("the swap pays «Ledger» 0x1111");
    expect(text).toContain("1 transaction(s) planned");
    expect(text).toContain("no forward step (a separate transfer would add about $0.15)");
    const fwd = batchPreviewText({ ...preview, delivery: { ...preview.delivery, plan: "forward", policy: "forward" } } as never, "ethereum", lookup);
    expect(fwd).toContain("bought to the wallet, then forwarded to");
    expect(textOf({ content: [{ text }] })).toContain("Delivery on Ethereum");
  });
});
