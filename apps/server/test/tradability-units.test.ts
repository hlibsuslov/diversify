import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { NO_FILL_STATUSES } from "@diversify/shared";
import { NoRouteError } from "../src/chains/evm/errors.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { VenueUnavailableError } from "../src/chains/venue.ts";
import { loadConfig } from "../src/config.ts";
import { Operations } from "../src/engine/operations.ts";
import { assessTradability, lastTradability } from "../src/engine/tradability.ts";

// The edges of the tradability check and of background operations.

const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
let dir: string;
let app: App;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-tradability-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  await app.catalog.ensure("mock", mBTC); // assessments read catalog tokens only
});
afterEach(() => {
  vi.restoreAllMocks();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const assess = (sizesUsd: number[], maxImpactBps?: number) =>
  assessTradability(app, { chain: "mock", token: mBTC, sizesUsd, ...(maxImpactBps ? { maxImpactBps } : {}) });

describe("assessTradability", () => {
  it("a size below the stablecoin's smallest unit is UNKNOWN, never quoted", async () => {
    const quote = vi.spyOn(app.chains.mock, "quote");
    const t = await assess([0.0000001]);
    expect(t.sizes[0]).toMatchObject({ status: "UNKNOWN", buy: null });
    expect(quote).not.toHaveBeenCalled();
    expect(t.maxTradableUsd).toBeNull();
  });

  it("a halted token is HALTED at every size", async () => {
    await app.catalog.ensure("mock", mBTC);
    app.store.setTokenStock("mock", mBTC, {
      provider: "xstocks",
      ticker: "BTC",
      isin: null,
      halted: true,
      multiplier: 1,
      referencePriceUsd: null,
      referenceAt: null,
    });
    const t = await assess([1, 10]);
    expect(t.sizes.map((s) => s.status)).toEqual(["HALTED", "HALTED"]);
  });

  it("a buy that returns nothing is INSUFFICIENT_LIQUIDITY", async () => {
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), expectedOut: 0n }));
    expect((await assess([1])).sizes[0]).toMatchObject({ status: "INSUFFICIENT_LIQUIDITY" });
  });

  it("over the impact limit is EXCESSIVE_PRICE_IMPACT; between 1% and the limit, or when the way out can't be quoted, WITH_LIMITS", async () => {
    const real = app.chains.mock.quote.bind(app.chains.mock);
    let impact = 500;
    let sellFails = false;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      if (req.assetIn === mBTC && sellFails) throw new JupiterError("Jupiter rate limit reached (HTTP 429)", 429, null);
      return { ...(await real(req)), priceImpactBps: req.assetIn === mBTC ? 1 : impact };
    });
    expect((await assess([1])).sizes[0]!.status).toBe("EXCESSIVE_PRICE_IMPACT");
    impact = 150;
    expect((await assess([1])).sizes[0]!.status).toBe("TRADABLE_WITH_LIMITS");
    impact = 10;
    sellFails = true;
    expect((await assess([1])).sizes[0]).toMatchObject({ status: "TRADABLE_WITH_LIMITS", reason: expect.stringMatching(/way out couldn't be quoted/) });
  });

  it("names a venue that quotes what the executable route can't, and a closed market from the venue's message", async () => {
    Object.assign(app.chains.mock, {
      readOnlyQuotes: async () => [{ source: "jupiter-order", router: "okx", amountOut: 5n, priceImpactBps: 20, error: null }],
    });
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new JupiterError("Jupiter quote failed (HTTP 400): no routes", 400, "NO_ROUTES_FOUND"));
    const t = await assess([1]);
    expect(t.sizes[0]).toMatchObject({ status: "NO_BUY_ROUTE", reason: expect.stringMatching(/jupiter-order quotes it \(not executable here\)/) });
    expect(t.sizes[0]!.alternatives[0]).toMatchObject({ executable: false, amountOut: "5" });

    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new Error("Trading is not available outside of market hours"));
    expect((await assess([1])).sizes[0]!.status).toBe("MARKET_CLOSED");
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new Error("something odd"));
    expect((await assess([1])).sizes[0]!.status).toBe("UNKNOWN");
  });

  it("names the venue that produced the executable quote, and an alternative the settings would buy through", async () => {
    Object.assign(app.chains.mock, {
      readOnlyQuotes: async () => [{ source: "jupiter-order", router: "jupiterz", amountOut: 5n, priceImpactBps: 20, error: null, executable: true }],
    });
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), venue: "jupiter-order" }));
    const ok = await assess([1]);
    expect(ok.sizes[0]!.buy).toMatchObject({ source: "jupiter-order", executable: true });
    expect(ok.sizes[0]!.alternatives[0]).toMatchObject({ executable: true });

    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new JupiterError("Jupiter quote failed (HTTP 400): no routes", 400, "NO_ROUTES_FOUND"));
    expect((await assess([1])).sizes[0]!.reason).toMatch(/jupiter-order quotes it \(executable with the venue on, when the wallet is funded\)/);
  });

  it("a quote without a venue is Metis' when its DEX is Jupiter, and an alternative without an amount shows why", async () => {
    Object.assign(app.chains.mock, {
      readOnlyQuotes: async () => [
        { source: "jupiter-order", router: null, amountOut: null, priceImpactBps: null, error: "Trading is not available outside of market hours" },
      ],
    });
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), dex: "jupiter" }));
    const t = await assess([1]);
    expect(t.sizes[0]!.buy).toMatchObject({ source: "jupiter-metis", executable: true });
    expect(t.sizes[0]!.alternatives).toEqual([
      {
        source: "jupiter-order",
        router: null,
        executable: false,
        amountOut: null,
        priceImpactBps: null,
        error: "Trading is not available outside of market hours",
      },
    ]);
  });

  it("shows KyberSwap's market-maker depth beside a pinned route that has none, executable only with the venue on", async () => {
    const kyber = (executable: boolean) => ({
      source: "kyberswap",
      router: "lunarbase, pmm-1",
      amountOut: 9_963n,
      priceImpactBps: 17,
      error: null,
      executable,
    });
    const real = app.chains.mock.quote.bind(app.chains.mock);
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [kyber(false)] });
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new NoRouteError("no route for this token"));
    const off = await assess([1]);
    expect(off.sizes[0]).toMatchObject({ status: "NO_BUY_ROUTE", reason: expect.stringMatching(/kyberswap quotes it \(not executable here\)/) });
    expect(off.sizes[0]!.alternatives).toEqual([
      { source: "kyberswap", router: "lunarbase, pmm-1", executable: false, amountOut: "9963", priceImpactBps: 17, error: null },
    ]);

    // With the venue on the buy itself goes through it: that quote is the executable one.
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [kyber(true)] });
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), venue: "kyberswap" }));
    const on = await assess([1]);
    expect(on.sizes[0]!.buy).toMatchObject({ source: "kyberswap", executable: true });
    expect(on.sizes[0]!.status).toBe("TRADABLE");
  });

  it("a venue that could not answer makes a size not measured, never 'no liquidity'", async () => {
    const down = {
      source: "kyberswap",
      router: null,
      amountOut: null,
      priceImpactBps: null,
      error: "KyberSwap rate limit reached (HTTP 429)",
      unavailable: true,
    };
    const noRoute = {
      source: "kyberswap",
      router: null,
      amountOut: null,
      priceImpactBps: null,
      error: "KyberSwap /api/v1/routes failed (HTTP 400, code 4008): route not found",
    };
    const none = () => vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new NoRouteError("no route for this token"));

    // The pinned routes have none and Kyber could not be reached: nothing is known.
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [down] });
    none();
    const unknown = (await assess([1])).sizes[0]!;
    expect(unknown).toMatchObject({ status: "PROVIDER_UNAVAILABLE", reason: expect.stringMatching(/kyberswap could not be reached/) });
    expect(NO_FILL_STATUSES.has(unknown.status)).toBe(false);

    // Kyber answered that it has nothing either: that is a measurement.
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [noRoute] });
    none();
    expect((await assess([1])).sizes[0]!.status).toBe("NO_BUY_ROUTE");

    // The venue is on, and its outage is the buy's error: infrastructure, not an asset that cannot be bought.
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [] });
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new VenueUnavailableError("KyberSwap rate limit reached (HTTP 429)"));
    expect((await assess([1])).sizes[0]).toMatchObject({ status: "PROVIDER_UNAVAILABLE" });

    // An outage of the venue changes nothing when the pinned route fills the size.
    Object.assign(app.chains.mock, { readOnlyQuotes: async () => [down] });
    expect((await assess([1])).sizes[0]).toMatchObject({ status: "TRADABLE", alternatives: [{ source: "kyberswap", amountOut: null }] });
  });

  it("assesses only catalog tokens: a read-only key can't make the engine import or store arbitrary addresses", async () => {
    const { NotInCatalogError } = await import("../src/engine/tradability.ts");
    await expect(assessTradability(app, { chain: "mock", token: "0x00000000000000000000000000000000000dead1", sizesUsd: [1] })).rejects.toBeInstanceOf(
      NotInCatalogError,
    );
    expect(app.store.getToken("mock", "0x00000000000000000000000000000000000dead1")).toBeNull();
  });

  it("a failing read-only venue costs its own line, not the assessment", async () => {
    Object.assign(app.chains.mock, {
      readOnlyQuotes: async () => {
        throw new Error("venue\u0000 down");
      },
    });
    const t = await assess([1]);
    expect(t.sizes[0]).toMatchObject({ status: "TRADABLE", alternatives: [{ executable: false, amountOut: null, error: expect.stringMatching(/down/) }] });
  });

  it("waits while a buy is due, so quotes never starve execution", async () => {
    const due = vi.spyOn(app.store, "executionsByStatus").mockReturnValueOnce([{ status: "quoted", nextAttemptAt: 0 }] as never);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pending = assess([1]);
    await vi.advanceTimersByTimeAsync(3_000);
    const t = await pending;
    vi.useRealTimers();
    expect(due).toHaveBeenCalledTimes(2);
    expect(t.sizes[0]!.status).toBe("TRADABLE");
  });

  it("a round trip that loses most of the money is EXCESSIVE_PRICE_IMPACT even when the quoted impact is tiny (HPEx, live)", async () => {
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      const q = await real(req);
      return req.assetIn === mBTC ? { ...q, expectedOut: q.expectedOut / 100n, priceImpactBps: 2 } : { ...q, priceImpactBps: 2 };
    });
    const t = await assess([10]);
    expect(t.sizes[0]).toMatchObject({
      status: "EXCESSIVE_PRICE_IMPACT",
      reason: expect.stringMatching(/selling it straight back returns 1\.\d% of the input/),
    });
    expect(t.maxTradableUsd).toBeNull();
  });

  it("keeps the last assessment, by normalized address", async () => {
    const t = await assess([1]);
    expect(lastTradability(app.store, "mock", mBTC.toUpperCase().replace("0X", "0x"))?.checkedAt).toBe(t.checkedAt);
  });
});

describe("Operations", () => {
  it("records progress, the result, and a failure", async () => {
    const ops = new Operations(app.store);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const op = ops.start("test", 2, async (step) => {
      step(1);
      await gate;
      return { ok: true };
    });
    await vi.waitFor(() => expect(ops.get(op.id)?.progress).toEqual({ done: 1, total: 2 }));
    release();
    await vi.waitFor(() => expect(ops.get(op.id)).toMatchObject({ status: "done", result: { ok: true }, progress: { done: 2, total: 2 } }));

    const bad = ops.start("test", 1, async () => {
      throw new Error("provider down");
    });
    await vi.waitFor(() => expect(ops.get(bad.id)).toMatchObject({ status: "failed", error: "provider down" }));
  });

  it("refuses a fourth at once, and after a restart an unfinished one reads interrupted, an old one is gone", async () => {
    const ops = new Operations(app.store);
    const never = () => new Promise<never>(() => {});
    const running = [ops.start("a", 1, never), ops.start("b", 1, never), ops.start("c", 1, never)];
    expect(() => ops.start("d", 1, never)).toThrow(/already running/);
    // One of a kind when asked: a second tradability run waits for the first (they share the venue's rate limit).
    const solo = new Operations(app.store);
    solo.start("tradability", 1, never, { maxOfKind: 1 });
    expect(() => solo.start("tradability", 1, never, { maxOfKind: 1 })).toThrow(/tradability operation is already running/);
    app.store.setKv("op:old", { ...running[0], id: "old", status: "done", updatedAt: "2020-01-01T00:00:00.000Z" });

    const after = new Operations(app.store);
    expect(after.get(running[0]!.id)).toMatchObject({ status: "interrupted" });
    expect(after.get("old")).toBeNull();
  });
});

describe("primary wallet, blocked addresses, withdrawals, benchmark edges", () => {
  it("blocked addresses on EVM-style and Solana chains", async () => {
    const { isBlockedAddress } = await import("../src/engine/primary-wallet.ts");
    expect(isBlockedAddress("mock", "0x0000000000000000000000000000000000000000")).toBe(true);
    expect(isBlockedAddress("ethereum", "0x000000000000000000000000000000000000dEaD")).toBe(true);
    expect(isBlockedAddress("solana", "11111111111111111111111111111111")).toBe(true);
    expect(isBlockedAddress("solana", "1nc1nerator11111111111111111111111111111111")).toBe(true);
    expect(isBlockedAddress("ethereum", "0x1234567890123456789012345678901234567890")).toBe(false);
  });

  it("set, read, clear; an unknown wallet or a wallet of another chain is refused", async () => {
    const { clearPrimary, getPrimary, PrimaryError, setPrimary, suggestPrimary } = await import("../src/engine/primary-wallet.ts");
    app.store.insertWallet({ id: "w1", chain: "mock", address: "0x00000000000000000000000000000000000000aa", label: "One", role: "deposit", secret: null });
    expect(suggestPrimary(app.store, "mock")).toBeNull(); // no key held: nothing to suggest
    expect(() => setPrimary(app.store, "mock", { walletId: "nope" })).toThrow(PrimaryError);
    expect(() => setPrimary(app.store, "ethereum", { walletId: "w1" })).toThrow(/No wallet/);
    expect(() => setPrimary(app.store, "mock", { address: "0x00000000000000000000000000000000000000bb" })).toThrow(/address book/);
    expect(setPrimary(app.store, "mock", { walletId: "w1" })).toMatchObject({ kind: "wallet", label: "One" });
    expect(getPrimary(app.store, "mock")?.walletId).toBe("w1");
    clearPrimary(app.store, "mock");
    expect(getPrimary(app.store, "mock")).toBeNull();
  });

  it("queueWithdrawal: the same key returns the first one", async () => {
    const { queueWithdrawal } = await import("../src/engine/withdrawals.ts");
    app.store.insertWallet({ id: "w2", chain: "mock", address: "0x00000000000000000000000000000000000000cc", label: "Two", role: "deposit", secret: null });
    const w = app.store.getWallet("w2")!;
    const t = { asset: mBTC, amount: "1", to: "0x00000000000000000000000000000000000000dd", idempotencyKey: "k-123456", mode: "paper" as const };
    const a = queueWithdrawal(app.store, app.bus, w, t);
    const b = queueWithdrawal(app.store, app.bus, w, t);
    expect(b).toEqual({ id: a.id, repeated: true, taken: [] });
  });

  it("a benchmark over the whole catalog (any class) counts a failed assessment as an error, not a status", async () => {
    const { runBenchmark, benchmarkReports } = await import("../src/engine/benchmark.ts");
    vi.spyOn(await import("../src/engine/tradability.ts"), "assessTradability").mockRejectedValueOnce(new Error("venue down"));
    const steps: number[] = [];
    const r = await runBenchmark(app, { chain: "mock", assetClass: "any", sample: 2, seed: 1, sizesUsd: [1] }, (n) => steps.push(n));
    expect(r.sampled).toBeGreaterThan(0);
    expect(r.errors).toBe(1);
    expect(steps.at(-1)).toBe(r.sampled);
    expect(benchmarkReports(app.store, "mock")[0]!.id).toBe(r.id);
  });
});
