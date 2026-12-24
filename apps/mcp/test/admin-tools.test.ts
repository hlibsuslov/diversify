import { CHAIN_STABLES, defaultSources, Strategy } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { scheduleText } from "../src/format.ts";
import { createToolContext } from "../src/tools.ts";
import {
  USDC,
  WETH,
  basketFixture,
  executionFixture,
  fakeApi,
  noted,
  overviewFixture,
  strategyFixture,
  textOf,
  tokenFixture,
  tool,
  walletFixture,
} from "./helpers.ts";

const items = [
  { token: USDC, weightBps: 6000 },
  { token: WETH, weightBps: 4000 },
];

describe("baskets", () => {
  it("create_basket validates weights before calling the server and posts normalised input", async () => {
    const { api, calls } = fakeApi({
      "POST /api/baskets": { body: basketFixture },
      [`GET /api/tokens/ethereum/${USDC.toLowerCase()}`]: { body: tokenFixture() },
    });
    const ctx = createToolContext(api);

    const bad = await tool("create_basket").call({ name: "Bad", chain: "ethereum", items: [{ token: USDC, weightBps: 5000 }] }, ctx);
    expect(bad.isError).toBe(true);
    expect(textOf(bad)).toContain("Weights must add up to 100%");
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    const ok = await tool("create_basket").call({ name: "Blue chips", chain: "ethereum", sector: "Blue chips", items }, ctx);
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ name: "Blue chips", chain: "ethereum", description: "", sector: "Blue chips", items });
    expect(textOf(ok)).toContain("Basket created.");
    expect(textOf(ok)).toContain("«Blue chips» [id b1] ethereum / «Blue chips»: «USDC» 60%");
  });

  it("update_basket changes only what is passed", async () => {
    const { api, calls } = fakeApi({
      "GET /api/baskets": { body: [basketFixture] },
      "PUT /api/baskets/b1": { body: { ...basketFixture, name: "Renamed" } },
    });
    const ctx = createToolContext(api);
    const ok = await tool("update_basket").call({ basketId: "b1", name: "Renamed" }, ctx);

    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({
      name: "Renamed",
      chain: "ethereum",
      description: "",
      sector: "Blue chips",
      items: basketFixture.items,
    });
    expect(textOf(ok)).toContain("Basket updated.");

    const missing = await tool("update_basket").call({ basketId: "nope", name: "x" }, ctx);
    expect(textOf(missing)).toContain("No basket with id nope");
  });

  it("a basket across chains is changed item by item, and each item is shown on its chain", async () => {
    const items = [
      { token: basketFixture.items[0]!.token, weightBps: 5000 },
      { token: "0x7130d2a12b9bcbfae4f2634d864a1ee1ce3ead9c", weightBps: 5000, chain: "bsc" as const },
    ];
    const { api, calls } = fakeApi({
      "GET /api/baskets": { body: [basketFixture] },
      "PUT /api/baskets/b1": { body: { ...basketFixture, items } },
    });
    const result = await tool("update_basket").call({ basketId: "b1", items }, createToolContext(api));

    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ chain: "ethereum", items });
    expect(textOf(result)).toMatch(/0x7130\S* on bsc 50%/);
    // What the agent reads: a basket is not tied to one chain.
    expect(tool("update_basket").inputSchema.items!.description).toContain("`chain`");
    expect(tool("update_basket").inputSchema.chain!.description).not.toMatch(/every token must/i);
  });

  it("delete_basket deletes, and surfaces the server's in-use refusal", async () => {
    const used = fakeApi({
      "GET /api/baskets": { body: [basketFixture] },
      "DELETE /api/baskets/b1": { status: 409, body: { error: "in_use", message: "Used by: Weekly blue chips" } },
    });
    const refused = await tool("delete_basket").call({ basketId: "b1" }, createToolContext(used.api));
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Used by: Weekly blue chips");

    const free = fakeApi({ "GET /api/baskets": { body: [basketFixture] }, "DELETE /api/baskets/b1": { body: { ok: true } } });
    const ok = await tool("delete_basket").call({ basketId: "b1" }, createToolContext(free.api));
    expect(textOf(ok)).toBe(noted("Basket «Blue chips» [id b1] deleted."));
    expect(free.calls.find((c) => c.method === "DELETE")?.body).toBeUndefined();
    expect(free.calls.find((c) => c.method === "DELETE")?.headers["content-type"]).toBeUndefined();
  });
});

describe("strategies", () => {
  const input = { name: "Weekly blue chips", walletId: "w1", percentBps: 2500, allocation: { mode: "basket", basketId: "b1" } };

  it("create_strategy always creates a disabled strategy and fills the safe defaults", async () => {
    const { api, calls } = fakeApi({ "GET /api/wallets": { body: [walletFixture] }, "POST /api/strategies": { body: strategyFixture() } });
    const result = await tool("create_strategy").call(input, createToolContext(api));

    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      name: "Weekly blue chips",
      enabled: false,
      walletId: "w1",
      // Dollars by default: the wallet chain's USDC and USDT, never the native coin.
      triggerAssets: CHAIN_STABLES.ethereum.map((s) => s.address),
      percentBps: 2500,
      allocation: { mode: "basket", basketId: "b1" },
      maxAssetsPerBuy: 1,
      schedule: { mode: "per_deposit" },
      maxFeePct: 2,
      feeLevel: "economy",
      destination: { mode: "hold" },
    });
    expect(textOf(result)).toContain("Strategy created DISABLED [id s1]");
    // No speed given: the server starts the strategy with catch-up off.
    const body = calls.find((c) => c.method === "POST")?.body as Record<string, unknown>;
    expect(body).not.toHaveProperty("catchUpBps");
    expect(body).not.toHaveProperty("rebalance");
    // Hours nobody named would be taken for a pricing policy, in place of the owner's default (apps/server/test/agent-tools.test.ts).
    expect(body).not.toHaveProperty("stockRules");
    expect(body).not.toHaveProperty("pricingPolicy");
  });

  it("create_strategy passes the catch-up speed, and the older rebalance, on to the server", async () => {
    const { api, calls } = fakeApi({ "GET /api/wallets": { body: [walletFixture] }, "POST /api/strategies": { body: strategyFixture() } });
    await tool("create_strategy").call({ ...input, catchUpBps: 3_000 }, createToolContext(api));
    await tool("create_strategy").call({ ...input, rebalance: "drift" }, createToolContext(api));
    const posts = calls.filter((c) => c.method === "POST").map((c) => c.body as Record<string, unknown>);
    expect(posts[0]).toMatchObject({ catchUpBps: 3_000 });
    expect(posts[1]).toMatchObject({ rebalance: "drift" });
    expect(posts[1]).not.toHaveProperty("catchUpBps");
    const bad = await tool("create_strategy").call({ ...input, catchUpBps: 10_001 }, createToolContext(api));
    expect(bad.isError).toBe(true);
  });

  it("update_strategy: an older client changing only rebalance is not overridden by the current catch-up speed", async () => {
    const current = strategyFixture({ rebalance: "drift", catchUpBps: 3_000 });
    const { api, calls } = fakeApi({ "GET /api/strategies/s1": { body: current }, "PUT /api/strategies/s1": { body: current } });
    const ctx = createToolContext(api);

    await tool("update_strategy").call({ strategyId: "s1", rebalance: "weights" }, ctx);
    const legacy = calls.filter((c) => c.method === "PUT")[0]?.body as Record<string, unknown>;
    expect(legacy).toMatchObject({ rebalance: "weights" });
    expect(legacy).not.toHaveProperty("catchUpBps");

    // Any other change keeps the speed as it is; a new speed wins over the rebalance sent with it.
    await tool("update_strategy").call({ strategyId: "s1", maxFeePct: 3 }, ctx);
    expect(calls.filter((c) => c.method === "PUT")[1]?.body).toMatchObject({ catchUpBps: 3_000, maxFeePct: 3 });
    await tool("update_strategy").call({ strategyId: "s1", rebalance: "weights", catchUpBps: 10_000 }, ctx);
    expect(calls.filter((c) => c.method === "PUT")[2]?.body).toMatchObject({ catchUpBps: 10_000 });
  });

  it("create_strategy keeps the payment assets it is given and looks nothing up before it creates", async () => {
    const { api, calls } = fakeApi({ "POST /api/strategies": { body: strategyFixture() } });
    await tool("create_strategy").call({ ...input, triggerAssets: ["*", "native"] }, createToolContext(api));
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/strategies", "GET /api/baskets", "GET /api/wallets"]);
    expect(calls[0]?.body).toMatchObject({ triggerAssets: ["*", "native"] });
  });

  it("create_strategy without a wallet leaves the choice to the server and pays with the basket chain's stablecoins", async () => {
    const { walletId: _w, ...rest } = input;
    const { api, calls } = fakeApi({ "GET /api/baskets": { body: [basketFixture] }, "POST /api/strategies": { body: strategyFixture() } });
    const result = await tool("create_strategy").call(rest, createToolContext(api));
    expect(result.isError, textOf(result)).toBeFalsy();
    const body = calls.find((c) => c.method === "POST")?.body as Record<string, unknown>;
    expect(body).toMatchObject({ enabled: false, triggerAssets: CHAIN_STABLES.ethereum.map((s) => s.address) });
    expect(body).not.toHaveProperty("walletId");
  });

  it("create_strategy pays with any token (never the native coin) on a chain with no known stablecoin", async () => {
    const { api, calls } = fakeApi({
      "GET /api/wallets": { body: [{ ...walletFixture, chain: "bsc-testnet" }] },
      "POST /api/strategies": { body: strategyFixture() },
    });
    await tool("create_strategy").call(input, createToolContext(api));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ triggerAssets: ["*"] });
  });

  it('describes what pays for buys and that the native coin is never in "*"', () => {
    const docs = (tool("create_strategy").inputSchema.triggerAssets as { description?: string }).description ?? "";
    expect(docs).toMatch(/USDC and USDT/);
    expect(docs).toMatch(/"\*" for any token except the native coin/);
    expect(docs).toMatch(/pays the network fees/);
  });

  it("create_strategy rejects invalid input without calling the server", async () => {
    const { api, calls } = fakeApi({});
    const result = await tool("create_strategy").call({ ...input, percentBps: 0 }, createToolContext(api));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Must be above 0");
    expect(calls).toHaveLength(0);
  });

  it("update_strategy merges onto the current configuration and never touches enabled", async () => {
    const current = strategyFixture({
      enabled: true,
      schedule: { mode: "interval", every: "week", atUtc: "09:00", weekday: 3 },
      minBatchUsd: 150,
      destination: { mode: "hold" },
    });
    const { api, calls } = fakeApi({
      "GET /api/strategies/s1": { body: current },
      "PUT /api/strategies/s1": { body: { ...current, maxFeePct: 5 } },
    });
    const result = await tool("update_strategy").call({ strategyId: "s1", maxFeePct: 5 }, createToolContext(api));

    const body = calls.find((c) => c.method === "PUT")?.body as Record<string, unknown>;
    expect(body).toMatchObject({
      enabled: true,
      maxFeePct: 5,
      minBatchUsd: 150,
      schedule: { mode: "interval", every: "week", atUtc: "09:00", weekday: 3 },
      percentBps: 2500,
      allocation: { mode: "basket", basketId: "b1" },
    });
    expect(body).not.toHaveProperty("state");
    expect(body).not.toHaveProperty("id");
    expect(textOf(result)).toContain("Strategy updated (ENABLED).");
  });

  it("a schedule with weekdays, times and a zone goes through as sent, and the answer says it in words with its next times", async () => {
    const schedule = {
      mode: "calendar",
      every: "week",
      weekdays: [0, 4, 1],
      everyN: 2,
      anchorDate: "2027-01-04",
      times: ["18:00", "09:00"],
      timeZone: "Europe/Kyiv",
    };
    const saved = strategyFixture();
    const { api, calls } = fakeApi({
      "GET /api/wallets": { body: [walletFixture] },
      "POST /api/strategies": {
        body: { ...saved, schedule, state: { ...saved.state, nextRunAt: "2999-01-04T07:00:00.000Z", nextRuns: ["2999-01-04T07:00:00.000Z"] } },
      },
    });
    const result = await tool("create_strategy").call({ ...input, schedule }, createToolContext(api));
    expect(result.isError, textOf(result)).toBeFalsy();
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({ schedule });
    expect(textOf(result)).toContain("buys every 2 weeks on Mon, Thu, Sun at 09:00, 18:00 Europe/Kyiv (counted from 2027-01-04)");
    expect(textOf(result)).toContain("Next times of the schedule: 2999-01-04T07:00:00.000Z");
  });

  it("a calendar's field in an interval is refused with where it goes, and nothing is sent", async () => {
    const { api, calls } = fakeApi({});
    const result = await tool("create_strategy").call({ ...input, schedule: { mode: "interval", every: "week", weekdays: [1, 4] } }, createToolContext(api));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('weekdays goes with mode "calendar"');
    expect(calls).toHaveLength(0);
  });

  it.each([
    [{ mode: "interval", every: "week", atUtc: "09:00", weekday: 3 }, "buys every Wed at 09:00 UTC"],
    [{ mode: "calendar", every: "day", times: ["09:00"], timeZone: "UTC" }, "buys every day at 09:00 UTC"],
    [{ mode: "calendar", every: "month", monthDays: [31, 1], times: ["09:00"], timeZone: "UTC" }, "buys every month on day 1, the last day at 09:00 UTC"],
  ] as const)("says %o as %s", (schedule, words) => {
    expect(scheduleText(Strategy.parse(strategyFixture({ schedule })))).toBe(words);
  });

  it.each([
    ["create_strategy", { ...input, enabled: true }],
    ["update_strategy", { strategyId: "s1", maxFeePct: 5, enabled: true }],
  ])("%s refuses enabled instead of dropping it: the agent must not think it took effect", async (name, args) => {
    const { api, calls } = fakeApi({});
    const result = await tool(name).call(args, createToolContext(api));
    expect(result.isError).toBe(true);
    const { error } = result.structuredContent as { error: { code: string; message: string; nextAction: string } };
    expect(error.code).toBe("invalid_arguments");
    expect(error.message).toContain("enabled");
    expect(error.nextAction).toMatch(/^Nothing was done\. .*this tool takes: .*percentBps/);
    expect(calls).toEqual([]);
  });

  it("a slip inside a nested object is refused by name", async () => {
    const { api, calls } = fakeApi({});
    const result = await tool("update_settings").call({ gasTopUp: { enbled: true } }, createToolContext(api));
    expect(textOf(result)).toContain("unknown field gasTopUp.enbled");
    expect(textOf(result)).toContain("gasTopUp takes: enabled, refillMultiple");
    expect(calls).toEqual([]);
  });

  it("update_strategy replaces nested objects whole and validates the result", async () => {
    const { api, calls } = fakeApi({ "GET /api/strategies/s1": { body: strategyFixture() }, "PUT /api/strategies/s1": { body: strategyFixture() } });
    const ctx = createToolContext(api);

    await tool("update_strategy").call({ strategyId: "s1", schedule: { mode: "threshold", minBatchUsd: 100 } }, ctx);
    expect(calls.find((c) => c.method === "PUT")?.body).toMatchObject({ schedule: { mode: "threshold", minBatchUsd: 100 } });

    const bad = await tool("update_strategy").call({ strategyId: "s1", maxFeePct: 99 }, ctx);
    expect(bad.isError).toBe(true);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
  });

  it("delete_strategy refuses an enabled strategy and deletes a disabled one", async () => {
    const enabled = fakeApi({ "GET /api/strategies/s1": { body: strategyFixture({ enabled: true }) } });
    const refused = await tool("delete_strategy").call({ strategyId: "s1" }, createToolContext(enabled.api));
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Disable it with set_strategy_enabled first");
    expect(enabled.calls.some((c) => c.method === "DELETE")).toBe(false);

    const disabled = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture({ state: { ...strategyFixture().state, potUsd: 12.5 } }) },
      "DELETE /api/strategies/s1": { body: { ok: true } },
    });
    const ok = await tool("delete_strategy").call({ strategyId: "s1" }, createToolContext(disabled.api));
    expect(textOf(ok)).toBe(noted("Strategy «Weekly blue chips» [id s1] deleted. Its pot held $12.50."));
  });

  it("run_strategy_now needs an explicit confirm and reports the queued executions", async () => {
    const { api, calls } = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture() },
      "POST /api/strategies/s1/run-now": { body: { executions: 2 } },
      "GET /api/overview": { body: overviewFixture },
      "GET /api/executions": { body: { items: [executionFixture, { ...executionFixture, id: "e2" }], total: 9 } },
    });
    const ctx = createToolContext(api);

    const unconfirmed = await tool("run_strategy_now").call({ strategyId: "s1" }, ctx);
    expect(unconfirmed.isError).toBe(true);
    expect(textOf(unconfirmed)).toContain("Invalid arguments");
    expect(calls).toHaveLength(0);

    const ok = await tool("run_strategy_now").call({ strategyId: "s1", confirm: true }, ctx);
    expect(textOf(ok)).toBe(
      noted("Strategy «Weekly blue chips»: 2 execution(s) queued. Engine mode: PAPER. Newest: e1, e2. Follow them with list_executions, strategyId s1."),
    );
    expect(ok.structuredContent).toMatchObject({ executions: 2, executionIds: ["e1", "e2"] });
    expect(calls.at(-1)).toMatchObject({ path: "/api/executions", query: { strategyId: "s1", limit: "2" } });
  });

  it("run_strategy_now surfaces a kill switch refusal", async () => {
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture() },
      "POST /api/strategies/s1/run-now": { status: 409, body: { error: "kill_switch", message: "Emergency stop is on" } },
    });
    const result = await tool("run_strategy_now").call({ strategyId: "s1", confirm: true }, createToolContext(api));
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Emergency stop is on");
  });

  it("admin tools explain a read-scope key's 403", async () => {
    const { api } = fakeApi({
      "GET /api/wallets": { body: [walletFixture] },
      "POST /api/strategies": { status: 403, body: { error: "forbidden", message: "API key scope 'read' does not allow this action" } },
    });
    const result = await tool("create_strategy").call(
      { name: "x", walletId: "w1", percentBps: 100, allocation: { mode: "basket", basketId: "b1" } },
      createToolContext(api),
    );
    expect(textOf(result)).toMatch(/scope 'read' does not allow this action.*"admin" scope/);
  });
});

describe("tokens, settings, wallets and test deposits", () => {
  it("import_token and set_token_favorite call the catalog endpoints", async () => {
    const { api, calls } = fakeApi({
      "POST /api/tokens/import": { body: tokenFixture() },
      [`PATCH /api/tokens/ethereum/${USDC.toLowerCase()}`]: { body: tokenFixture({ favorite: true }) },
    });
    const ctx = createToolContext(api);

    const imported = await tool("import_token").call({ chain: "ethereum", address: USDC }, ctx);
    expect(calls[0]?.body).toEqual({ chain: "ethereum", address: USDC });
    expect(textOf(imported)).toContain("Imported.");

    const favorite = await tool("set_token_favorite").call({ chain: "ethereum", address: USDC, favorite: true }, ctx);
    expect(calls[1]?.body).toEqual({ favorite: true });
    expect(textOf(favorite)).toBe(noted("«USDC» marked as favorite."));
  });

  it("update_settings merges nested values with the current ones and sends only what changed", async () => {
    const current = {
      tradingMode: "paper",
      liveAllowedByEnv: false,
      killSwitch: false,
      sources: defaultSources(),
      gasReserve: { ethereum: "5000000000000000", bsc: "5000000000000000" },
      confirmations: { ethereum: 3 },
      marketData: { dexscreener: true, tokenLists: true, jupiterTokens: true },
      maxDepositAgeSec: 3600,
      globalMaxTradeUsd: null,
      globalDailyCapUsd: null,
      gasTopUp: { enabled: false, refillMultiple: 3 },
      crossChain: { enabled: false, maxBridgeFeePct: 0.5, minGainPct: 1 },
      venues: {
        jupiterOrder: { enabled: false, minAdvantageBps: 50 },
        uniswapApi: { enabled: false, minAdvantageBps: 50 },
        kyberswap: { enabled: false, minAdvantageBps: 50 },
      },
    };
    const { api, calls } = fakeApi({ "GET /api/settings": { body: current }, "PATCH /api/settings": { body: current } });
    const ctx = createToolContext(api);

    const result = await tool("update_settings").call(
      { globalMaxTradeUsd: 100, gasReserve: { ethereum: "8000000000000000" }, marketData: { jupiterTokens: false }, gasTopUp: { enabled: true } },
      ctx,
    );

    expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({
      globalMaxTradeUsd: 100,
      gasReserve: { ethereum: "8000000000000000", bsc: "5000000000000000" },
      marketData: { dexscreener: true, tokenLists: true, jupiterTokens: false },
      gasTopUp: { enabled: true, refillMultiple: 3 },
    });
    expect(textOf(result)).toBe("Settings updated: globalMaxTradeUsd, gasReserve, marketData, gasTopUp.");

    const nothing = await tool("update_settings").call({}, ctx);
    expect(textOf(nothing)).toContain("Nothing to change");
  });

  it("update_settings exposes no way to change the mode or the kill switch", () => {
    const keys = Object.keys(tool("update_settings").inputSchema);
    expect(keys).not.toContain("tradingMode");
    expect(keys).not.toContain("killSwitch");
    expect(keys).not.toContain("liveAllowedByEnv");
  });

  it("derive_wallet derives from the phrase and shows only the public address", async () => {
    const { api, calls } = fakeApi({ "POST /api/wallets": { body: { ...walletFixture, id: "w9", label: "Savings" } } });
    const result = await tool("derive_wallet").call({ chain: "ethereum", label: "Savings" }, createToolContext(api));

    expect(calls[0]?.body).toEqual({ mode: "derive", chain: "ethereum", label: "Savings", role: "deposit" });
    expect(textOf(result)).toContain("«Savings» [id w9] ethereum deposit 0x1111111111111111111111111111111111111111 (derived m/44'/60'/0'/0/0)");
    expect(textOf(result)).toContain("the key is not shown");
    expect(Object.keys(tool("derive_wallet").inputSchema)).not.toContain("privateKey");
  });

  it("simulate_deposit converts the amount and labels the deposit paper-only", async () => {
    const deposit = {
      id: "d9",
      chain: "ethereum",
      walletId: "w1",
      txHash: "0xsim",
      logIndex: -1,
      asset: "native",
      symbol: "ETH",
      decimals: 18,
      amount: "10000000000000000",
      fromAddress: null,
      blockNumber: "1",
      status: "confirmed",
      usdValue: 30,
      simulated: true,
      detectedAt: "2026-01-01T00:00:00.000Z",
    };
    const { api, calls } = fakeApi({ "GET /api/wallets": { body: [walletFixture] }, "POST /api/deposits/simulate": { body: deposit } });
    const result = await tool("simulate_deposit").call({ walletId: "w1", asset: "native", amount: "0.01" }, createToolContext(api));

    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ walletId: "w1", asset: "native", amount: "10000000000000000" });
    expect(textOf(result)).toBe(noted("Simulated deposit of 0.01 ETH recorded on «Main» (ethereum). It is paper-only. [id d9]"));
  });
});
