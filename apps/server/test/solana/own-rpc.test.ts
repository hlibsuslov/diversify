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
import { withRpcPriority, type RpcPriority } from "../../src/lib/rpc-priority.ts";
import { addr, json, parsedMint, parsedTokenAccount, rpcContext, USDC } from "./helpers.ts";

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

  it("sends go to the own one at most once a second, the others to a public one without waiting", async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const { ask, calls } = pool([OWN, PUB, PUB2]);
    await Promise.all(Array.from({ length: 4 }, () => ask(0, "sendTransaction")));
    expect(calls.filter((u) => u === OWN)).toHaveLength(1);
    expect(calls).toHaveLength(4);
    expect(await ask(0)).toBe(OWN); // other requests are not held to the sends' pace
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await ask(0, "sendTransaction")).toBe(OWN);
  });

  it("a send still goes to the own one when no public one answers", async () => {
    const { ask } = pool([OWN, PUB], new Set([PUB]));
    await ask(0, "sendTransaction");
    expect(await ask(0, "sendTransaction")).toBe(OWN);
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

describe("an idle engine with an own endpoint beside the public ones", () => {
  it("sends the own one nothing: scans, looks and timers go to the public ones", async () => {
    const hosts = new Map<string, Map<string, number>>();
    const answers: Record<string, (params: unknown[]) => unknown> = {
      getSlot: () => 1_000 + Math.floor((Date.now() % 1e9) / 400),
      getBalance: () => rpcContext(0),
      getTokenAccountsByOwner: ([, filter]) => {
        // USDC is on the wallet, the basket's token has no account yet: buying it needs rent, which a wallet without SOL can't pay.
        const { mint } = filter as { mint?: string };
        return rpcContext(mint === USDC ? [{ pubkey: addr(30), account: parsedTokenAccount({ mint, owner: addr(1), amount: 10n ** 9n }) }] : []);
      },
      getSignaturesForAddress: () => [],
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
      }),
    );
    const server = await buildServer(app);
    const post = async <T>(url: string, payload: object): Promise<T> => {
      const res = await server.inject({ method: "POST", url, payload });
      if (res.statusCode >= 300) throw new Error(`${url}: ${res.body}`);
      return res.json() as T;
    };
    try {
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
      for (let i = 0; i < 3; i++) {
        const w = await post<Wallet>("/api/wallets", { mode: "generate", chain: "solana", label: `W${i}` });
        const s = await post<{ id: string }>("/api/strategies", {
          name: `S${i}`,
          enabled: true,
          walletId: w.id,
          percentBps: 10_000,
          triggerAssets: [USDC],
          allocation: { mode: "basket", basketId: basket.id },
          schedule: i === 0 ? { mode: "threshold", minBatchUsd: 1_000 } : { mode: "per_deposit" },
          maxAssetsPerBuy: "all",
          executionMode: "adaptive",
          maxFeePct: 5,
          minLiquidityUsd: null,
        });
        // A pot that accumulates: the scheduler looks at it every few seconds, and nobody waits.
        app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: USDC, amount: "5000000" });
      }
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
      vi.useRealTimers();
      await server.close();
      await app.drain(0);
      app.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
