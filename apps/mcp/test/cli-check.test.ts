import { BooksReport, ErrorReport, GasStatus, Overview, Strategy } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { attention, ATTENTION, type Facts } from "../src/cli/check.ts";
import { overviewFixture, strategyFixture } from "./helpers.ts";

/** `diversify check`: what counts as something to attend to, from what the engine answers. */
const well = { checkedAt: "2026-12-24T00:00:00.000Z", walletsCheckedAt: null, agree: true, mismatches: [], stuck: [], unbacked: [] };
const topUp = { chain: "bsc", address: "0x1111111111111111111111111111111111111111", coin: "USDT", missingUsd: 3, depositUsd: 12 };
const strategy = (over: Record<string, unknown> = {}, state: Record<string, unknown> = {}) => {
  const s = strategyFixture({ enabled: true, ...over });
  return Strategy.parse({ ...s, state: { ...s.state, ...state } });
};
const facts = (over: Partial<Facts> = {}): Facts => ({
  overview: Overview.parse(overviewFixture),
  books: BooksReport.parse(well),
  errors: ErrorReport.parse({ days: 1, since: "2026-12-23T00:00:00.000Z", codes: [] }),
  strategies: [strategy()],
  gas: new Map(),
  ...over,
});
const codes = (over: Partial<Facts>) => attention(facts(over)).map((f) => f.code);

describe("what needs attention", () => {
  it("nothing, while the engine does what it should", () => {
    expect(codes({})).toEqual([]);
    // Waiting for the next run is the plan.
    expect(codes({ strategies: [strategy({}, { waitingReason: "Next run 2026-12-28 12:00 UTC", potUsd: 40 })] })).toEqual([]);
  });

  it("the stop, the vault, a chain that does not answer", () => {
    const o = overviewFixture;
    const overview = Overview.parse({
      ...o,
      killSwitch: true,
      vault: { ...o.vault, unlocked: false },
      chains: o.chains.map((c, i) => ({ ...c, healthy: i !== 0, lastCheckedAt: "2026-12-24T00:00:00.000Z" })),
    });
    expect(codes({ overview })).toEqual(["emergency_stop", "vault_locked", "chain_down"]);
  });

  it("books that disagree, money that is stuck, a loop that hangs", () => {
    const at = { strategyId: "s1", strategyName: "Weekly", walletId: "w1", chain: "ethereum", asset: "native", symbol: "ETH", decimals: 18, amount: "1" };
    const books = BooksReport.parse({
      ...well,
      agree: false,
      mismatches: [{ kind: "orphaned", ...at }],
      stuck: [{ id: "x1", kind: "buy", reason: "vault_locked", action: "unlock_vault", since: "2026-12-24T00:00:00.000Z", txHash: null, detail: null, ...at }],
      loops: [
        { loop: "executor", lastTickAgeSec: 3600, oldestStepSec: 3600 },
        { loop: "scheduler", lastTickAgeSec: 5, oldestStepSec: 30 },
      ],
    });
    expect(attention(facts({ books }))).toMatchObject([
      { code: "engine_hangs" },
      { code: "books_disagree", strategy: "Weekly" },
      { code: "stuck", chain: "ethereum" },
    ]);
  });

  it("failures that are still open, not those that went through or wait for the market", () => {
    const seen = (resolved: boolean) => ({ count: 2, chains: ["bsc"], firstAt: "a", lastAt: "b", resolved });
    const own = (resolved: boolean) => ({
      strategyId: "s1",
      name: "Weekly",
      ...seen(resolved),
      operations: 1,
      assets: [],
      details: [],
      facts: null,
      fixes: [],
    });
    const code = (id: string, resolved: boolean) => ({ code: id, title: "T", family: "unknown", link: "/", ...seen(resolved), strategies: [own(resolved)] });
    const errors = ErrorReport.parse({ days: 1, since: "a", codes: [code("DVF-BUY-001", false), code("DVF-BUY-002", true), code("DVF-BUY-010", false)] });
    expect(attention(facts({ errors }))).toMatchObject([{ code: "buys_fail", message: expect.stringContaining("DVF-BUY-001") }]);
  });

  it("a strategy that is on and short of money, of an approval, of a cheaper way", () => {
    const owed = (code: string) => ({
      from: { chain: "ethereum", coin: "USDC" },
      toChain: "bsc",
      usd: 4,
      minTransferUsd: null,
      reason: "why",
      wait: { code, haveUsd: null, needUsd: null, costUsd: null, costPct: null, limitPct: null, at: null },
    });
    const lanes = (...waits: string[]) => [{ chain: "bsc", potUsd: 1, owed: waits.map(owed), topUp }];
    expect(codes({ strategies: [strategy({}, { topUp })] })).toEqual(["waits_for_money"]);
    expect(codes({ strategies: [strategy({}, { lanes: lanes("approval", "fee", "nextBuy") })] })).toEqual([
      "waits_for_money",
      "needs_approval",
      "waits_for_fees",
    ]);
    expect(codes({ strategies: [strategy({ enabled: false }, { topUp })] })).toEqual([]);
    // The owner told it to gather that much.
    expect(codes({ strategies: [strategy({ minBatchUsd: 50 }, { topUp })] })).toEqual([]);
  });

  it("a wallet that can't pay for one more swap; one nobody could look at is no finding", () => {
    const gas = (runway: number | null) => {
      const fee = { economy: null, standard: null, fast: null };
      return new Map([["w1", GasStatus.parse({ native: "0", reserve: "0", swapFee: fee, swapFeeUsd: fee, runway, low: true })]]);
    };
    expect(codes({ gas: gas(0) })).toEqual(["no_gas"]);
    expect(codes({ gas: gas(3) })).toEqual([]);
    expect(codes({ gas: gas(null) })).toEqual([]);
    expect(codes({ gas: new Map([["w1", null]]) })).toEqual([]);
  });

  it("the codes are a contract", () => {
    expect(new Set(ATTENTION).size).toBe(ATTENTION.length);
  });
});
