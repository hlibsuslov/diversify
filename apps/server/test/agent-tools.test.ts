import type { StrategyReadiness } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../../mcp/src/client.ts";
import { createToolContext, createTools } from "../../mcp/src/tools.ts";
import { planDeposit } from "../src/engine/planner.ts";
import { bootLanes, deriveWallet, depositOf, makeBasket, makeStrategy, seedToken, stable, stubLaneChains, withSeed, type LaneRig } from "./lanes/rig.ts";

/** The tools against this server itself, with nothing between them invented by a test. */

const ETH_TOKEN = `0x${"1".repeat(40)}`;
const SOL_TOKEN = "So11111111111111111111111111111111111111112";

let rig: LaneRig;
let key: string;
beforeEach(async () => {
  rig = await bootLanes();
  seedToken(rig.app, "ethereum", ETH_TOKEN, "ETHT");
  seedToken(rig.app, "solana", SOL_TOKEN, "SOLT", 6);
  await withSeed(rig);
  key = (await rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "agent", scope: "admin" })).body.secret;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rig.close();
});

/** fetch, straight into the server. */
const wire = (async (input: URL, init: { method: "GET"; headers: Record<string, string>; body?: string }) => {
  const res = await rig.server.inject({
    method: init.method,
    url: input.pathname + input.search,
    headers: init.headers,
    ...(init.body === undefined ? {} : { payload: init.body }),
  });
  return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
}) as unknown as typeof fetch;
const ENGINE = "http://localhost:8787";

async function callTool(name: string, args: Record<string, unknown>) {
  const tool = createTools().find((t) => t.name === name);
  if (!tool) throw new Error(`no tool ${name}`);
  const result = await tool.call(args, createToolContext(createClient({ baseUrl: ENGINE, apiKey: key }, wire)));
  const text = result.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  if (result.isError) throw new Error(text);
  return { text, data: result.structuredContent as Record<string, unknown> };
}

describe("get_strategy_readiness of a strategy with lanes", () => {
  it("gives the money of every lane by itself, in that lane's coin", async () => {
    const eth = await deriveWallet(rig, "ethereum");
    const basket = await makeBasket(rig, "ethereum", [
      { token: ETH_TOKEN, weightBps: 6_000 },
      { token: SOL_TOKEN, weightBps: 4_000, chain: "solana" },
    ]);
    const strategy = await makeStrategy(rig, eth.id, basket.id, { laneTransfers: false });
    const solId = strategy.lanes.find((l) => l.chain === "solana")!.walletId;
    stubLaneChains(rig.app);
    for (const chain of ["ethereum", "solana"] as const) seedToken(rig.app, chain, stable(chain, "USDC"), "USDC", 6);
    // A stablecoin on each chain comes in as a deposit. The chain's own coin, by the same name everywhere, gets into a pot only by hand.
    const held = [
      ["ethereum", eth.id, stable("ethereum", "USDC"), 6n * 10n ** 6n],
      ["ethereum", eth.id, "native", 10n ** 16n],
      ["solana", solId, stable("solana", "USDC"), 4n * 10n ** 6n],
      ["solana", solId, "native", 2n * 10n ** 9n],
    ] as const;
    for (const [, id, asset, amount] of held) {
      const wallet = rig.app.store.getWallet(id)!;
      const deposit = depositOf(rig.app, wallet, asset, amount);
      if (asset !== "native") expect(planDeposit(rig.app.store, wallet, deposit)).toBe(1);
      else rig.app.store.addCredit({ strategyId: strategy.id, walletId: id, depositId: deposit.id, asset, amount: amount.toString(), simulated: false });
    }

    const { text, data } = await callTool("get_strategy_readiness", { strategyId: strategy.id });
    const readiness = data.readiness as StrategyReadiness;
    expect(readiness.funds).toEqual(held.map(([chain, , asset, amount]) => ({ chain, asset, available: amount.toString(), reserved: "0" })));
    expect(readiness.assets.map((a) => [a.token, a.chain])).toEqual([
      [ETH_TOKEN, "ethereum"],
      [SOL_TOKEN, "solana"],
    ]);
    expect(text).toMatch(/ethereum 0x\w+: available 6 «?USDC/);
    expect(text).toMatch(/solana \w+: available 4 «?USDC/);
    expect(text).toMatch(/ethereum native: available 0\.01 «?ETH/);
    expect(text).toMatch(/solana native: available 2 «?SOL/);
  });
});
