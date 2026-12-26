import { describe, expect, it, vi } from "vitest";
import { createClient } from "../src/client.ts";
import { changeLines, Live, LiveItem, targetOf, waitText } from "../src/cli/live.ts";
import { runCli, type CliIo } from "../src/cli/run.ts";
import { itemView, liveView } from "../src/cli/ui/live-view.ts";
import { shimmer, theme, width } from "../src/cli/ui/text.ts";
import { followLive, idsIn, parseDuration, startedBy, targetFor, watchOptions } from "../src/cli/watch.ts";
import { bought, buy, liveEngine, STRATEGY } from "./live-engine.ts";

const config = { baseUrl: "http://127.0.0.1:1", apiKey: "k" };
type Engine = ReturnType<typeof liveEngine>;
const ETH = "0x00000000000000000000000000000000000000c3";

/** Follows an engine; `items` is every change as it was told. */
function follow(e: Engine, over: Partial<Parameters<typeof followLive>[0]> = {}) {
  const items: LiveItem[] = [];
  const end = followLive({
    api: createClient(config, e.fetch),
    config,
    fetch: e.fetch,
    target: {},
    until: "over",
    timeout: 5_000,
    onChange: (i) => items.push(structuredClone(i)),
    ...over,
  });
  return { items, end };
}

async function run(argv: string[], e: Engine, over: Partial<CliIo> = {}) {
  let out = "";
  let err = "";
  const code = await runCli(argv, {
    env: { DIVERSIFY_URL: config.baseUrl, DIVERSIFY_API_KEY: "k" },
    out: (s) => {
      out += s;
    },
    err: (s) => {
      err += s;
    },
    outIsTerminal: false,
    inIsTerminal: false,
    canAsk: false,
    ask: async () => "",
    askSecret: async () => null,
    readFile: () => "",
    readStdin: async () => "",
    files: { read: () => null, write: () => {} },
    newFile: () => ({ save: () => {}, discard: () => {} }),
    deviceName: "test",
    wait: async () => {},
    fetch: e.fetch,
    ...over,
  });
  return { code, out, err };
}

describe("following a buy", () => {
  it("tells each step of a buy that starts, then what came of it", async () => {
    const e = liveEngine();
    e.batch("old", [buy({ id: "o1", batchId: "old", ...bought })], "Yesterday");
    const { items, end } = follow(e, { expect: true });
    await vi.waitFor(() => expect(e.streams.size).toBe(1));
    e.batch("b1", [buy(), buy({ id: "x2", assetOut: ETH, usdValue: 24 })]);
    await vi.waitFor(() => expect(items.at(-1)?.legs).toHaveLength(2));
    e.step("x1", { status: "quoted" });
    e.step("x1", { status: "submitted" });
    e.step("x1", bought);
    e.step("x2", { status: "failed", error: "No route \u001b[2J«x»" });
    const { ending, over } = await end;
    expect(ending).toBe("not_done");
    // The batch from before is not news.
    expect(new Set(items.map((i) => i.id))).toEqual(new Set(["b1"]));
    expect(items.flatMap((i) => i.legs.filter((l) => l.executionId === "x1").map((l) => l.status)).filter((s, i, a) => s !== a[i - 1])).toEqual([
      "pending",
      "quoted",
      "submitted",
      "confirmed",
    ]);
    expect(over).toMatchObject([
      {
        state: "partial",
        bought: 1,
        total: 2,
        mode: "paper",
        legs: [
          { symbol: "mBTC", amountOut: "0.00037" },
          { symbol: "mETH", status: "failed", error: "No route [2Jx" },
        ],
      },
    ]);
    for (const i of items) LiveItem.parse(i);
    expect(e.streams.size).toBe(0);
  });

  it("a reading begun before an event does not take the step back", async () => {
    const e = liveEngine();
    e.batch("b1", [buy({ status: "simulated" })]);
    const live = new Live(createClient(config, e.fetch), {});
    await live.read();
    const open = e.hold();
    const late = live.read();
    await vi.waitFor(() => expect(e.calls.filter((c) => c.includes("/feed"))).toHaveLength(2));
    live.event({ type: "execution", execution: { id: "x1", status: "submitted", error: null, txHash: "0x1" } });
    open();
    await late;
    expect(live.going[0]!.legs[0]!.status).toBe("submitted");
    // One begun after it is believed.
    await live.read();
    expect(live.going[0]!.legs[0]!.status).toBe("simulated");
    live.stop();
  });

  it("a buy that was over and is tried again is followed again", async () => {
    const e = liveEngine();
    e.batch("b1", [buy({ status: "failed", error: "x" })]);
    const live = new Live(createClient(config, e.fetch), {});
    await live.read();
    expect(live.going).toEqual([]);
    e.step("x1", { status: "pending", error: null });
    await live.read();
    expect(live.going.map((i) => i.id)).toEqual(["b1"]);
    live.stop();
  });

  it("what is over already is told once, and what never comes ends in nothing", async () => {
    const e = liveEngine();
    e.batch("b1", [buy(bought)]);
    expect(await follow(e, { target: { ids: ["b1"] } }).end).toMatchObject({ ending: "done", over: [{ id: "b1" }] });
    expect(await follow(e).end).toEqual({ ending: "nothing", over: [] });
    expect(await follow(e, { expect: true, grace: 40 }).end).toEqual({ ending: "nothing", over: [] });
  });

  it("goes on when the stream breaks, and when the engine is away for a while", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    const { end } = follow(e);
    await vi.waitFor(() => expect(e.streams.size).toBe(1));
    e.drop();
    e.step("x1", bought);
    expect((await end).ending).toBe("done");
  });

  it("an engine that does not answer at the start is an error", async () => {
    const e = liveEngine({ "GET /api/activity/feed": () => ({ status: 401, body: {} }) });
    await expect(follow(e).end).rejects.toMatchObject({ status: 401 });
  });

  it("stops at the timeout with the buy still going", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    expect(await follow(e, { timeout: 50 }).end).toEqual({ ending: "timeout", over: [] });
  });

  it("a wait is told with its reason and time", async () => {
    const e = liveEngine();
    const b = e.batch("b1", [buy({ status: "held" })]);
    b.wait = { reason: "market_closed", until: null, token: null };
    const { items, end } = follow(e, { timeout: 60 });
    await end;
    expect(items[0]).toMatchObject({ state: "waiting", wait: { reason: "market_closed" } });
    expect(changeLines(undefined, items[0]!)).toContain("Weekly mix: waits for the US market");
    expect(waitText({ reason: "rate_limit", until: new Date(Date.now() + 30_000).toISOString(), token: null })).toMatch(/ in (29|30)s$/);
  });

  it("finds what to follow by a strategy's name, a batch, a buy or a transaction", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    e.single(buy({ id: "s1", kind: "withdraw", batchId: null, groupId: "g1" }));
    const api = createClient(config, e.fetch);
    expect(await targetOf(api, "weekly MIX")).toEqual({ strategyId: STRATEGY });
    expect(await targetOf(api, "x1")).toEqual({ ids: ["b1"] });
    expect(await targetOf(api, "g1")).toEqual({ ids: ["g1"] });
    await expect(targetOf(api, "nothing")).rejects.toMatchObject({ exit: 2 });
  });
});

describe("diversify watch", () => {
  it("prints a JSON object per change and ends with an exit code", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    const running = run(["watch", STRATEGY, "--until-done", "--jsonl"], e);
    await vi.waitFor(() => expect(e.streams.size).toBe(1));
    e.step("x1", { status: "failed", error: "No route" });
    const r = await running;
    const lines = r.out
      .trimEnd()
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.at(0)).toMatchObject({ type: "batch", state: "going", legs: [{ status: "pending" }] });
    expect(lines.at(-2)).toMatchObject({ type: "batch", state: "failed", error: "No route" });
    expect(lines.at(-1)).toMatchObject({ type: "end", ending: "not_done" });
    expect([r.code, r.err]).toEqual([1, ""]);
    expect(e.calls.filter((c) => !c.startsWith("GET"))).toEqual([]);
  });
  it("still going at the timeout is 75; watching for a time is not", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    expect((await run(["watch", "--until-done", "--timeout", "1"], e)).code).toBe(75);
    expect((await run(["watch", "--timeout=1s"], e)).code).toBe(0);
  });
  it("checks its options", async () => {
    expect(watchOptions(["a", "--timeout", "2h", "--json"])).toMatchObject({ what: "a", timeout: 7_200_000, jsonl: true });
    for (const bad of [["a", "b"], ["--what"], ["--timeout", "soon"], ["--until-done=1"]]) expect(() => watchOptions(bad)).toThrow();
    expect(() => parseDuration("0s", "--timeout")).toThrow();
    const r = await run(["watch", "nobody"], liveEngine());
    expect([r.code, r.out]).toEqual([2, ""]);
  });
  it("opens the live screen in a terminal only", async () => {
    const interactive = vi.fn(async () => 0);
    await run(["watch", "x"], liveEngine(), { interactive });
    expect(interactive).toHaveBeenCalledWith(expect.anything(), { watch: "x" });
  });
});

describe("--wait", () => {
  const start = (e: () => Engine, end: Partial<ReturnType<typeof buy>>) => ({
    [`POST /api/strategies/${STRATEGY}/run-now`]: () => {
      e().batch("b1", [buy()]);
      setTimeout(() => e().step("x1", end), 60);
      return { body: { executions: 1 } };
    },
    "GET /api/overview": () => ({ body: {} }),
    "GET /api/whoami": () => ({ body: {} }),
  });
  it("answers once the buy is over, with what came of it", async () => {
    const e: Engine = liveEngine(start(() => e, bought));
    const r = await run(["run-strategy-now", "--strategy-id", STRATEGY, "--yes", "--wait", "--json"], e);
    expect(r.err).not.toContain("error");
    expect(JSON.parse(r.out)).toMatchObject({ executions: 1, outcome: { ending: "done", operations: [{ id: "b1", state: "done", bought: 1 }] } });
    expect(r.code).toBe(0);
    expect(r.err).toContain("Weekly mix: mBTC done");
  });
  it("follows a run whose answer names its buys and not their batch, as the engine's does", async () => {
    const e = liveEngine({
      [`POST /api/strategies/${STRATEGY}/run-now`]: () => {
        e.batch("b1", [buy(bought), buy({ ...bought, id: "x2", assetOut: ETH })]);
        return { body: { executions: 2 } };
      },
      "GET /api/executions": () => ({ body: { items: [buy(bought), buy({ ...bought, id: "x2", assetOut: ETH })], total: 2 } }),
    });
    const r = await run(["run-strategy-now", "--strategy-id", STRATEGY, "--yes", "--wait", "--json"], e);
    expect(JSON.parse(r.out).executionIds).toEqual(["x1", "x2"]);
    expect(JSON.parse(r.out).outcome).toMatchObject({ operations: [{ id: "b1", state: "done", bought: 2 }] });
    expect(r.code).toBe(0);
  });

  it("a buy that failed is exit code 1, and the answer is still there", async () => {
    const e: Engine = liveEngine(start(() => e, { status: "failed", error: "No route" }));
    const r = await run(["run-strategy-now", "--strategy-id", STRATEGY, "--yes", "--wait", "--pick", "outcome.operations.state,executions"], e);
    expect([r.code, JSON.parse(r.out)]).toEqual([1, { outcome: { operations: [{ state: "failed" }] }, executions: 1 }]);
  });
  it("is refused before anything is sent where there is nothing to wait for, and asks for consent as ever", async () => {
    const e: Engine = liveEngine(start(() => e, bought));
    expect((await run(["set-kill-switch", "--engaged", "true", "--wait"], e)).code).toBe(2);
    expect((await run(["run-strategy-now", "--strategy-id", STRATEGY, "--timeout", "5s", "--yes"], e)).code).toBe(2);
    expect((await run(["run-strategy-now", "--strategy-id", STRATEGY, "--wait"], e)).code).toBe(3);
    expect(e.calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  });
  it("an answer is not lost with the watching", async () => {
    const e: Engine = liveEngine({
      "POST /api/executions/x1/retry": () => ({ body: buy() }),
      "GET /api/activity/feed": () => ({ status: 500, body: {} }),
    });
    const r = await run(["manage-execution", "--execution-id", "x1", "--action", "retry", "--yes", "--wait", "--json"], e);
    // Not 75: whoever repeats on that would do it twice.
    expect(r.code).toBe(5);
    expect(JSON.parse(r.out)).toMatchObject({ action: "retry", outcome: { ending: "unknown" } });
  });
  const go = (then: () => void) => ({
    ...start(() => liveEngine(), {}),
    [`POST /api/strategies/${STRATEGY}/run-now`]: () => (then(), { body: { executions: 1 } }),
  });
  const now = ["run-strategy-now", "--strategy-id", STRATEGY, "--yes"];
  it("a field that is not there never looks like a call that did nothing", async () => {
    const e: Engine = liveEngine(go(() => {}));
    const r = await run([...now, "--pick", "batchId"], e);
    expect([r.code, JSON.parse(r.out)]).toMatchObject([0, { executions: 1 }]);
    expect(r.err).toContain("not to be repeated");
    expect((await run([...now, "--pick", ","], e)).code).toBe(2);
    expect(e.calls.filter((c) => c.startsWith("POST"))).toHaveLength(1);
  });
  it("still going at the timeout is not an invitation to repeat it", async () => {
    const e: Engine = liveEngine(go(() => e.batch("b1", [buy()])));
    const r = await run([...now, "--wait", "--timeout", "1s", "--json"], e);
    expect(r.code).toBe(5);
    expect(JSON.parse(r.out)).toMatchObject({ outcome: { ending: "timeout" } });
  });
  it("interrupted, it still says what was accepted", async () => {
    let interrupt: (() => void) | undefined;
    const e: Engine = liveEngine(go(() => e.batch("b1", [buy()])));
    const going = run([...now, "--wait", "--json"], e, {
      onInterrupt: (l) => {
        interrupt = l;
        return () => {};
      },
    });
    await vi.waitFor(() => expect(e.streams.size).toBe(1));
    interrupt!();
    const r = await going;
    expect([r.code, JSON.parse(r.out)]).toMatchObject([130, { executions: 1, outcome: { ending: "stopped" } }]);
    expect(r.err).toContain("Accepted");
  });
  it("what went on before is not this command's", async () => {
    const e: Engine = liveEngine(
      go(() => {
        e.batch("mine", [buy({ id: "m1", batchId: "mine" })]);
        setTimeout(() => e.step("o1", { status: "failed", error: "No route" }), 40);
        setTimeout(() => e.step("m1", bought), 160);
      }),
    );
    e.batch("other", [buy({ id: "o1", batchId: "other" })]);
    e.batch("waits", [buy({ id: "w1", batchId: "waits" })]).wait = { reason: "market_closed", until: null, token: null };
    const r = await run([...now, "--wait", "--json"], e);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).outcome.operations.map((o: LiveItem) => o.id)).toEqual(["mine"]);
  });
  it("a deposit is followed by the buys made with it, not by whatever is bought", async () => {
    const e = liveEngine();
    const { end, items } = follow(e, {
      expect: true,
      start: async () => {
        e.batch("other", [buy({ id: "o1", batchId: "other", status: "failed" })]);
        e.batch("mine", [buy({ id: "m1", batchId: "mine" })]).deposit = "d1";
        setTimeout(() => e.step("m1", bought), 60);
        return targetFor({}, { deposit: { id: "d1", status: "confirmed" } });
      },
    });
    expect(await end).toMatchObject({ ending: "done", over: [{ id: "mine" }] });
    expect(new Set(items.map((i) => i.id))).toEqual(new Set(["mine"]));
  });
  it("a retry is judged by its own buy, and told once", async () => {
    const e: Engine = liveEngine({ ...go(() => {}), "POST /api/executions/x1/retry": () => ({ body: buy() }) });
    e.batch("b1", [buy(bought), buy({ id: "x2", status: "failed", error: "No route" })]);
    const r = await run(["manage-execution", "--execution-id", "x1", "--action", "retry", "--yes", "--wait", "--json"], e);
    expect([r.code, JSON.parse(r.out).outcome.operations.map((o: LiveItem) => o.id)]).toEqual([0, ["b1"]]);
  });
  it("knows what starts something, and the ids in an answer", () => {
    expect(startedBy({ name: "fund_strategy" }, { runNow: true })).toBe("before");
    expect(startedBy({ name: "fund_strategy" }, {})).toBeNull();
    expect(startedBy({ name: "manage_execution" }, { action: "cancel" })).toBeNull();
    expect(idsIn({ run: { batchId: "b", runId: "r" }, groupId: "g" })).toEqual(["b", "g"]);
    expect(idsIn(buy({ id: "e", batchId: null }))).toEqual(["e"]);
  });
});

describe("what a reading may miss", () => {
  const reader = (f: typeof fetch) => new Live(createClient(config, f), {});
  it("a sign-in that ended ends the watching", async () => {
    const e = liveEngine();
    e.batch("b1", [buy()]);
    let ended = false;
    const f = (async (u: string, i?: RequestInit) => (ended ? new Response("{}", { status: 401 }) : e.fetch(u, i))) as typeof fetch;
    const going = run(["watch", "--until-done"], e, { fetch: f });
    await vi.waitFor(() => expect(e.streams.size).toBe(1));
    ended = true;
    e.step("x1", { status: "quoted" });
    const r = await going;
    expect(r.code).toBe(4);
  });
  it("what the engine lists no longer does not stay for ever", async () => {
    const e = liveEngine();
    e.single(buy({ id: "s1", kind: "withdraw", batchId: null }));
    let gone = false;
    const live = reader((async (u: string, i?: RequestInit) =>
      gone && String(u).includes("/feed") ? new Response(JSON.stringify({ items: [], total: 0 })) : e.fetch(u, i)) as typeof fetch);
    await live.read();
    expect(live.going).toHaveLength(1);
    gone = true;
    await live.read();
    expect([live.going, live.last?.state]).toEqual([[], "stopped"]);
    live.stop();
  });
  it("a long history that comes into sight is not news, whatever happens to what is followed", async () => {
    const at = (hoursAgo: number) => new Date(Date.parse("2026-12-24T00:00:00Z") - hoursAgo * 3_600_000).toISOString();
    const send = (id: string, status: string, hoursAgo: number) =>
      buy({ id, kind: "withdraw", batchId: null, status, error: status === "failed" ? "no" : null, createdAt: at(hoursAgo), updatedAt: at(hoursAgo) });
    // 450: more than the feed gives a first look, and more than is remembered as told.
    const past = Array.from({ length: 450 }, (_, i) => send(`old${i}`, i % 10 ? "confirmed" : "failed", i + 1));
    const e = liveEngine();
    let list = [send("mine", "pending", 0), ...past];
    const over: string[] = [];
    const live = new Live(
      createClient(config, (async (u: string, i?: RequestInit) => {
        const url = new URL(String(u));
        if (!url.pathname.endsWith("/feed")) return e.fetch(u, i);
        const page = list.slice(0, Number(url.searchParams.get("limit")));
        return new Response(JSON.stringify({ items: page.map((x) => ({ kind: "execution", at: x.createdAt, execution: x })), total: list.length }));
      }) as typeof fetch),
      {},
      { over: (i) => over.push(`${i.id} ${i.state}`) },
    );
    await live.read();
    // Pushed out of the newest by 60 sends that came and went, it is still found further down.
    const fresh = Array.from({ length: 60 }, (_, i) => send(`new${i}`, "confirmed", -1));
    list = [...fresh.slice(0, 45), ...list];
    await live.read();
    list = [...fresh.slice(45), ...list];
    await live.read();
    expect(live.going.map((i) => i.id)).toEqual(["mine"]);
    expect(over.filter((x) => !x.startsWith("new"))).toEqual([]);
    expect(over).toHaveLength(60);
    // Gone from the feed altogether: that alone is told.
    list = list.filter((x) => x.id !== "mine");
    await live.read();
    await live.read();
    expect(over.slice(60)).toEqual(["mine stopped"]);
    live.stop();
  });
  it("a send that waits for the vault waits, and says for what", async () => {
    const e = liveEngine();
    e.single(buy({ id: "s1", kind: "withdraw", batchId: null, error: "Waiting for the vault to be unlocked" }));
    const live = reader(e.fetch);
    await live.read();
    expect(live.going[0]).toMatchObject({ state: "waiting", wait: { reason: "vault" } });
    live.stop();
  });
  it("money a strategy moves itself, or that has not arrived, is no deposit", async () => {
    const deposit = {
      id: "d1",
      walletId: "w1",
      chain: "mock",
      asset: "native",
      symbol: "mUSD",
      decimals: 6,
      amount: "5000000",
      usdValue: 5,
      txHash: "0x1",
      logIndex: 0,
      blockNumber: "1",
      fromAddress: null,

      status: "confirmed",
      simulated: true,
      detectedAt: "2026-12-24T00:12:56.520Z",
    };
    let now: object[] = [];
    const e = liveEngine({
      "GET /api/activity/feed": () => ({ body: { items: now.map((d) => ({ kind: "deposit", at: deposit.detectedAt, deposit: d })), total: now.length } }),
    });
    const seen: string[] = [];
    const live = new Live(createClient(config, e.fetch), {}, { change: (i) => seen.push(i.id) });
    await live.read();
    now = [{ ...deposit, id: "lane", lane: { moveId: null } }, { ...deposit, id: "early", status: "pending" }, deposit];
    await live.read();
    expect(seen).toEqual(["d1"]);
    live.stop();
  });
});

describe("the live screen", () => {
  const item = (over: Partial<LiveItem> = {}): LiveItem => ({
    type: "batch",
    id: "b1",
    title: "Weekly mix",
    strategyId: null,
    chain: "ethereum",
    mode: "live",
    state: "going",
    usdValue: 60,
    startedAt: "2026-12-24T00:00:00Z",
    finishedAt: null,
    bought: 1,
    total: 2,
    wait: null,
    error: null,
    legs: [
      {
        executionId: "x1",
        kind: "auto_buy",
        token: "0xa",
        symbol: "日本AVERYLONG",
        status: "confirmed",
        usdValue: 36,
        amountOut: "0.1",
        atLeast: true,
        txHash: null,
        feeUsd: null,
        error: null,
        dvfCode: null,
      },
      {
        executionId: "x2",
        kind: "auto_buy",
        token: "0xb",
        symbol: "mETH",
        status: "submitted",
        usdValue: 24,
        amountOut: null,
        atLeast: false,
        txHash: null,
        feeUsd: null,
        error: null,
        dvfCode: null,
      },
    ],
    ...over,
  });
  const scene = { going: [item(), item({ id: "b2" }), item({ id: "b3" })], last: null, since: () => 0, away: false, about: null };
  it("fits any window, and says how much more there is", () => {
    for (const env of [{}, { NO_COLOR: "1" }, { TERM: "xterm-256color" }])
      for (const columns of [40, 71, 72, 100, 200])
        for (let now = 0; now < 1_000; now += 130) for (const l of liveView(theme(env), scene, columns, 24, now)) expect(width(l)).toBeLessThanOrEqual(columns);
    expect(liveView(theme({}), scene, 100, 20, 0).join("\n")).toContain("and 1 more under way");
  });
  it("says real money, the steps in words and what is only guaranteed", () => {
    const text = itemView(theme({ NO_COLOR: "1" }), item(), scene, 100, 5_000)
      .join("\n")
      .replace(/\x1b\[\d+m/g, "");
    for (const part of ["LIVE", "confirming 5s", "at least 0.1", "1 of 2 bought"]) expect(text).toContain(part);
  });
  it("a long name is cut, real money never is", () => {
    for (const columns of [40, 60, 79]) {
      const head = itemView(theme({ NO_COLOR: "1" }), item({ title: "x".repeat(60), chain: "ethereum" }), scene, columns, 0)[0]!;
      expect(head).toContain("LIVE");
      expect(head).toContain("ethereum");
    }
  });
  it("stands still with DIVERSIFY_REDUCED_MOTION", () => {
    const t = theme({ TERM: "xterm-256color", DIVERSIFY_REDUCED_MOTION: "1" });
    const at = (now: number) => itemView(t, item({ finishedAt: "2026-12-24T00:00:09Z", state: "partial" }), { since: () => now }, 100, now);
    expect(at(0)).toEqual(at(777));
    expect(shimmer(t, "Working", 0)).toBe(shimmer(t, "Working", 480));
  });
  it("moves only while something is being done: not when idle, not when it waits", () => {
    const moving = theme({ TERM: "xterm-256color" });
    const view = (going: LiveItem[], now: number) =>
      liveView(moving, { ...scene, going, since: () => null, act: (mood, at) => ({ mood, ms: at }) }, 100, 24, now).filter((l) => !l.includes(" of 2 bought"));
    const waiting = item({ state: "waiting", wait: { reason: "market_closed", until: null, token: "0xa" } });
    for (const now of [80, 400, 777, 1_460, 1_950, 60_000]) {
      expect(view([], now)).toEqual(view([], 0));
      expect(view([waiting], now)).toEqual(view([waiting], 0));
    }
    expect(view([item()], 480)).not.toEqual(view([item()], 0));
    // The mascot too, not only the spinner: its rows are the first after the empty one.
    expect(view([item()], 1_600).slice(1, 5)).not.toEqual(view([item()], 0).slice(1, 5));
    expect(shimmer(moving, "Working", 0)).not.toBe(shimmer(moving, "Working", 480));
  });
});
