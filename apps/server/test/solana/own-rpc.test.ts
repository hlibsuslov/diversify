import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from "@solana/kit";
import type { Wallet } from "@diversify/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { createApp } from "../../src/app.ts";
import { RpcPool } from "../../src/chains/solana/driver.ts";
import { loadConfig } from "../../src/config.ts";
import { asScan, withRpcPriority, type RpcPriority } from "../../src/lib/rpc-priority.ts";
import { addr, driver, json, parsedMint, parsedTokenAccount, parsedTx, rpcContext, sig, sigInfo, USDC } from "./helpers.ts";

/** An own endpoint (a metered key) beside public ones: who is asked first, by how urgent the request is. */

const OWN = "https://own.example/";
const PUB = "https://solana.publicnode.com/";
const PUB2 = "https://api.mainnet-beta.solana.com/";

const limited = () => new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: "x", statusCode: 429 });

function pool(urls: string[], down: Set<string> = new Set()) {
  const calls: string[] = [];
  const p = new RpcPool(urls, {
    random: () => 0.5,
    retryBaseMs: 0,
    minIntervalMs: 0,
    create: (url) =>
      (async () => {
        calls.push(url);
        if (down.has(url)) throw limited();
        return { result: url };
      }) as never,
  });
  const ask = async (priority: RpcPriority, method = "getBalance") =>
    ((await withRpcPriority(priority, () => p.transport({ payload: { method } } as never))) as { result: string }).result;
  return { p, calls, ask };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an own endpoint beside public ones", () => {
  it("takes what a person or a buy waits for, and leaves the scans to the public ones", async () => {
    const { ask } = pool([PUB, OWN, PUB2]);
    for (const priority of [0, 1] as const) for (let i = 0; i < 4; i++) expect(await ask(priority)).toBe(OWN);
    for (const priority of [2, 3] as const) for (let i = 0; i < 4; i++) expect([PUB, PUB2]).toContain(await ask(priority));
  });

  it("falls back to the public ones for a buy, and to the own one for a scan only when no public one can answer", async () => {
    const down = new Set([OWN]);
    const a = pool([OWN, PUB, PUB2], down);
    expect([PUB, PUB2]).toContain(await a.ask(0));
    down.clear();
    down.add(PUB);
    down.add(PUB2);
    const b = pool([OWN, PUB, PUB2], down);
    expect(await b.ask(2)).toBe(OWN);
    expect(b.calls).toHaveLength(3);
  });

  it.each([
    ["only own ones", ["https://own.example/", "https://own2.example/"]],
    ["only public ones", [PUB, PUB2]],
  ])("a list of %s goes round as before, whatever the priority", async (_name, urls) => {
    const { ask } = pool(urls);
    for (const priority of [0, 2] as const) expect([await ask(priority), await ask(priority)].sort()).toEqual([...urls].sort());
  });

  it("quick looks stop only when what they would go to is limited", async () => {
    const down = new Set([PUB]);
    const a = pool([OWN, PUB], down);
    await a.ask(2); // the public one limits, the own one answers
    expect(a.p.limitedRecently(0)).toBe(false); // confirmations go to the own one
    expect(a.p.limitedRecently(2)).toBe(true); // a look for deposits would spill onto the own one

    const b = pool([OWN, PUB], new Set([OWN]));
    await b.ask(0); // the own one limits, the public one answers
    expect(b.p.limitedRecently(0)).toBe(false);
    expect(b.p.limitedRecently(2)).toBe(false);

    const c = pool([OWN, PUB], new Set([OWN, PUB]));
    await c.ask(0).catch(() => undefined);
    expect(c.p.limitedRecently(0)).toBe(true);

    const d = pool([PUB, PUB2], new Set([PUB]));
    await d.ask(0);
    await d.ask(0);
    expect(d.p.limitedRecently(0)).toBe(true); // one kind of endpoint: any limit counts, as before
  });

  it("an exhausted quota (429 for days) is asked a few times an hour, and costs no waiting", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { ask, calls } = pool([OWN, PUB, PUB2], new Set([OWN]));
    for (let i = 0; i < 3_600; i++) {
      expect([PUB, PUB2]).toContain(await ask(i % 2 === 0 ? 0 : 1));
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(calls.filter((u) => u === OWN).length).toBeLessThan(20);
  });
});

/** The whole engine over one own and two public endpoints, with `strategies` pots that wait. */
async function engine(strategies: number, o: { env?: Record<string, string>; blocked?: (host: string, method: string) => boolean } = {}) {
  const payments: { to: string; slot: number; signature: string }[] = [];
  const hosts = new Map<string, Map<string, number>>();
  const answers: Record<string, (params: unknown[]) => unknown> = {
    getSlot: () => 1_000 + Math.floor((Date.now() % 1e9) / 400),
    getBalance: () => rpcContext(0),
    getTokenAccountsByOwner: ([, filter]) => {
      // USDC is on the wallet, the basket's token has no account yet: buying it needs rent, which a wallet without SOL can't pay.
      const { mint } = filter as { mint?: string };
      return rpcContext(mint === USDC ? [{ pubkey: addr(30), account: parsedTokenAccount({ mint, owner: addr(1), amount: 10n ** 9n }) }] : []);
    },
    getSignaturesForAddress: ([address, config]) => {
      const all = payments.filter((p) => p.to === address).reverse();
      const known = all.findIndex((p) => p.signature === (config as { until?: string }).until);
      return (known < 0 ? all : all.slice(0, known)).map((p) => sigInfo(p.signature, p.slot));
    },
    getTransaction: ([signature]) => {
      const p = payments.find((x) => x.signature === signature)!;
      return parsedTx({ slot: p.slot, blockTime: Math.floor(Date.now() / 1000), signers: [addr(2)], others: [p.to], pre: [10e9, 0], post: [9e9, 1e9 - 5_000] });
    },
    getMultipleAccounts: ([list]) => rpcContext((list as string[]).map(() => null)),
    getAccountInfo: () => rpcContext(parsedMint()),
    getMinimumBalanceForRentExemption: () => 2_039_280,
  };
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (![OWN, PUB, PUB2].includes(url.href)) return json({ error: "not faked" }, 503);
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params?: unknown[] };
    const methods = hosts.get(url.href) ?? new Map<string, number>();
    methods.set(body.method, (methods.get(body.method) ?? 0) + 1);
    hosts.set(url.href, methods);
    if (o.blocked?.(url.href, body.method)) return json({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Request blocked" } }, 403);
    const result = answers[body.method]?.(body.params ?? []);
    return json({ jsonrpc: "2.0", id: body.id, ...(result === undefined ? { error: { code: -32601, message: "not faked" } } : { result }) });
  });

  const dir = mkdtempSync(join(tmpdir(), "diversify-own-"));
  const app = await createApp(
    loadConfig({
      DIVERSIFY_DATA_DIR: dir,
      DIVERSIFY_CHAINS: "solana",
      DIVERSIFY_AUTH: "none",
      DIVERSIFY_RPC_SOLANA: [OWN, PUB, PUB2].join(","),
      DIVERSIFY_LOG_LEVEL: "error",
      ...o.env,
    }),
  );
  const server = await buildServer(app);
  const post = async <T>(url: string, payload: object): Promise<T> => {
    const res = await server.inject({ method: "POST", url, payload });
    if (res.statusCode >= 300) throw new Error(`${url}: ${res.body}`);
    return res.json() as T;
  };
  vi.spyOn(app.prices, "valueUsd").mockImplementation(async (_c, asset, amount) => (asset === USDC ? Number(amount) / 1e6 : (Number(amount) / 1e9) * 150));
  // Jupiter's part of a fee estimate, so that planning goes on to the wallet's balance.
  vi.spyOn(app.chains.get("solana"), "estimateSwapFee").mockResolvedValue(10_000n);
  await post("/api/vault/init", { password: "correct horse battery staple" });
  // No refill of SOL out of the deposit: the pot waits for the owner instead of buying.
  app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: false } });
  const token = addr(100);
  for (const [address, symbol] of [
    [USDC, "USDC"],
    [token, "T"],
  ] as const) {
    app.store.upsertTokenSeed({ chain: "solana", address, symbol, name: symbol, decimals: 6, logoUrl: null, source: "test", verified: true, tags: [] });
    app.store.setTokenRisk("solana", address, { level: "low", flags: [], checkedAt: new Date().toISOString() });
  }
  const basket = await post<{ id: string }>("/api/baskets", { name: "B", chain: "solana", items: [{ token, weightBps: 10_000 }] });
  for (let i = 0; i < strategies; i++) {
    const w = await post<Wallet>("/api/wallets", { mode: "generate", chain: "solana", label: `W${i}` });
    const s = await post<{ id: string }>("/api/strategies", {
      name: `S${i}`,
      enabled: true,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [USDC],
      allocation: { mode: "basket", basketId: basket.id },
      schedule: i === 0 && strategies > 1 ? { mode: "threshold", minBatchUsd: 1_000 } : { mode: "per_deposit" },
      maxAssetsPerBuy: "all",
      executionMode: "adaptive",
      maxFeePct: 5,
      minLiquidityUsd: null,
    });
    // A pot that accumulates: the scheduler looks at it every few seconds, and nobody waits.
    app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: USDC, amount: "5000000" });
  }
  const end = async () => {
    vi.useRealTimers();
    await server.close();
    await app.drain(0);
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  };
  const pay = (to: string) => payments.push({ to, slot: 1_000 + Math.floor((Date.now() % 1e9) / 400), signature: sig(40 + payments.length) });
  return { app, hosts, pay, end };
}

describe("an idle engine with an own endpoint beside the public ones", () => {
  it("a pot's look stays urgent for a while after it first waited: what made it wait may pass, and then a buy waits", async () => {
    const { app, end } = await engine(1);
    try {
      const { currentRpcPriority } = await import("../../src/lib/rpc-priority.ts");
      const seen: number[] = [];
      // A fee estimate that fails: a wait that may pass at any look.
      vi.spyOn(app.chains.get("solana"), "estimateSwapFee").mockImplementation(async () => {
        seen.push(currentRpcPriority());
        throw new Error("not answered");
      });
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
      const lookAt = async (afterMs: number) => {
        vi.setSystemTime(Date.now() + afterMs);
        seen.length = 0;
        await app.scheduler.tick();
        return [...new Set(seen)];
      };
      expect(await lookAt(0)).toEqual([1]);
      expect(await lookAt(10_000)).toEqual([1]);
      expect(await lookAt(5 * 60_000)).toEqual([2]);
    } finally {
      await end();
    }
  });

  it("sends the own one nothing: scans, looks and timers go to the public ones", async () => {
    const { app, hosts, end } = await engine(3);
    try {
      vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
      await app.start();
      await vi.advanceTimersByTimeAsync(15 * 60_000); // past what a start asks: the fast rate, and each pot looked at for the first time
      hosts.clear();
      await vi.advanceTimersByTimeAsync(60 * 60_000);

      const own = Object.fromEntries(hosts.get(OWN) ?? []);
      const total = (url: string) => [...(hosts.get(url)?.values() ?? [])].reduce((a, b) => a + b, 0);
      const monthly = total(OWN) * 24 * 30;
      console.log(`idle, 3 wallets, per hour: own ${total(OWN)} (${monthly} a month), public ${total(PUB) + total(PUB2)}`);
      expect(own).toEqual({});
      expect(total(PUB) + total(PUB2)).toBeGreaterThan(100);
    } finally {
      await end();
    }
  });
});

describe("deposit scans that no public node carries", () => {
  it.each([
    ["the token accounts only", (host: string, method: string) => host !== OWN && method === "getTokenAccountsByOwner", 45_000],
    ["everything", (host: string) => host !== OWN, 90_000],
  ])(
    "slow down on the own one and never stop: %s refused for 2 h, 3 wallets, a scan every 4 s",
    async (_name, blocked, within) => {
      const { app, hosts, pay, end } = await engine(3, { blocked, env: { DIVERSIFY_POLL_IDLE_MS: "4000" } });
      try {
        vi.useFakeTimers({ now: Date.now(), toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        const wallets = app.store.listWallets().filter((w) => w.role === "deposit");
        const found = () => app.store.listDeposits({ limit: 100, offset: 0 }).items.length;
        app.monitor.start();
        const from = Date.now();
        await vi.advanceTimersByTimeAsync(60_000);
        const took: number[] = [];
        for (let i = 0; Date.now() - from < 2 * 3_600_000; i++) {
          pay(wallets[i % 3]!.address);
          const paid = Date.now();
          while (found() <= i && Date.now() - paid < 10 * 60_000) await vi.advanceTimersByTimeAsync(500);
          took.push(Date.now() - paid);
          await vi.advanceTimersByTimeAsync(3 * 60_000 + i * 1_700);
        }
        const own = [...(hosts.get(OWN)?.values() ?? [])].reduce((a, b) => a + b, 0);
        expect(took.length).toBeGreaterThan(20);
        expect(Math.max(...took)).toBeLessThan(within);
        expect(own).toBeLessThan(200 + 2 * 600 + 100);
        expect(app.store.listEvents({ type: "monitor.slow", limit: 10 })).toHaveLength(1);
        // One the owner asks for does not wait.
        const rescan = app.monitor.rescan(wallets[0]!);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await rescan).toBe(true);
      } finally {
        await end();
      }
    },
    60_000,
  );
});

const HELIUS_PER_SECOND = 10;
/** Endpoints behind the real driver and its transport: the own one refuses past 10 requests in a second, as the free plan does. */
function network(answer: (host: string, method: string, params: unknown[], signal: AbortSignal) => Response | Promise<Response> | undefined = () => undefined) {
  const calls: { host: string; method: string; at: number }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init: RequestInit = {}) => {
    const host = new URL(String(input)).host;
    const body = JSON.parse(String(init.body)) as { id: number; method: string; params?: unknown[] };
    const at = Date.now();
    const recent = calls.filter((c) => c.host === host && c.at > at - 1_000).length;
    calls.push({ host, method: body.method, at });
    if (host === "own.example" && recent >= HELIUS_PER_SECOND) return json({ error: "Too many requests" }, 429);
    const signal = init.signal as AbortSignal;
    return (await answer(host, body.method, body.params ?? [], signal)) ?? json({ jsonrpc: "2.0", id: body.id, result: host });
  });
  return calls;
}
const tieredDriver = () => driver({ rpcUrl: OWN, fallbackRpcUrls: [PUB, PUB2] });
type Driver = ReturnType<typeof tieredDriver>;
const rpcAsk = async (d: Driver, method: string, params: unknown[] = [], signal?: AbortSignal) =>
  (await d.rpcPool.transport({ payload: { jsonrpc: "2.0", id: "1", method, params }, ...(signal ? { signal } : {}) } as never)) as {
    result?: unknown;
    error?: { code: unknown };
  };
const send = (d: Driver, resend: boolean) => rpcAsk(d, "sendTransaction", ["tx", { skipPreflight: resend }]);
/** A request that is never answered: it ends only when its signal does. */
const hangs = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
/** AbortSignal.timeout on the simulated clock. */
function fakeAbortTimeouts() {
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const c = new AbortController();
    setTimeout(() => c.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")), ms);
    return c.signal;
  });
}

describe("a busy own endpoint", () => {
  it("is paced under 10 a second from the start, and a long queue spills to the public nodes", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const calls = network();
    const d = tieredDriver();
    void Promise.all(Array.from({ length: 11 }, () => rpcAsk(d, "getBalance")));
    await vi.advanceTimersByTimeAsync(2_000);
    const start = Date.now();
    let end = 0;
    const all = Promise.all(Array.from({ length: 150 }, () => rpcAsk(d, "getBalance"))).then(() => (end = Date.now()));
    await vi.advanceTimersByTimeAsync(120_000);
    await all;
    process.stdout.write(`150 urgent requests: ${end - start} ms\n`);
    expect(end - start).toBeLessThan(5_000);
    expect(d.rpcPool.status("solana")[0]!.rateLimitedUntil).toBeNull();
    expect(d.rpcPool.limitedRecently(0)).toBe(false);
    expect(calls.filter((c) => c.host === "own.example").length).toBeGreaterThan(5);
  });
});

describe("sends with an own endpoint", () => {
  it("first sends take the own slot, a second apart, and only resends go to public nodes", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const calls = network();
    const d = tieredDriver();
    const all = Promise.all([send(d, true), send(d, true), send(d, false), send(d, false), send(d, false), send(d, false)]);
    await vi.advanceTimersByTimeAsync(10_000);
    const answered = (await all).map((r) => r.result);
    expect(answered.slice(2)).toEqual(Array(4).fill("own.example"));
    expect(answered.slice(0, 2)).not.toContain("own.example");
    const own = calls.filter((c) => c.host === "own.example").map((c) => c.at);
    expect(own.slice(1).every((at, i) => at - own[i]! >= 1_000)).toBe(true);
  });

  it("a first send does not wait longer for the own slot than a failed preflight would cost", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    network();
    const d = tieredDriver();
    const start = Date.now();
    const done: number[] = [];
    const all = Promise.all(Array.from({ length: 8 }, () => send(d, false).then(() => done.push(Date.now() - start))));
    await vi.advanceTimersByTimeAsync(20_000);
    await all;
    expect(Math.max(...done)).toBeLessThanOrEqual(4_000);
  });

  it("a first send falls back to the own one when no public node answers, however long the own queue", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    network((host) => (host === "own.example" ? undefined : json({ error: "x" }, 503)));
    const d = tieredDriver();
    const all = Promise.all(Array.from({ length: 8 }, () => send(d, false)));
    await vi.advanceTimersByTimeAsync(30_000);
    expect((await all).map((r) => r.result)).toEqual(Array(8).fill("own.example"));
  });

  it("other requests are not held to the sends' pace", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    network();
    const d = tieredDriver();
    void send(d, false);
    let res: unknown = null;
    void rpcAsk(d, "getBalance").then((r) => (res = r.result));
    await vi.advanceTimersByTimeAsync(200);
    expect(res).toBe("own.example");
  });

  it("a resend goes to the own one when no public node answers", async () => {
    const d = tieredDriver();
    network((host) => (host === "own.example" ? undefined : json({ error: "x" }, 503)));
    expect((await send(d, true)).result).toBe("own.example");
  });
});

describe("an endpoint that hangs", () => {
  it.each(["getBalance", "getSignaturesForAddress", "sendTransaction"])("is left for the next one well within the request's 30 s (%s)", async (method) => {
    vi.useFakeTimers({ now: 1_000_000 });
    fakeAbortTimeouts();
    network((host, _m, _p, signal) => (host === "own.example" ? hangs(signal) : undefined));
    const d = tieredDriver();
    let res: unknown = null;
    void rpcAsk(d, method, [], AbortSignal.timeout(30_000)).then((r) => (res = r.result));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(res).not.toBeNull();
    // A heavy method may just be slow there: cutting it says nothing about the node.
    expect(d.rpcPool.status("solana")[0]!.consecutiveFailures).toBe(method === "getSignaturesForAddress" ? 0 : 1);
  });

  it("does not fail a heavy method that every node is slow to answer, nor mark those nodes as failed", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    fakeAbortTimeouts();
    network(
      (_host, _m, _p, signal) =>
        new Promise((resolve, reject) => {
          setTimeout(() => resolve(json({ jsonrpc: "2.0", id: "1", result: "slow" })), 15_000);
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const d = tieredDriver();
    for (let i = 0; i < 8; i++) {
      let res: unknown = null;
      void rpcAsk(d, "getSignaturesForAddress", [], AbortSignal.timeout(30_000)).then(
        (r) => (res = r.result),
        (err: unknown) => (res = err),
      );
      await vi.advanceTimersByTimeAsync(31_000);
      expect(res).toBe("slow");
    }
    expect(d.rpcPool.status("solana").map((s) => s.consecutiveFailures)).toEqual([0, 0, 0]);
  });

  it("does not cut off a slow node that is the only one left", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    fakeAbortTimeouts();
    network((host, _m, _p, signal) => {
      if (host !== "own.example") return json({ error: "x" }, 503);
      return new Promise((resolve, reject) => {
        setTimeout(() => resolve(json({ jsonrpc: "2.0", id: "1", result: "slow" })), 20_000);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const d = driver({ rpcUrl: OWN });
    let res: unknown = null;
    void rpcAsk(d, "getTokenAccountsByOwner", [], AbortSignal.timeout(30_000)).then((r) => (res = r.result));
    await vi.advanceTimersByTimeAsync(25_000);
    expect(res).toBe("slow");
  });

  it("an attempt the request's own end cut short does not count against the endpoint", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    fakeAbortTimeouts();
    network((_host, _m, _p, signal) => hangs(signal));
    const d = tieredDriver();
    let failed = false;
    void rpcAsk(d, "getBalance", [], AbortSignal.timeout(1_000)).catch(() => (failed = true));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(failed).toBe(true);
    expect(d.rpcPool.status("solana").map((s) => s.consecutiveFailures)).toEqual([0, 0, 0]);
  });
});

describe("an exhausted quota answered as a JSON-RPC error", () => {
  it.each([
    { code: -32429, message: "max usage reached" },
    { code: -32005, message: "x" },
  ])("moves to the next endpoint ($code)", async (error) => {
    network((host) => (host === "own.example" ? json({ jsonrpc: "2.0", id: "1", error }) : undefined));
    expect((await rpcAsk(tieredDriver(), "getBalance")).result).not.toBeUndefined();
  });
});

/** 2026-12-23: a 20-token buy took 4 min 46 s, and a deposit 29 s to be seen, behind cooldowns longer than the limits that caused them. */
describe("a rate limit costs no more than it has to", () => {
  const refuse = (headers: Record<string, string> = {}) => {
    const res = json({ error: "Too many requests" }, 429);
    for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
    return res;
  };
  const scanMethods: Record<string, (params: unknown[]) => unknown> = {
    getTokenAccountsByOwner: () => rpcContext([]),
    getSignaturesForAddress: () => [],
  };

  it("requests refused together are one limit: the endpoint is back in a second", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let limitedNow = true;
    network(async (host): Promise<Response> => {
      if (host !== "own.example" || !limitedNow) return json({ jsonrpc: "2.0", id: "1", result: host });
      await new Promise((r) => setTimeout(r, 800)); // all of them are on their way before the first is refused
      return refuse();
    });
    const d = tieredDriver();
    const all = Promise.all(Array.from({ length: 5 }, () => rpcAsk(d, "getBalance")));
    await vi.advanceTimersByTimeAsync(3_000);
    await all;
    limitedNow = false;
    const own = d.rpcPool.status("solana")[0]!;
    expect([own.consecutiveFailures, own.openUntil, own.rateLimitedUntil]).toEqual([1, null, null]);
    const again = rpcAsk(d, "getBalance");
    await vi.advanceTimersByTimeAsync(200);
    expect((await again).result).toBe("own.example");
  });

  it("a limit on one method leaves the endpoint's other methods, and the look for deposits, alone", async () => {
    const calls = network((host, method) => {
      if (host === "solana.publicnode.com") return json({ error: "Request blocked" }, method === "getTokenAccountsByOwner" ? 403 : 503);
      return host === "api.mainnet-beta.solana.com" && method === "getTokenAccountsByOwner"
        ? refuse({ "retry-after": "10", "x-ratelimit-method-remaining": "-3" })
        : undefined;
    });
    const d = tieredDriver();
    const scan = (method: string) => withRpcPriority(2, () => rpcAsk(d, method));
    expect((await scan("getTokenAccountsByOwner")).result).toBe("own.example");
    expect((await scan("getSlot")).result).toBe("api.mainnet-beta.solana.com");
    expect(d.rpcPool.limitedRecently(2)).toBe(false);
    // And that method is not asked of it again meanwhile.
    await scan("getTokenAccountsByOwner");
    expect(calls.filter((c) => c.host === "api.mainnet-beta.solana.com" && c.method === "getTokenAccountsByOwner")).toHaveLength(1);
  });

  it("a deposit scan the public nodes refuse waits out two seconds of the own one's limit instead of failing", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let ownLimited = true;
    network((host, method, params) => {
      if (host !== "own.example") return refuse({ "retry-after": "10" });
      if (ownLimited) return refuse({ "retry-after": "2" });
      return json({ jsonrpc: "2.0", id: "1", result: scanMethods[method]?.(params) ?? null });
    });
    const d = tieredDriver();
    const limit = rpcAsk(d, "getBalance").catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    ownLimited = false;
    let scanned = false;
    const scan = d.scanDeposits(addr(1), null, 10n).then(() => (scanned = true));
    await vi.advanceTimersByTimeAsync(5_000);
    await scan;
    expect(scanned).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    await limit;
  });

  const publicBlocked = () => network((host) => (host === "own.example" ? undefined : json({ error: "Request blocked" }, 403)));
  const ownTimes = (calls: { host: string; at: number }[]) => calls.filter((c) => c.host === "own.example").map((c) => c.at);

  it("background requests to the own one leave half a second apart", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const calls = publicBlocked();
    const d = tieredDriver();
    const all = Promise.all(Array.from({ length: 10 }, () => withRpcPriority(2, () => rpcAsk(d, "getSlot"))));
    await vi.advanceTimersByTimeAsync(20_000);
    await all;
    const at = ownTimes(calls);
    expect(at).toHaveLength(10);
    expect(Math.min(...at.slice(1).map((t, i) => t - at[i]!))).toBeGreaterThanOrEqual(490);
  });

  it("other background work takes 200 an hour of the own one, 30 requests in a row at least; a scan is not refused with it", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const calls = publicBlocked();
    const d = tieredDriver();
    const answered: boolean[] = [];
    for (let i = 0; i < 1_800; i++) {
      void withRpcPriority(2, () => rpcAsk(d, "getSlot")).then(
        () => answered.push(true),
        () => answered.push(false),
      );
      await vi.advanceTimersByTimeAsync(2_000);
    }
    await vi.advanceTimersByTimeAsync(5_000);
    expect(ownTimes(calls).length).toBeLessThanOrEqual(260);
    const runs = answered
      .map((a) => (a ? "y" : "n"))
      .join("")
      .match(/ny{30,}/g);
    expect(runs?.length).toBeGreaterThan(2);
    expect((await asScan(() => rpcAsk(d, "getSlot"))).result).toBe("own.example");
  });

  it("one endpoint asked alone counts too, and only a scan leaves a limited method alone there", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    let limitedNow = true;
    const calls = network((host) =>
      host === "api.mainnet-beta.solana.com" && limitedNow ? refuse({ "retry-after": "10", "x-ratelimit-method-remaining": "0" }) : undefined,
    );
    const d = tieredDriver();
    const alone = (i: number) => d.rpcPool.single(i, Date.now() + 30_000)({ payload: { jsonrpc: "2.0", id: "1", method: "getSlot", params: [] } } as never);
    await expect(alone(2)).rejects.toThrow();
    limitedNow = false;
    await expect(asScan(() => alone(2))).rejects.toThrow(/rate limiting getSlot/);
    const proof = withRpcPriority(2, () => alone(2)); // it takes any answer it can get
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(proof).resolves.toBeDefined();
    const before = calls.length;
    const many = asScan(async () => {
      for (let i = 0; i < 230; i++) await alone(0);
    });
    await vi.advanceTimersByTimeAsync(60_000);
    await many;
    expect(calls.length - before).toBe(230);
    expect(d.scanPauseMs(0)).toBeGreaterThan(0);
    // Nothing of the own one was needed since: the public ones carry the scans again.
    expect(d.scanPauseMs(Date.now())).toBe(0);
  });

  it("a refused send leaves the own one's other methods alone", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    network((host, method) => (host === "own.example" && method === "sendTransaction" ? refuse() : undefined));
    const d = tieredDriver();
    const sent = send(d, false);
    await vi.advanceTimersByTimeAsync(500);
    expect((await sent).result).not.toBe("own.example");
    const read = rpcAsk(d, "getBalance");
    await vi.advanceTimersByTimeAsync(300);
    expect((await read).result).toBe("own.example");
  });

  it("a clock set back does not hold sends up", async () => {
    vi.useFakeTimers({ now: 10_000_000 });
    network();
    const d = tieredDriver();
    const first = send(d, false);
    await vi.advanceTimersByTimeAsync(500);
    await first;
    vi.setSystemTime(Date.now() - 600_000);
    let result: unknown = null;
    void send(d, false).then((x) => (result = x.result));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(result).toBe("own.example");
  });

  it("sends held up by the endpoint's queue still leave a second apart", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const calls = network();
    const d = tieredDriver();
    const all = Promise.all([...Array.from({ length: 8 }, () => rpcAsk(d, "getBalance")), send(d, false), send(d, false)]);
    await vi.advanceTimersByTimeAsync(10_000);
    await all;
    const [first, second] = calls.filter((c) => c.method === "sendTransaction").map((c) => c.at);
    expect(second! - first!).toBeGreaterThanOrEqual(1_000);
  });
});

describe("a node that refuses what somebody waits for", () => {
  it("is said in the log once in ten minutes, with how often, and not for background scans", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
    const said: [string, number][] = [];
    const p = new RpcPool([OWN, PUB], {
      retryBaseMs: 0,
      minIntervalMs: 0,
      onLimited: (label, refused) => said.push([label, refused]),
      create: (url) =>
        (async () => {
          if (url === OWN) throw limited();
          return { result: url };
        }) as never,
    });
    const ask = (priority: RpcPriority) => withRpcPriority(priority, () => p.transport({ payload: { method: "getBalance" } } as never));
    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
    await ask(2);
    later(60_000);
    expect(said).toEqual([]);
    // The own node refuses, the public one answers: nothing failed, and yet every read took longer.
    for (let i = 0; i < 4; i++) {
      await ask(1);
      later(60_000);
    }
    expect(said).toEqual([["own.example", 1]]);
    later(10 * 60_000);
    await ask(0);
    expect(said).toEqual([
      ["own.example", 1],
      ["own.example", 4],
    ]);
  });
});
