import { describe, expect, it } from "vitest";
import { Strategy } from "@diversify/shared";
import { stockWaitsText, stockWindowText, strategyLine, strategyStateText } from "../src/format.ts";
import { createToolContext } from "../src/tools.ts";
import { fakeApi, strategyFixture, textOf, tool } from "./helpers.ts";

/** Issue #47 for agents: when a strategy's stock buys can run, why its stocks wait, and the market now. */

const wait = (over: Record<string, unknown>) => ({ token: "T", symbol: "IBMx", code: "session", reason: null, nextCheckAt: null, ...over });

describe("stock waits and the stock window, in words", () => {
  it("says each kind of wait with its numbers, and counts the rest past eight", () => {
    expect(stockWaitsText([wait({ nextCheckAt: "2026-12-21T14:30:00.000Z" })])).toBe("«IBMx»: its policy waits for a session until 2026-12-21T14:30:00.000Z");
    expect(stockWaitsText([wait({})])).toBe("«IBMx»: its policy waits for a session");
    expect(stockWaitsText([wait({ code: "premium", premiumPct: 3.2, limitPct: 2 })])).toBe("«IBMx»: premium 3.2% > 2%");
    expect(stockWaitsText([wait({ code: "last_close_premium", premiumPct: 6, limitPct: null })])).toBe("«IBMx»: over the last close 6% > ?%");
    expect(stockWaitsText([wait({ code: "independent_price", minUsd: 1.666 })])).toBe("«IBMx»: needs about $1.67 or more per buy");
    expect(stockWaitsText([wait({ code: "no_route", symbol: null, nextCheckAt: "2026-12-17T15:00:00.000Z" })])).toBe(
      "T: no_route, checked again 2026-12-17T15:00:00.000Z",
    );
    expect(stockWaitsText([wait({ code: "no_route" })])).toBe("«IBMx»: no_route");
    expect(stockWaitsText(Array.from({ length: 10 }, () => wait({ code: "halted" })))).toMatch(/; and 2 more$/);
  });

  it("says when the next stock buy can run, and against which price", () => {
    const base = { policy: "ANY_TIME_DEX" as const, phase: "closed" as const, nextAt: null, note: null };
    expect(stockWindowText({ ...base, mode: "dex" })).toBe("Stock buys (ANY_TIME_DEX, market closed): can run now, at the DEX price (no current share price)");
    expect(stockWindowText({ ...base, phase: "regular", mode: "reference" })).toContain("checked against the current share price");
    expect(stockWindowText({ ...base, policy: "EXTENDED_HOURS", mode: "waits", nextAt: "2026-12-21T14:30:00.000Z", note: "no extended source" })).toBe(
      "Stock buys (EXTENDED_HOURS, market closed): waits until 2026-12-21T14:30:00.000Z («no extended source»)",
    );
    expect(stockWindowText({ ...base, mode: "waits" })).toContain("waits until unknown");
  });

  it("a strategy's line names its last-close guard, and its state lists the stocks that wait", () => {
    const s = Strategy.parse(
      strategyFixture({
        pricingPolicy: "ANY_TIME_DEX",
        stockRules: { tradingHours: "any", maxPremiumPct: 2, closedMarket: "wait", maxLastClosePremiumPct: 5 },
        state: {
          pot: [],
          potUsd: 0,
          activeBasketId: "b1",
          nextBasketAt: null,
          nextRunAt: null,
          lastBatchAt: null,
          waitingReason: null,
          stockWaits: [wait({ code: "premium", premiumPct: 3.2, limitPct: 2 })],
        },
      }),
    );
    expect(strategyLine(s, [])).toContain("max 5% over the last close while no share price exists");
    expect(strategyStateText(s, () => null)).toContain("Stocks waiting: «IBMx»: premium 3.2% > 2%");
  });
});

describe("tools", () => {
  it("get_market_status says the phase, when it changes and which sources price each part of the day", async () => {
    const market = {
      at: "2026-12-17T12:00:00.000Z",
      phase: "pre",
      nextChangeAt: "2026-12-17T14:30:00.000Z",
      coverage: { regular: 2, extended: 1, overnight: 1 },
      sources: [
        { id: "xstocks", label: "xStocks", configured: true, state: "closed", extendedHours: true, overnight: true },
        { id: "pyth", label: "Pyth", configured: false, state: "disabled", extendedHours: false, overnight: false },
      ],
    };
    const { api } = fakeApi({ "GET /api/market": { body: market } });
    const text = textOf(await tool("get_market_status").call({}, createToolContext(api)));
    expect(text).toContain("US market: pre (at 2026-12-17T12:00:00.000Z); changes at 2026-12-17T14:30:00.000Z");
    expect(text).toContain("regular 2, pre-market/after-hours 1, overnight 1");
    expect(text).toContain("- xstocks: closed, pre/after-hours, overnight while its quote moves");
    expect(text).toContain("- pyth: not configured");
  });

  it("get_strategy_readiness gives the stock window and a held token's numbers", async () => {
    const readiness = {
      strategyId: "s1",
      stockWindow: { policy: "STRICT_MARKET_HOURS", phase: "pre", mode: "waits", nextAt: "2026-12-17T14:30:00.000Z", note: null },
      potReason: null,
      funds: [],
      groups: [],
      assets: [
        {
          token: "IBM",
          symbol: "IBMx",
          weightBps: 500,
          state: "deferred",
          reason: "premium",
          plannedUsd: null,
          rentNative: null,
          nextCheckAt: null,
          owedUsd: null,
          kept: [],
          reference: null,
          lastExecution: null,
          hold: { code: "premium", premiumPct: 3.2, limitPct: null },
        },
        {
          token: "V",
          symbol: "Vx",
          weightBps: 500,
          state: "accumulating",
          reason: null,
          plannedUsd: null,
          rentNative: null,
          nextCheckAt: null,
          owedUsd: null,
          kept: [],
          reference: null,
          lastExecution: null,
          hold: { code: "independent_price", minUsd: 1.67 },
        },
      ],
    };
    const { api } = fakeApi({ "GET /api/strategies/s1/readiness": { body: readiness } });
    const text = textOf(await tool("get_strategy_readiness").call({ strategyId: "s1" }, createToolContext(api)));
    expect(text).toContain("Stock buys (STRICT_MARKET_HOURS, market pre): waits until 2026-12-17T14:30:00.000Z");
    expect(text).toContain("premium 3.2% against a limit of none");
    expect(text).toContain("needs about $1.67 or more per buy");
  });
});
