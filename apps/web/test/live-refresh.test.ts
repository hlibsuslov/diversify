import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AFTER_DEPOSIT, AFTER_EXECUTION, AFTER_GAP, createRefresher, REFRESH_EVERY_MS } from "@/features/live/refresh";
import { keepStreamOpen, REOPEN_MAX_MS, REOPEN_MIN_MS } from "@/features/live/stream";
import { qk } from "@/lib/query-keys";
import { reloadOnce } from "@/lib/page-file";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("refreshing after live news", () => {
  /** The queries of an open page and how often each was asked for. */
  function openPage(keys: readonly (readonly unknown[])[]) {
    const qc = new QueryClient();
    const asked = new Map<string, number>();
    for (const queryKey of keys) {
      const name = queryKey.join("/");
      qc.setQueryData(queryKey, 0);
      const observer = new QueryObserver(qc, {
        queryKey,
        staleTime: Infinity,
        queryFn: async () => {
          asked.set(name, (asked.get(name) ?? 0) + 1);
          await new Promise((r) => setTimeout(r, 20));
          return 1;
        },
      });
      observer.subscribe(() => undefined);
    }
    return { qc, asked };
  }

  it("a batch's 39 steps in 4 s ask for a wallet's balance about once a second, the last time after the last step", async () => {
    const { qc, asked } = openPage([qk.balances("w1")]);
    const { refresh } = createRefresher(qc);
    for (let i = 0; i < 39; i++) {
      refresh(AFTER_EXECUTION);
      if (i === 0) expect(asked.get("wallets/w1/balances")).toBe(1); // the first news at once
      await vi.advanceTimersByTimeAsync(100);
    }
    const during = asked.get("wallets/w1/balances")!;
    expect(during).toBeLessThanOrEqual(5);
    await vi.advanceTimersByTimeAsync(REFRESH_EVERY_MS);
    expect(asked.get("wallets/w1/balances")).toBe(during + 1);
    await vi.advanceTimersByTimeAsync(10 * REFRESH_EVERY_MS);
    expect(asked.get("wallets/w1/balances")).toBe(during + 1); // nothing more without news
  });

  it("a buy refreshes the strategies' pots, not what is asked for under them", async () => {
    const { qc, asked } = openPage([qk.strategies, [...qk.strategies, "s1", "readiness"]]);
    createRefresher(qc).refresh(AFTER_EXECUTION);
    await vi.advanceTimersByTimeAsync(50);
    expect([...asked]).toEqual([["strategies", 1]]);
  });

  it("a deposit refreshes Home's sum of deposits, not what was bought", async () => {
    const { qc, asked } = openPage([qk.analyticsDaily, qk.portfolio({}), qk.analytics({})]);
    createRefresher(qc).refresh(AFTER_DEPOSIT);
    await vi.advanceTimersByTimeAsync(50);
    expect([...asked]).toEqual([["analytics/daily", 1]]);
  });

  it("a query under two of the keys is asked for once", async () => {
    const { qc, asked } = openPage([qk.activityFeed({}), qk.portfolio({}), qk.settings]);
    createRefresher(qc).refresh(AFTER_GAP);
    await vi.advanceTimersByTimeAsync(50);
    expect([...asked.values()]).toEqual([1, 1, 1]);
  });

  it("nothing is refreshed after it stops", async () => {
    const { qc, asked } = openPage([qk.overview]);
    const { refresh, stop } = createRefresher(qc);
    refresh(AFTER_EXECUTION);
    refresh(AFTER_EXECUTION);
    stop();
    await vi.advanceTimersByTimeAsync(5 * REFRESH_EVERY_MS);
    expect(asked.get("overview")).toBe(1);
  });
});

describe("the event stream", () => {
  class FakeSource {
    static readonly CLOSED = 2;
    static all: FakeSource[] = [];
    readyState = 0;
    onopen: () => void = () => undefined;
    onerror: () => void = () => undefined;
    onmessage: (m: { data: string }) => void = () => undefined;
    close = vi.fn();
    constructor() {
      FakeSource.all.push(this);
    }
    fail(refused: boolean) {
      this.readyState = refused ? 2 : 0;
      this.onerror();
    }
  }
  const last = () => FakeSource.all.at(-1)!;
  beforeEach(() => {
    FakeSource.all = [];
    vi.stubGlobal("EventSource", FakeSource);
  });

  it("tells a first opening from one after a gap", () => {
    const open = vi.fn();
    keepStreamOpen({ open, down: vi.fn(), message: vi.fn() });
    last().onopen();
    last().fail(false); // the browser retries on its own
    last().onopen();
    expect(open.mock.calls).toEqual([[false], [true]]);
    expect(FakeSource.all).toHaveLength(1);
  });

  it("opens a new stream when the browser gave up, waiting longer each time and no longer than a minute", async () => {
    const close = keepStreamOpen({ open: vi.fn(), down: vi.fn(), message: vi.fn() });
    for (let wait = REOPEN_MIN_MS; wait < 4 * REOPEN_MAX_MS; wait *= 2) {
      const streams = FakeSource.all.length;
      last().fail(true);
      await vi.advanceTimersByTimeAsync(Math.min(wait, REOPEN_MAX_MS) - 1);
      expect(FakeSource.all).toHaveLength(streams);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeSource.all).toHaveLength(streams + 1);
    }
    last().fail(true);
    const streams = FakeSource.all.length;
    close();
    await vi.advanceTimersByTimeAsync(5 * REOPEN_MAX_MS);
    expect(FakeSource.all).toHaveLength(streams);
  });
});

describe("the reload after an upgrade", () => {
  it("happens once a minute at most, and never where nothing can be remembered", () => {
    const kept = new Map<string, string>();
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const now = 1_800_000_000_000;
    expect([now, now + 1_000, now + 61_000].map((t) => reloadOnce(storage, t))).toEqual([true, false, true]);
    const none = () => {
      throw new Error("denied");
    };
    expect(reloadOnce({ getItem: none, setItem: none }, now)).toBe(false);
  });
});
