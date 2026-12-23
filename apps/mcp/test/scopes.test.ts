import { defaultSources } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { createToolContext, createTools } from "../src/tools.ts";
import { USDC, WETH, basketFixture, convertConfirmation, fakeApi, sendConfirmation, strategyFixture, textOf, tool, walletFixture } from "./helpers.ts";

// The server decides scopes (apps/server/src/api/http.ts apiKeyAllowed); the MCP side must pass every refusal on to the
// agent as an error that says what is missing, never report the change as done, and never try another way in.

type Scope = "read" | "control" | "admin" | "full";

const settings = {
  tradingMode: "paper",
  liveAllowedByEnv: false,
  killSwitch: false,
  sources: defaultSources(),
  gasReserve: { ethereum: "5000000000000000" },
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

/** What a read-only step may need before the write; reads are open to every scope. */
const reads = {
  "GET /api/wallets": { body: [walletFixture] },
  "GET /api/baskets": { body: [basketFixture] },
  "GET /api/strategies/s1": { body: strategyFixture() },
  "GET /api/settings": { body: settings },
};

/** Every tool that changes state: the write it sends, the least scope the server accepts for it, and valid arguments. */
const WRITES: { tool: string; needs: Exclude<Scope, "read">; write: string; args: Record<string, unknown> }[] = [
  { tool: "set_strategy_enabled", needs: "control", write: "PATCH /api/strategies/s1", args: { strategyId: "s1", enabled: true } },
  { tool: "ask_owner", needs: "control", write: "POST /api/owner-questions", args: { question: "Enable Stack in live mode?", options: ["Yes", "No"] } },
  { tool: "emergency_stop", needs: "control", write: "POST /api/settings/kill-switch", args: { reason: "unexpected buy" } },
  {
    tool: "create_basket",
    needs: "admin",
    write: "POST /api/baskets",
    args: {
      name: "Blue chips",
      chain: "ethereum",
      items: [
        { token: USDC, weightBps: 6000 },
        { token: WETH, weightBps: 4000 },
      ],
    },
  },
  { tool: "update_basket", needs: "admin", write: "PUT /api/baskets/b1", args: { basketId: "b1", name: "Renamed" } },
  { tool: "delete_basket", needs: "admin", write: "DELETE /api/baskets/b1", args: { basketId: "b1" } },
  {
    tool: "create_strategy",
    needs: "admin",
    write: "POST /api/strategies",
    args: { name: "S", walletId: "w1", percentBps: 2500, allocation: { mode: "basket", basketId: "b1" } },
  },
  { tool: "update_strategy", needs: "admin", write: "PUT /api/strategies/s1", args: { strategyId: "s1", maxFeePct: 5 } },
  { tool: "delete_strategy", needs: "admin", write: "DELETE /api/strategies/s1", args: { strategyId: "s1" } },
  { tool: "run_strategy_now", needs: "admin", write: "POST /api/strategies/s1/run-now", args: { strategyId: "s1", confirm: true } },
  { tool: "import_token", needs: "admin", write: "POST /api/tokens/import", args: { chain: "ethereum", address: USDC } },
  {
    tool: "set_token_favorite",
    needs: "admin",
    write: `PATCH /api/tokens/ethereum/${USDC.toLowerCase()}`,
    args: { chain: "ethereum", address: USDC, favorite: true },
  },
  { tool: "update_settings", needs: "admin", write: "PATCH /api/settings", args: { globalMaxTradeUsd: 100 } },
  { tool: "derive_wallet", needs: "admin", write: "POST /api/wallets", args: { chain: "ethereum", label: "Savings" } },
  { tool: "simulate_deposit", needs: "admin", write: "POST /api/deposits/simulate", args: { walletId: "w1", asset: "native", amount: "0.01" } },
  { tool: "prepare_run", needs: "admin", write: "POST /api/runs", args: { strategyId: "s1", asset: USDC, amount: "max" } },
  { tool: "confirm_run", needs: "admin", write: "POST /api/runs/r1/confirm", args: { runId: "r1", planHash: "a".repeat(64) } },
  { tool: "execute_run", needs: "admin", write: "POST /api/runs/r1/execute", args: { runId: "r1" } },
  {
    tool: "close_strategy",
    needs: "admin",
    write: "POST /api/strategies/s1/close",
    args: { strategyId: "s1", confirm: "CLOSE STRATEGY" },
  },
  { tool: "archive_strategy", needs: "admin", write: "POST /api/strategies/s1/archive", args: { strategyId: "s1" } },
  { tool: "start_coverage_benchmark", needs: "admin", write: "POST /api/benchmarks", args: { chain: "solana" } },
  { tool: "replan_strategy", needs: "admin", write: "POST /api/strategies/s1/replan", args: { strategyId: "s1", dryRun: false } },
  {
    tool: "request_wallet_transfer",
    needs: "admin",
    write: "POST /api/transfer-requests",
    args: { fromWalletId: "w1", toWalletId: "w2", assets: [{ asset: "native", amount: "1000" }] },
  },
  { tool: "fund_strategy", needs: "admin", write: "POST /api/strategies/s1/fund", args: { strategyId: "s1", asset: USDC, amount: "max" } },
  { tool: "manage_execution", needs: "admin", write: "POST /api/executions/e1/cancel", args: { executionId: "e1", action: "cancel" } },
  {
    tool: "send_assets",
    needs: "full",
    write: "POST /api/send/execute",
    args: { confirmation: sendConfirmation, idempotencyKey: "send-0001" },
  },
  {
    tool: "execute_convert",
    needs: "full",
    write: "POST /api/convert/execute",
    args: { confirmation: convertConfirmation, idempotencyKey: "convert-0001" },
  },
];

const ORDER: Scope[] = ["read", "control", "admin", "full"];
const below = (needs: Scope): Scope[] => ORDER.slice(0, ORDER.indexOf(needs));
const cases = WRITES.flatMap((w) => below(w.needs).map((scope) => ({ ...w, scope })));

describe("a key whose scope is too narrow", () => {
  it("covers every tool that changes state", () => {
    const writing = createTools()
      .filter((t) => t.annotations.readOnlyHint === false && t.name !== "refresh_token_analysis") // a read-scope POST on the server
      .map((t) => t.name);
    expect(WRITES.map((w) => w.tool).sort()).toEqual(writing.sort());
  });

  it.each(cases)("$tool with a $scope key: refused with the reason, nothing reported as done", async ({ tool: name, needs, write, args, scope }) => {
    const { api, calls } = fakeApi({
      ...reads,
      // The server's own answer to a key outside its scope.
      [write]: { status: 403, body: { error: "forbidden", message: `API key scope '${scope}' does not allow this action` } },
    });

    const result = await tool(name).call(args, createToolContext(api));

    expect(result.isError).toBe(true);
    // Machine-readable: the code, that repeating it can't help, and what to do instead. Never a result that reads as done.
    expect(result.structuredContent).toEqual({
      error: expect.objectContaining({ code: "forbidden", kind: "forbidden", status: 403, retryable: false, nextAction: expect.stringMatching(/scope/) }),
    });
    const text = textOf(result);
    expect(text.startsWith(`Forbidden (403): API key scope '${scope}' does not allow this action.`)).toBe(true);
    expect(text).toContain(`need the "${needs}" scope`);
    if (needs === "control") expect(text).toContain(name);
    // It reached the server's gate with its one write and stopped there.
    expect(calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`)).toEqual([write]);
  });
});
