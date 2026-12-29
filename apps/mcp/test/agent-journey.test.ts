import { describe, expect, it } from "vitest";
import { runReadTools } from "../src/run-tools.ts";
import { createToolContext } from "../src/tools.ts";
import { USDC, basketFixture, fakeApi, overviewFixture, strategyFixture, textOf, tokenFixture, tool, walletFixture } from "./helpers.ts";

/** What an agent met going from nothing to a running strategy: each answer names the next step's ids, amounts and refusals. */

const usdc = { [`GET /api/tokens/ethereum/${USDC.toLowerCase()}`]: { body: tokenFixture() } };
const strategy = { "GET /api/strategies/s1": { body: strategyFixture() } };
const errorOf = (result: { structuredContent?: unknown }) => (result.structuredContent as { error: { code: string; nextAction: string | null } }).error;

const preflight = {
  strategyId: "s1",
  chain: "ethereum",
  tradingMode: "paper",
  signs: false,
  killSwitch: false,
  vaultUnlocked: true,
  chainHealthy: true,
  chainError: null,
  wallet: { id: "w1", address: walletFixture.address },
  funding: [{ asset: USDC, symbol: "USDC", decimals: 6, balance: "50500000", reserved: "0", available: "50500000", availableUsd: 50.5 }],
  readiness: { strategyId: "s1", potReason: null, funds: [], assets: [], groups: [] },
  blockers: [],
};
const run = {
  id: "r1",
  strategyId: "s1",
  status: "planned",
  planHash: "a".repeat(64),
  bounds: { asset: USDC, amount: "50500000", tokens: ["0xbtc"], maxFeesUsd: 0.01, mode: "paper", expiresAt: "2026-12-24T15:10:00.000Z" },
  legs: [],
  feeEstimateUsd: 0.008,
  preflight,
  batchId: null,
  error: null,
  report: null,
  createdAt: "2026-12-24T15:00:00.000Z",
  updatedAt: "2026-12-24T15:00:00.000Z",
};

describe("amounts of prepare_run and fund_strategy", () => {
  const cases = [
    { name: "prepare_run", path: "/api/runs", answer: run },
    { name: "fund_strategy", path: "/api/strategies/s1/fund", answer: { added: "50500000", executions: 0, waitingReason: null } },
  ];
  const ask = async (name: string, path: string, answer: unknown, amount: string, unit?: string, known = true) => {
    const { api, calls } = fakeApi({ ...strategy, ...(known ? usdc : {}), [`POST ${path}`]: { body: answer } });
    const result = await tool(name).call({ strategyId: "s1", asset: USDC, amount, ...(unit && { unit }) }, createToolContext(api));
    return { result, sent: calls.filter((c) => c.method === "POST").map((c) => c.body as Record<string, unknown>) };
  };

  it.each(cases)("$name: base units stay as they are, whole tokens are converted with the token's decimals", async ({ name, path, answer }) => {
    expect((await ask(name, path, answer, "50500000")).sent).toMatchObject([{ amount: "50500000" }]);
    expect((await ask(name, path, answer, "max", "token")).sent).toMatchObject([{ amount: "max" }]);
    const whole = await ask(name, path, answer, "50.5", "token");
    expect(whole.sent).toMatchObject([{ amount: "50500000" }]);
    // Only the engine's own fields go to it.
    expect(whole.sent[0]).not.toHaveProperty("unit");
    expect(textOf(whole.result)).toContain("50.5 «USDC» = 50500000 base units");
  });

  it.each(cases)("$name: an amount that can't be told is refused before anything is sent", async ({ name, path, answer }) => {
    const decimal = await ask(name, path, answer, "50.5");
    expect(decimal.sent).toEqual([]);
    expect(errorOf(decimal.result).nextAction).toContain('unit "token"');
    for (const [amount, known] of [
      ["50", false], // the token's decimals are unknown
      ["0.0000001", true], // finer than the token goes
      ["0", true],
    ] as const) {
      const refused = await ask(name, path, answer, amount, "token", known);
      expect(refused.sent).toEqual([]);
      expect(refused.result.isError).toBe(true);
      // These tools have no such field.
      expect(textOf(refused.result)).not.toContain("amountBaseUnits");
      if (!known) {
        // A failed lookup looks the same from here: it doesn't claim the token is not in the catalog.
        expect(textOf(refused.result)).toContain("could not be read");
        expect(errorOf(refused.result).nextAction).toContain('unit "base"');
      }
    }
  });

  it("a lane's run is converted with the decimals of the lane wallet's chain", async () => {
    const { api, calls } = fakeApi({ "GET /api/wallets": { body: [walletFixture] }, ...usdc, "POST /api/runs": { body: run } });
    await tool("prepare_run").call({ strategyId: "s1", walletId: "w1", asset: USDC, amount: "2", unit: "token" }, createToolContext(api));
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ strategyId: "s1", walletId: "w1", asset: USDC, amount: "2000000" });
  });
});

describe("get_run_status waits", () => {
  const status = (states: string[]) => {
    let i = 0;
    return fakeApi({ "GET /api/runs/r1": () => ({ body: { ...run, status: states[Math.min(i++, states.length - 1)] } }) });
  };
  const read = async (states: string[], waitSeconds?: number) => {
    const { api, calls } = status(states);
    const slept: number[] = [];
    const [, getStatus] = runReadTools(async (ms) => void slept.push(ms));
    const result = await getStatus!.call({ runId: "r1", ...(waitSeconds !== undefined && { waitSeconds }) }, createToolContext(api));
    return { text: textOf(result), reads: calls.length, slept: slept.reduce((a, b) => a + b, 0) };
  };

  it("only while the run executes, and no longer than asked", async () => {
    expect(await read(["executing"])).toMatchObject({ reads: 1, slept: 0 });
    expect(await read(["planned"], 45)).toMatchObject({ reads: 1, slept: 0 });
    const done = await read(["executing", "executing", "done"], 45);
    expect(done).toMatchObject({ reads: 3, slept: 4_000 });
    expect(done.text).toContain("DONE");
    expect(await read(["executing"], 6)).toMatchObject({ reads: 4, slept: 6_000 });
  });
});

describe("answers name what the next step needs", () => {
  it("create_strategy: the basket by name, the address deposits go to, and the next step", async () => {
    const { api } = fakeApi({
      "POST /api/strategies": { body: strategyFixture() },
      "GET /api/wallets": { body: [walletFixture] },
      "GET /api/baskets": { body: [basketFixture] },
    });
    const text = textOf(
      await tool("create_strategy").call({ name: "x", percentBps: 10_000, allocation: { mode: "basket", basketId: "b1" } }, createToolContext(api)),
    );
    expect(text).toContain("basket «Blue chips»");
    expect(text).toContain(`Deposits go to ${walletFixture.address} on ethereum [wallet w1]`);
    expect(text).toContain("set_strategy_enabled");
  });

  it("a wallet and a destination nobody named are never settled in silence", async () => {
    const had = {
      state: "leased" as const,
      strategies: [{ id: "s1", name: "x" }],
      before: [{ id: "s0", name: "Old plan", until: "2026-12-20T10:00:00.000Z" }],
    };
    const create = async (extra: Record<string, unknown>, strategy = strategyFixture()) => {
      const { api } = fakeApi({
        "POST /api/strategies": { body: strategy },
        "GET /api/wallets": { body: [{ ...walletFixture, use: had }] },
        "GET /api/baskets": { body: [basketFixture] },
      });
      const args = { name: "x", percentBps: 10_000, allocation: { mode: "basket", basketId: "b1" }, ...extra };
      return textOf(await tool("create_strategy").call(args, createToolContext(api)));
    };
    const silent = await create({});
    expect(silent).toContain("NOT CHOSEN BY THE HUMAN: wallet w1 («Main», before that of «Old plan» until 2026-12-20): the engine picked it");
    expect(silent).toContain("What the strategy buys stays on that wallet");
    expect(silent).toMatch(/ask .*before set_strategy_enabled/);
    expect(silent).toContain("update_strategy with walletId");

    // The human named the wallet: only where the purchases stay is said, and nobody is told that the engine chose.
    const named = await create({ walletId: "w1" });
    expect(named).not.toContain("NOT CHOSEN");
    expect(named).toContain("What the strategy buys stays on that wallet");
    // They named both: nothing is asked again.
    expect(await create({ walletId: "w1", destination: { mode: "hold" } })).not.toMatch(/NOT CHOSEN|no other destination/);
  });

  it("update_strategy names the wallet the engine added for another network", async () => {
    const lane = { chain: "bsc" as const, walletId: "w7", address: "0x7777777777777777777777777777777777777777" };
    const own = { chain: "ethereum" as const, walletId: "w1", address: walletFixture.address };
    const update = async (laneWallets?: Record<string, string>) => {
      const { api } = fakeApi({
        "GET /api/strategies/s1": { body: strategyFixture() },
        "PUT /api/strategies/s1": { body: strategyFixture({ lanes: [own, lane] }) },
        "GET /api/baskets": { body: [basketFixture] },
        "GET /api/wallets": { body: [walletFixture] },
      });
      return textOf(await tool("update_strategy").call({ strategyId: "s1", depositChains: ["bsc"], laneWallets }, createToolContext(api)));
    };
    const text = await update();
    expect(text).toContain("NOT CHOSEN BY THE HUMAN: wallet w7");
    expect(text).toContain(lane.address);
    expect(text).not.toContain("wallet w1 ");
    expect(await update({ bsc: "w7" })).not.toContain("NOT CHOSEN");
  });

  it("update_strategy names the wallet that took the place of the strategy's own", async () => {
    const other = { ...walletFixture, id: "w2", label: "Second", address: "0x2222222222222222222222222222222222222222" };
    const own = { chain: "ethereum" as const, walletId: "w1", address: walletFixture.address };
    const update = async (changes: Record<string, unknown>, after: { lanes: (typeof own)[]; walletId?: string; name?: string }) => {
      const { api } = fakeApi({
        "GET /api/strategies/s1": { body: strategyFixture({ lanes: after.lanes.length ? [own] : [] }) },
        "PUT /api/strategies/s1": { body: strategyFixture(after) },
        "GET /api/baskets": { body: [basketFixture] },
        "GET /api/wallets": { body: [walletFixture, other] },
      });
      return textOf(await tool("update_strategy").call({ strategyId: "s1", ...changes }, createToolContext(api)));
    };
    for (const lanes of [[], [{ ...own, walletId: "w2", address: other.address }]]) {
      const text = await update({ walletId: "w2" }, { walletId: "w2", lanes });
      expect(text).toContain(`Deposits go to ${other.address} on ethereum [wallet w2]`);
      expect(text).not.toContain("NOT CHOSEN");
      expect(await update({ name: "y" }, { name: "y", lanes: lanes.length ? [own] : [] })).not.toContain("Deposits go to");
    }
  });

  it("set_strategy_enabled says where deposits and purchases go before money moves", async () => {
    const forward = { mode: "forward" as const, address: "0x1111111111111111111111111111111111111111", delivery: "forward" as const };
    const enable = async (destination?: typeof forward) => {
      const { api } = fakeApi({
        "PATCH /api/strategies/s1": { body: strategyFixture({ enabled: true, ...(destination ? { destination } : {}) }) },
        "GET /api/overview": { body: overviewFixture },
        "GET /api/wallets": { body: [walletFixture] },
      });
      return textOf(await tool("set_strategy_enabled").call({ strategyId: "s1", enabled: true }, createToolContext(api)));
    };
    expect(await enable()).toContain(`Deposits go to ${walletFixture.address} on ethereum [wallet w1]; what it buys stays there.`);
    expect(await enable(forward)).toContain(`what it buys goes to ${forward.address}.`);
  });

  it("create_strategy is done even when those can't be read", async () => {
    const { api } = fakeApi({ "POST /api/strategies": { body: strategyFixture() } });
    const result = await tool("create_strategy").call(
      { name: "x", walletId: "w1", percentBps: 10_000, triggerAssets: ["*"], allocation: { mode: "basket", basketId: "b1" } },
      createToolContext(api),
    );
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("Its wallet is w1.");
  });

  it("set_strategy_enabled says what the pot holds already", async () => {
    const state = { ...strategyFixture().state, potUsd: 30 };
    const { api } = fakeApi({
      "PATCH /api/strategies/s1": { body: strategyFixture({ enabled: true, state }) },
      "GET /api/overview": { body: overviewFixture },
    });
    const text = textOf(await tool("set_strategy_enabled").call({ strategyId: "s1", enabled: true }, createToolContext(api)));
    expect(text).toContain("Its pot holds $30.00 already.");
  });

  it("simulate_deposit says when no pot took the money", async () => {
    const deposit = {
      ...{ id: "d9", chain: "ethereum", walletId: "w1", txHash: "0xsim", logIndex: -1, asset: "native", symbol: "ETH", decimals: 18, amount: "1" },
      ...{ fromAddress: null, blockNumber: "1", status: "confirmed", usdValue: 30, simulated: true, detectedAt: "2026-12-24T00:00:00.000Z" },
    };
    const send = async (strategies: unknown[]) => {
      const { api } = fakeApi({
        "GET /api/wallets": { body: [walletFixture] },
        "GET /api/strategies": { body: strategies },
        "POST /api/deposits/simulate": { body: deposit },
      });
      return textOf(await tool("simulate_deposit").call({ walletId: "w1", asset: "native", amount: "0.01" }, createToolContext(api)));
    };
    expect(await send([strategyFixture({ enabled: false })])).toContain("Its strategy is off (s1), so no pot took it");
    expect(await send([strategyFixture({ enabled: false, walletId: "other" })])).toContain("No strategy uses this wallet");
    expect(await send([strategyFixture({ enabled: true })])).not.toContain("no pot took it");
  });

  it("get_strategy_readiness converts nothing of a strategy with lanes that doesn't say its chain (an older engine)", async () => {
    const lanes = ["ethereum", "solana"].map((chain) => ({ chain, walletId: `w-${chain}`, address: "a" }));
    const readiness = {
      strategyId: "s1",
      potReason: null,
      funds: [{ asset: "native", available: "10000000000000000", reserved: "0" }],
      assets: [],
      groups: [],
    };
    const { api } = fakeApi({
      "GET /api/strategies/s1": { body: strategyFixture({ chain: "solana", lanes }) },
      "GET /api/strategies/s1/readiness": { body: readiness },
    });
    const text = textOf(await tool("get_strategy_readiness").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("native: available 10000000000000000, reserved 0 (base units)");
  });

  it("get_strategy_readiness gives the pot in the token's own units", async () => {
    const readiness = { strategyId: "s1", potReason: null, funds: [{ asset: USDC, available: "20000000", reserved: "500000" }], assets: [], groups: [] };
    const { api } = fakeApi({ ...strategy, ...usdc, "GET /api/strategies/s1/readiness": { body: readiness } });
    const text = textOf(await tool("get_strategy_readiness").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("available 20 «USDC», reserved 0.5 «USDC»");
  });

  it("get_deposit_addresses says that simulator wallets are left out", async () => {
    const { api } = fakeApi({
      "GET /api/wallets": { body: [{ ...walletFixture, chain: "mock" }] },
      "GET /api/strategies": { body: [] },
      "GET /api/baskets": { body: [] },
    });
    expect(textOf(await tool("get_deposit_addresses").call({}, createToolContext(api)))).toContain("1 simulator wallet(s) left out");
  });

  it("get_overview names the missing recovery phrase, which only the owner can create", async () => {
    const at = async (hasSeed: boolean) => {
      const { api } = fakeApi({ "GET /api/overview": { body: { ...overviewFixture, vault: { ...overviewFixture.vault, hasSeed } } } });
      return textOf(await tool("get_overview").call({}, createToolContext(api)));
    };
    expect(await at(false)).toContain("No recovery phrase yet");
    expect(await at(true)).not.toContain("recovery phrase");
  });
});

describe("refusals carry a next action", () => {
  it.each([
    ["run_strategy_now", { strategyId: "s1", confirm: true }, "POST /api/strategies/s1/run-now", "kill_switch", "Only the owner"],
    ["run_strategy_now", { strategyId: "s1", confirm: true }, "POST /api/strategies/s1/run-now", "nothing_to_do", "get_strategy_readiness"],
    ["fund_strategy", { strategyId: "s1", asset: USDC, amount: "1" }, "POST /api/strategies/s1/fund", "strategy_disabled", "set_strategy_enabled"],
    ["manage_execution", { executionId: "e1", action: "retry" }, "POST /api/executions/e1/retry", "returned_to_pot", "Leave this execution"],
    ["delete_basket", { basketId: "b1" }, "DELETE /api/baskets/b1", "in_use", "list_strategies"],
  ])("%s refused with %4$s", async (name, args, route, code, next) => {
    const { api } = fakeApi({ ...strategy, "GET /api/baskets": { body: [basketFixture] }, [route]: { status: 409, body: { error: code, message: "No" } } });
    expect(errorOf(await tool(name).call(args, createToolContext(api)))).toMatchObject({ code, nextAction: expect.stringContaining(next) });
  });

  it("the engine's own advice wins", async () => {
    const { api } = fakeApi({
      ...strategy,
      "POST /api/strategies/s1/run-now": { status: 409, body: { error: "kill_switch", message: "No", nextAction: "Ask Ann." } },
    });
    expect(errorOf(await tool("run_strategy_now").call({ strategyId: "s1", confirm: true }, createToolContext(api))).nextAction).toBe("Ask Ann.");
  });

  it("a symbol where an address belongs is told apart from a short string", async () => {
    const { api } = fakeApi({});
    const result = await tool("create_basket").call({ name: "Core", chain: "ethereum", items: [{ token: "WETH", weightBps: 10_000 }] }, createToolContext(api));
    expect(textOf(result)).toContain("must be the token's address, not its symbol");
  });
});
