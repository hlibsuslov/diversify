/** A person's availability check in the panel: followed to its end, shared, shown in place, and what it says when it can't answer. */
import { QueryClient } from "@tanstack/react-query";
import type { AvailabilityCheck, LiquidityAnswer, Token, TradabilitySummary } from "@diversify/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkDetail, failedReason, pendingLabel } from "../src/features/tokens/availability.tsx";
import { checkKey, type CheckView, isPending, runCheck } from "../src/hooks/use-availability-check.ts";
import { LIST_KEY, PAGED_KEY, PLACEMENT_KEY } from "../src/hooks/use-tokens.ts";
import { tNow as t } from "../src/lib/i18n/index.ts";
import type { TokenPage } from "../src/lib/types.ts";
import { loadMock, unloadMock } from "./mock-api.ts";

const COIN = { chain: "bsc" as const, address: "0xc0" };
const ANSWER: TradabilitySummary = {
  status: "available_now",
  fromUsd: 5,
  maxTradableUsd: 5,
  canBuy: true,
  canSell: true,
  checkedAt: "2026-12-26T10:00:00.000Z",
  venue: null,
};
const said = (over: Partial<AvailabilityCheck>): AvailabilityCheck => ({
  ...COIN,
  depth: "quick",
  state: "running",
  wait: null,
  steps: [],
  availability: null,
  ...over,
});

describe("a check followed by the panel", () => {
  let qc: QueryClient;
  let asked: string[];
  let answers: (AvailabilityCheck | Error | { status: number; body: object })[];
  beforeEach(() => {
    vi.useFakeTimers();
    qc = new QueryClient();
    asked = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url}`);
      const next = answers.shift();
      if (!next || next instanceof Error) throw next ?? new Error("nothing left to answer");
      return "body" in next ? Response.json(next.body, { status: next.status }) : Response.json(next);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const run = async (depth: "quick" | "full" = "quick") => {
    const ended = runCheck(qc, { ...COIN, depth });
    await vi.runAllTimersAsync();
    return ended;
  };
  const page = (address: string): TokenPage => ({ items: [{ chain: "bsc", address } as Token], total: 1, availability: {} });

  it("reads it until it ends and puts the answer in the lists that show the token, in place", async () => {
    qc.setQueryData([...LIST_KEY, { a: 1 }], page("0xc0"));
    qc.setQueryData([...LIST_KEY, { a: 2 }], page("0xff"));
    qc.setQueryData([...PAGED_KEY, {}], { pages: [page("0xc0")], pageParams: [0] });
    answers = [said({}), said({}), said({ state: "done", availability: ANSWER })];
    expect(await run()).toMatchObject({ state: "done", availability: ANSWER });
    expect(asked).toEqual(["POST /api/tokens/bsc/0xc0/check", ...Array(2).fill("GET /api/tokens/bsc/0xc0/check?depth=quick")]);
    expect(qc.getQueryData<TokenPage>([...LIST_KEY, { a: 1 }])?.availability).toEqual({ "bsc:0xc0": ANSWER });
    expect(qc.getQueryData<TokenPage>([...LIST_KEY, { a: 2 }])?.availability).toEqual({});
    expect(qc.getQueryData<{ pages: TokenPage[] }>([...PAGED_KEY, {}])?.pages[0]?.availability).toEqual({ "bsc:0xc0": ANSWER });
  });

  it("is pending from the click on, and more clicks start nothing", async () => {
    answers = [said({}), said({ state: "done", availability: ANSWER })];
    const first = runCheck(qc, { ...COIN, depth: "quick" });
    expect(await runCheck(qc, { ...COIN, depth: "quick" })).toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    expect(isPending(qc.getQueryData<CheckView>(checkKey({ ...COIN, depth: "quick" })))).toBe(true);
    await vi.runAllTimersAsync();
    await first;
    expect(asked.filter((a) => a.startsWith("POST"))).toHaveLength(1);
  });

  it("only the full ladder makes the liquidity and the placement read again", async () => {
    const keys = [
      ["liquidity", []],
      [...PLACEMENT_KEY, {}],
    ];
    for (const key of keys) qc.setQueryData(key, {} as LiquidityAnswer);
    const stale = () => keys.map((key) => qc.getQueryState(key)?.isInvalidated);
    answers = [said({ state: "done", availability: ANSWER })];
    await run();
    expect(stale()).toEqual([false, false]);
    answers = [said({ depth: "full", state: "done", availability: ANSWER })];
    await run("full");
    expect(stale()).toEqual([true, true]);
  });

  it("ends when the server refuses it, forgets it, or can't be reached, and doesn't give up at the first lost read", async () => {
    answers = [{ status: 429, body: { error: "too_many_operations", message: "20 checks are already waiting" } }];
    expect((await run())?.refused).toContain("20");
    answers = [said({}), said({ state: "idle" })];
    expect(await run()).toMatchObject({ state: "failed", refused: null });
    answers = [said({}), new Error("offline"), said({ state: "done", availability: ANSWER })];
    expect((await run())?.state).toBe("done");
    answers = [said({}), new Error("offline"), new Error("offline"), new Error("offline")];
    expect(await run()).toMatchObject({ state: "failed", refused: t("api.cannotReach") });
  });
});

it("says what it waits for, and why it ended without an answer", () => {
  const budget = { why: "budget" as const, until: "2026-12-27T00:00:00.000Z" };
  const buys = { why: "buys" as const, until: null };
  expect([null, buys].map((w) => pendingLabel(t, w))).toEqual(["Checking", "After a buy"]);
  expect(pendingLabel(t, budget)).toMatch(/^Starts at \d/);
  expect(failedReason(t, { wait: null, refused: null })).toContain("didn't answer");
  expect(failedReason(t, { wait: buys, refused: null })).toContain("Buys go first");
  expect(failedReason(t, { wait: budget, refused: null })).toContain("used up");
  expect(checkDetail(t, ANSWER)).toContain("$5.00 could be bought and sold back");
});

describe("the mock's checks", () => {
  afterEach(() => {
    unloadMock();
    vi.restoreAllMocks();
  });
  /** The mock's clock is Date.now(), which its fake timers leave alone. */
  const clock = () => {
    let ahead = 0;
    const now = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => now() + ahead);
    return (ms: number) => (ahead += ms);
  };
  const tokenNamed = async (call: Awaited<ReturnType<typeof loadMock>>, symbol: string) =>
    ((await call("GET", `/tokens?q=${symbol}&limit=50`)).body as TokenPage).items.find((x) => x.symbol === symbol)!;

  it("answer in the list after a second, and a full one gives its sizes on the way and keeps the ladder", async () => {
    const call = await loadMock();
    const pass = clock();
    const link = await tokenNamed(call, "LINK");
    const path = `/tokens/${link.chain}/${link.address}/check`;
    const ladder = async () =>
      ((await call("POST", "/liquidity", { tokens: [{ chain: link.chain, address: link.address }], check: false })).body as LiquidityAnswer).profiles[0]?.steps;
    const before = await ladder();
    expect(before).toHaveLength(4);
    expect((await call("POST", path, {})).body).toMatchObject({ state: "running" });
    pass(2_000);
    expect((await call("GET", path)).body).toMatchObject({ state: "done", availability: { status: "available_now" } });
    expect(await ladder()).toEqual(before);
    await call("POST", path, { depth: "full" });
    pass(1_700);
    expect((await call("GET", `${path}?depth=full`)).body).toMatchObject({ state: "running", steps: [{ usd: 10 }, { usd: 100 }] });
    pass(5_000);
    expect((await call("GET", `${path}?depth=full`)).body).toMatchObject({ state: "done" });
  });

  it("wait behind a buy, and say when the budget is used up or nobody answers, as the server does", async () => {
    for (const [flag, state, why] of [
      ["buying", "waiting", "buys"],
      ["budget", "failed", "budget"],
      ["no-answer", "failed", undefined],
    ] as const) {
      const call = await loadMock([flag]);
      const pass = clock();
      const link = await tokenNamed(call, "LINK");
      const path = `/tokens/${link.chain}/${link.address}/check`;
      await call("POST", path, {});
      pass(2_000);
      const check = (await call("GET", path)).body as AvailabilityCheck;
      expect([check.state, check.wait?.why]).toEqual([state, why]);
      // LINK was measured before: that answer stays.
      expect(check.availability?.status).toBe("available_now");
      unloadMock();
      vi.restoreAllMocks();
    }
  });
});
