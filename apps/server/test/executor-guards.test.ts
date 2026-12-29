import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAINS, NATIVE, type BridgePlan, type ChainKey, type Run, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS, MockDriver } from "../src/chains/mock/driver.ts";
import { ChainRegistry } from "../src/chains/registry.ts";
import type { ChainDriver, PreparedTx, SimulationResult, SwapQuote, VaultState, VaultSupport } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import { getBridgeOp, insertBridgeOp } from "../src/db/bridge-store.ts";
import { publicExecution, setVaultMeta, type ExecutionRow, type NewExecution } from "../src/db/store.ts";
import { BOOK_KEY } from "../src/engine/address-book.ts";
import { Executor, nativeFeeReserve } from "../src/engine/executor.ts";
import { walletAad } from "../src/vault/vault.ts";
import { JUPITER_V6, SwapSimulationError, programFailure } from "../src/chains/solana/program-error.ts";

/**
 * Every guard of the executor, each in both directions: one test where it fires (nothing is signed, or the money goes back to
 * the pot) and one where it lets a sound trade through. The engine is driven through its public API on the simulator chain;
 * "live" runs on a real network's code path (Sepolia) answered by an in-memory simulator, with outbound network refused.
 *
 * Apps are shared per block (the master-password KDF is slow): every test uses its own wallets and strategies, and the
 * afterEach below puts settings and simulator hooks back and closes whatever a test left open.
 */

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH, , mRUG] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111"; // in the address book
const STRANGER = "0x2222222222222222222222222222222222222222"; // never in the address book
const OWNER = "0x3333333333333333333333333333333333333333";
const FEE = 21_000n * 3_000_000_000n; // the simulator's fee per transaction
const usd = (n: number) => BigInt(n) * 10n ** 6n;
// Weekly: the scheduler never spends these pots on its own; each test queues the buy it needs.
const WEEKLY = { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 };
const OPEN = ["pending", "quoted", "simulated", "signed", "submitted"];

let app: App;
let server: FastifyInstance;
let defaults: ReturnType<App["store"]["getSettings"]>;
/** Sepolia's code path served by this in-memory simulator, so "live" never reaches a real chain. */
let testnet: MockDriver | null = null;
let seq = 0;

async function call<T>(method: "GET" | "POST" | "PATCH" | "PUT", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

function routeTestnet(): void {
  const sim = testnet;
  if (!sim) return;
  vi.spyOn(app.chains, "get").mockImplementation((chain) => (chain === "sepolia" ? sim : ChainRegistry.prototype.get.call(app.chains, chain)));
  vi.stubGlobal("fetch", (input: unknown) => {
    throw new Error(`no network in this test: fetch ${String(input)}`);
  });
}

function onApp(opts: { env?: Record<string, string>; testnet?: boolean } = {}): void {
  let dir = "";
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "diversify-executor-guards-"));
    testnet = opts.testnet ? new MockDriver() : null;
    const chains = opts.testnet ? "mock,sepolia" : "mock";
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: chains, DIVERSIFY_AUTH: "none", ...opts.env }));
    server = await buildServer(app);
    defaults = app.store.getSettings();
    routeTestnet();
    expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
    addToBook(opts.testnet ? "sepolia" : "mock", COLD);
  });
  beforeEach(routeTestnet);
  afterAll(async () => {
    await server.close();
    app.stop();
    rmSync(dir, { recursive: true, force: true });
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  app.store.updateSettings(defaults);
  const mock = app.chains.mock;
  mock.feeMultiplier = 1n;
  mock.failNextTxs = 0;
  mock.directUnsupported.clear();
  mock.recipientSetup.clear();
  delete (mock as unknown as { vault?: VaultSupport }).vault;
  // Nothing a test left open may be stepped by a later test's tick.
  app.store.db.prepare(`UPDATE executions SET status = 'cancelled' WHERE status IN (${OPEN.map(() => "?").join(",")})`).run(...OPEN);
  // A token a test set aside (no route, a halt, a thin pool) is available again for the next test.
  app.store.db.exec("DELETE FROM asset_status");
  // Reference prices: what one test's sources answered is not another's.
  app.catalog.references.clearCache();
  app.store.db.exec("DELETE FROM settings WHERE key LIKE 'refprice:%' OR key LIKE 'refmult:%'");
});

const sim = (chain: ChainKey): MockDriver => (chain === "mock" ? app.chains.mock : testnet!);

/** A wallet with its gas money (and any tokens), recorded by a scan before any strategy exists: nobody's pot. */
async function wallet(chain: ChainKey = "mock", holds: Record<string, bigint> = { [NATIVE]: E18 }): Promise<Wallet> {
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain, label: `Wallet ${++seq}` });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  for (const [asset, amount] of Object.entries(holds)) if (amount > 0n) sim(chain).injectDeposit(res.body.address, asset, amount);
  if (chain === "mock") await app.monitor.tick("mock");
  return res.body;
}

async function strategy(w: Wallet, patch: Record<string, unknown> = {}, items = [{ token: mBTC, weightBps: 10_000 }]): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Basket ${++seq}`, chain: w.chain, items });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: `Strategy ${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: WEEKLY,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** Queues an execution as the planner or the trade routes do (default: a manual buy of 0.1 coin of mBTC, $60). */
/** What a person asked for keeps the mode it was confirmed in (runMode), as every route that queues one stores it. */
function queue(w: { id: string; chain: ChainKey }, e: Partial<NewExecution> = {}): ExecutionRow {
  const confirmed = ["manual_buy", "withdraw"].includes(e.kind ?? "manual_buy") ? { runMode: app.store.getSettings().tradingMode } : {};
  const row = app.store.insertExecution({
    kind: "manual_buy",
    mode: "paper",
    status: "pending",
    chain: w.chain,
    walletId: w.id,
    depositId: null,
    strategyId: null,
    parentId: null,
    assetIn: NATIVE,
    assetOut: mBTC,
    amountIn: (E18 / 10n).toString(),
    toAddress: null,
    ...e,
    params: { ...confirmed, ...e.params },
  });
  expect(row).not.toBeNull();
  return row!;
}
const autoBuy = (w: Wallet, s: Strategy, e: Partial<NewExecution> = {}) => queue(w, { kind: "auto_buy", strategyId: s.id, ...e });
/**
 * Puts an address in the book as the address-book route stores it; that route's password check is tested elsewhere and
 * costs a KDF run.
 */
function addToBook(chain: ChainKey, address: string): void {
  const book = app.store.getKv<unknown[]>(BOOK_KEY) ?? [];
  app.store.setKv(BOOK_KEY, [...book, { id: randomUUID(), chain, address, label: `Recipient ${++seq}`, createdAt: new Date().toISOString() }]);
}
/** A fresh address in the book: its balances and the simulator's record of opened accounts start empty in every test and repeat. */
function recipient(): string {
  const address = `0x${randomBytes(20).toString("hex")}`;
  addToBook("mock", address);
  return address;
}
const drive = (id: string, steps?: number) => app.executor.drive(id, steps);
const logged = (type: string, id: string) => app.store.listEvents({ type, limit: 1000 }).filter((ev) => ev.data?.executionId === id);
const cooldown = (s: Strategy) => app.store.getKv<{ until: number; reason: string }>(`cooldown:${s.id}`);
/** What the simulator was given to sign, decoded. */
const signedPayload = (e: ExecutionRow, label = "swap") =>
  JSON.parse(Buffer.from(e.txs.find((t) => t.label === label)!.signed.raw, "base64").toString()) as { signer: string; to: string; amount?: string };

// =====================================================================================================================

describe("executor guards on the simulator chain", () => {
  onApp();

  describe("price impact over the limit", () => {
    it("refuses a manual buy over its limit: unsigned, nothing bought, and no pot to return the money to", async () => {
      const w = await wallet("mock", { [NATIVE]: 500n * E18 });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const e = queue(w, { amountIn: (400n * E18).toString(), params: { maxPriceImpactBps: 100 } }); // $240k into a $2M pool
      const done = await drive(e.id);
      expect(done.status).toBe("skipped");
      expect(done.error).toMatch(/^Price impact \d+\.\d\d% exceeds the 1\.00% limit$/);
      expect(app.store.hasReturnedCredit(e.id)).toBe(false);
      expect(sign).not.toHaveBeenCalled();
      expect(await app.chains.mock.getBalance(w.address, mBTC)).toBe(0n);
    });

    it("lets a manual buy within its limit through", async () => {
      const w = await wallet("mock", { [NATIVE]: 500n * E18 });
      const e = queue(w, { amountIn: E18.toString(), params: { maxPriceImpactBps: 100 } }); // $600: a few basis points
      const done = await drive(e.id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.priceImpactBps).toBeLessThanOrEqual(100);
    });
  });

  describe("an aggregator quote checked against our own prices", () => {
    const jupiter = (shrink: bigint) => {
      const real = app.chains.mock.quote.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
        const q = await real(req);
        return { ...q, dex: "jupiter", expectedOut: q.expectedOut / shrink, minOut: q.minOut / shrink };
      });
    };

    it("refuses a manual buy quoted far below what the input is worth, without a pot to return to", async () => {
      const w = await wallet();
      jupiter(10n);
      const sign = vi.spyOn(app.chains.mock, "sign");
      const e = queue(w, { params: { maxPriceImpactBps: 1_000 } });
      const done = await drive(e.id);
      expect(done.status).toBe("skipped");
      expect(done.error).toMatch(/^Quote pays \$\d+\.\d\d for \$60\.00, more than 10\.00% below our own prices$/);
      expect(app.store.hasReturnedCredit(e.id)).toBe(false);
      expect(sign).not.toHaveBeenCalled();
    });

    it("lets a fair quote through when we have no price of our own for the output: there is nothing to compare", async () => {
      const w = await wallet();
      jupiter(1n);
      const valueUsd = app.prices.valueUsd.bind(app.prices);
      vi.spyOn(app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => (asset === mBTC ? null : valueUsd(chain, asset, amount)));
      const done = await drive(queue(w).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.dex).toBe("jupiter");
    });
  });

  describe("the network fee grew since the batch was planned", () => {
    it("returns the leg to the pot, unsigned, and pauses the strategy", async () => {
      const w = await wallet();
      const s = await strategy(w); // maxFeePct 2
      const e = autoBuy(w, s);
      app.chains.mock.feeMultiplier = 1_000n; // ~$37.80 for a $60 buy
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(e.id);
      expect(done.status).toBe("skipped");
      expect(done.error).toBe("Deferred: fee ~$37.80 is too high for a $60.00 buy (over the 2% limit, $1.20); returned to the pot");
      expect(app.store.hasReturnedCredit(e.id)).toBe(true);
      expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([e.amountIn]);
      expect(cooldown(s)!.until).toBeGreaterThan(Date.now());
      expect(sign).not.toHaveBeenCalled();
    });

    it("holds the leg to the strategy's limit itself, not to twice it", async () => {
      const w = await wallet();
      const s = await strategy(w); // maxFeePct 2
      const e = autoBuy(w, s);
      app.chains.mock.feeMultiplier = 48n; // ~$1.81 for a $60 buy: 3%, which the guard used to allow (up to 4%)
      const done = await drive(e.id);
      expect(done.status).toBe("skipped");
      expect(done.error).toBe("Deferred: fee ~$1.81 is too high for a $60.00 buy (over the 2% limit, $1.20); returned to the pot");
      expect(app.store.hasReturnedCredit(e.id)).toBe(true);
    });

    it("lets a buy through just within the limit", async () => {
      const w = await wallet();
      const s = await strategy(w, { maxFeePct: 3.2 });
      app.chains.mock.feeMultiplier = 50n; // $1.89 for a $60 buy: 3.15%
      const done = await drive(autoBuy(w, s).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
    });

    it("counts the approval a buy paid with a token sends first", async () => {
      // A $3 buy of mUSD: the swap alone is 1.26% of it, with its approval 2.52%, over the 2% limit.
      const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(3) });
      const s = await strategy(w, { triggerAssets: [mUSD] });
      const e = autoBuy(w, s, { assetIn: mUSD, amountIn: usd(3).toString() });
      const done = await drive(e.id);
      expect(done.status).toBe("skipped");
      expect(done.error).toBe("Deferred: fee ~$0.076 is too high for a $3.00 buy (over the 2% limit, $0.060); returned to the pot");
      // Paid with the coin, the same buy needs no approval and goes through.
      const coinPaid = await drive(autoBuy(w, s, { amountIn: (E18 / 200n).toString() }).id); // $3
      expect(coinPaid.status, coinPaid.error ?? "").toBe("confirmed");
    });

    it("lets the buy through while the fee is a small share of it", async () => {
      const w = await wallet();
      const s = await strategy(w);
      const done = await drive(autoBuy(w, s).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(app.store.openCredits(s.id)).toEqual([]);
    });

    it("never takes a fee it can't estimate for zero: the buy goes back to the pot unsigned and the strategy waits a little", async () => {
      const w = await wallet();
      const s = await strategy(w);
      vi.spyOn(app.chains.mock, "estimateSwapFee").mockRejectedValue(new Error("rpc: fee history unavailable"));
      const done = await drive(autoBuy(w, s).id);
      expect(done.status).toBe("skipped");
      expect(done.error).toMatch(/network fee can't be estimated/);
      expect(done.txs).toHaveLength(0);
      expect(app.store.getKv(`cooldown:${s.id}`)).not.toBeNull();
    });
  });

  describe("USD limits (limits.ts)", () => {
    it("within the strategy's daily cap a buy goes through, shrunk to what is left of the day", async () => {
      const w = await wallet();
      const s = await strategy(w, { dailyCapUsd: 100 });
      const first = await drive(autoBuy(w, s).id);
      expect(first).toMatchObject({ status: "confirmed", usdValue: 60 });
      const second = await drive(autoBuy(w, s).id);
      expect(second.status, second.error ?? "").toBe("confirmed");
      expect(second.usdValue).toBeCloseTo(40, 6);
      expect(BigInt(second.amountIn)).toBeLessThan(E18 / 10n);
    });

    it("once the daily cap is reached a buy is skipped for good, not retried, and nothing is signed", async () => {
      const w = await wallet();
      const s = await strategy(w, { dailyCapUsd: 50 });
      expect((await drive(autoBuy(w, s).id)).usdValue).toBeCloseTo(50, 6);
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(autoBuy(w, s).id);
      expect(done).toMatchObject({ status: "skipped", error: "Deferred: Daily cap of $50 reached; returned to the pot", txs: [] });
      // The money is back in the pot once, and the strategy waits for the next UTC day instead of planning it again at once.
      expect(app.store.hasReturnedCredit(done.id)).toBe(true);
      expect(cooldown(s)!.until).toBeGreaterThan(Date.now());
      expect(sign).not.toHaveBeenCalled();
    });

    // A buy planned on one day to run on a later one (a stock leg planned while the US market is closed) spends on the later day,
    // so that day's caps must see it. The dates are past weekends, apart from each other: no other test's buys share their days.
    it("a buy planned on Saturday to run on Monday counts toward Monday's daily cap, not Saturday's", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-12-05T16:00:00Z")); // Saturday
      const w = await wallet();
      const s = await strategy(w, { dailyCapUsd: 100 });
      const delayed = autoBuy(w, s, { notBefore: "2026-12-07T14:30:00.000Z" });
      vi.setSystemTime(new Date("2026-12-07T15:00:00Z")); // Monday
      const monday = autoBuy(w, s);
      expect(await drive(delayed.id)).toMatchObject({ status: "confirmed", usdValue: 60 });
      const second = await drive(monday.id);
      expect(second.status, second.error ?? "").toBe("confirmed");
      expect(second.usdValue).toBeCloseTo(40, 6);
      expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(100, 6);
      vi.setSystemTime(new Date("2026-12-05T20:00:00Z"));
      expect(app.store.spentTodayUsd(s.id)).toBe(0);
    });

    it("the global daily cap sees a buy planned on Saturday on Monday too", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-11-21T16:00:00Z")); // Saturday
      const w = await wallet();
      const s = await strategy(w);
      const delayed = autoBuy(w, s, { notBefore: "2026-11-23T14:30:00.000Z" });
      vi.setSystemTime(new Date("2026-11-23T15:00:00Z")); // Monday
      // $100 on top of what that Monday has spent already: the global cap counts every strategy's buys, a repeat's included.
      app.store.updateSettings({ globalDailyCapUsd: app.store.spentTodayUsd() + 100 });
      expect(await drive(delayed.id)).toMatchObject({ status: "confirmed", usdValue: 60 });
      const manual = await drive(queue(w).id);
      expect(manual.status, manual.error ?? "").toBe("confirmed");
      expect(manual.usdValue).toBeCloseTo(40, 6);
    });

    it("the global max trade shrinks a manual buy", async () => {
      const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(100) });
      app.store.updateSettings({ globalMaxTradeUsd: 1 });
      const done = await drive(queue(w, { assetIn: mUSD, amountIn: usd(50).toString() }).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.usdValue).toBeCloseTo(1, 6);
      expect(done.amountIn).toBe(usd(1).toString());
    });

    it("a gas top-up is not held to the per-trade cap, but counts toward the daily cap like any buy", async () => {
      const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(100) });
      // Earlier tests in this file spent today too: the cap leaves this test $60 on top of that.
      const before = app.store.spentTodayUsd();
      app.store.updateSettings({ globalMaxTradeUsd: 1, globalDailyCapUsd: before + 60 });
      const done = await drive(queue(w, { kind: "gas_topup", assetIn: mUSD, assetOut: NATIVE, amountIn: usd(50).toString() }).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.amountIn).toBe(usd(50).toString());
      expect(app.store.spentTodayUsd() - before).toBeCloseTo(50, 6);
      // Only $10 of the day's $60 is left, for a buy and for another top-up alike.
      const next = await drive(queue(w, { kind: "gas_topup", assetIn: mUSD, assetOut: NATIVE, amountIn: usd(30).toString() }).id);
      expect(next.status, next.error ?? "").toBe("confirmed");
      expect(next.usdValue).toBeCloseTo(10, 6);
      expect(app.store.spentTodayUsd() - before).toBeCloseTo(60, 6);
    });

    it("a gas top-up runs under a quarter of the reserve while the coin pays for its own swap, and not below that", async () => {
      const reserve = BigInt(app.store.getSettings().gasReserve.mock ?? CHAINS.mock.defaultGasReserve);
      const driver = app.chains.mock;
      const swap = (await driver.estimateSwapFee("standard")) * 2n; // the approval and the swap
      expect(swap).toBeLessThan(reserve / 4n);
      const topUp = (w: Wallet) => drive(queue(w, { kind: "gas_topup", assetIn: mUSD, assetOut: NATIVE, amountIn: usd(5).toString() }).id);

      const w = await wallet("mock", { [NATIVE]: swap, [mUSD]: usd(100) });
      // Any other buy still waits for the coin.
      const buy = await drive(queue(w, { assetIn: mUSD, amountIn: usd(5).toString() }).id);
      expect(buy.status).toBe("skipped");
      expect(buy.error).toMatch(/^Not enough \w+ for network fees$/);
      const done = await topUp(w);
      expect(done.status, done.error ?? "").toBe("confirmed");

      const short = await topUp(await wallet("mock", { [NATIVE]: swap - 1n, [mUSD]: usd(100) }));
      expect(short.status).toBe("skipped");
      expect(short.error).toMatch(/^Not enough \w+ for network fees$/);
    });

    it("a buy planned before midnight and run after it counts toward the day it runs", async () => {
      const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(100) });
      vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-15T23:59:00Z") });
      try {
        app.store.updateSettings({ globalDailyCapUsd: 30 });
        const late = queue(w, { assetIn: mUSD, amountIn: usd(20).toString() });
        vi.setSystemTime(new Date("2026-12-16T00:01:00Z"));
        expect((await drive(late.id)).status).toBe("confirmed");
        expect(app.store.spentTodayUsd()).toBeCloseTo(20, 6);
        // The day's cap holds it and the next buy together.
        const next = await drive(queue(w, { assetIn: mUSD, amountIn: usd(20).toString() }).id);
        expect(next.usdValue).toBeCloseTo(10, 6);
      } finally {
        vi.useRealTimers();
      }
    });

    describe("the rent of the recipient's new account", () => {
      /** A direct buy paid with mUSD to a recipient whose account must be opened first; the coin itself has no price. */
      async function directWithRent() {
        const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(100) });
        const to = recipient();
        app.chains.mock.recipientSetup.add(to);
        const valueUsd = app.prices.valueUsd.bind(app.prices);
        vi.spyOn(app.prices, "valueUsd").mockImplementation(async (chain, asset, amount) => (asset === NATIVE ? null : valueUsd(chain, asset, amount)));
        const e = queue(w, { assetIn: mUSD, amountIn: usd(50).toString(), toAddress: to, params: { delivery: "direct_or_defer" } });
        return { to, e };
      }

      it("stops a capped buy when the rent can't be priced: retried later, nothing signed", async () => {
        const { to, e } = await directWithRent();
        app.store.updateSettings({ globalMaxTradeUsd: 1_000 });
        const sign = vi.spyOn(app.chains.mock, "sign");
        const done = await drive(e.id, 1);
        expect(done.status).toBe("pending");
        expect(done.error).toBe("USD price unavailable; USD limits can't be checked (retrying)");
        expect(sign).not.toHaveBeenCalled();
        expect(await app.chains.mock.getBalance(to, mBTC)).toBe(0n);
      });

      it("lets an uncapped buy through: without a USD limit the rent needs no price", async () => {
        const { to, e } = await directWithRent();
        const done = await drive(e.id);
        expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
        expect(done.txs.map((t) => t.label)).toEqual(["create-account", "approve", "swap"]);
        expect(await app.chains.mock.getBalance(to, mBTC)).toBe(BigInt(done.actualOut!));
      });
    });
  });

  describe("the strategy's minimum liquidity", () => {
    it("skips a buy from a pool below the minimum, unsigned", async () => {
      const w = await wallet();
      const s = await strategy(w, { minLiquidityUsd: 5_000_000 }); // the simulator's pools hold $2M
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(autoBuy(w, s).id);
      expect(done).toMatchObject({ status: "skipped", error: "Deferred: Liquidity $2,000,000 is below the $5,000,000 minimum; returned to the pot" });
      expect(sign).not.toHaveBeenCalled();
    });

    it("skips a buy whose liquidity nobody can tell", async () => {
      const w = await wallet();
      const s = await strategy(w, { minLiquidityUsd: 1_000 });
      const real = app.chains.mock.quote.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), liquidityUsd: null }));
      const done = await drive(autoBuy(w, s).id);
      expect(done).toMatchObject({ status: "skipped", error: "Deferred: Liquidity unknown; strategy requires a minimum; returned to the pot" });
      // Missing data is not a thin pool: a short wait, classed as a data problem.
      expect(app.store.getAssetStatus("mock", mBTC)).toMatchObject({ reasonCode: "liquidity_unknown", errorClass: "infrastructure" });
    });

    it("lets a buy from a deep enough pool through", async () => {
      const w = await wallet();
      const s = await strategy(w, { minLiquidityUsd: 1_000_000 });
      const done = await drive(autoBuy(w, s).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
    });
  });

  describe("who the swap pays", () => {
    const rewrite = (change: (tx: PreparedTx) => PreparedTx) => {
      const build = app.chains.mock.buildSwap.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (q, wallet, recipient, o) =>
        (await build(q, wallet, recipient, o)).map((t) => (t.label === "swap" ? change(t) : t)),
      );
    };

    it("never signs a buy for the wallet whose swap would pay someone else", async () => {
      const w = await wallet();
      rewrite((t) => ({ ...t, recipient: STRANGER, payload: { ...(t.payload as object), to: STRANGER } }));
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(w).id);
      expect(done.status).toBe("failed");
      expect(done.error).toBe(`The swap would pay ${STRANGER}, not ${w.address}; not signing`);
      expect(sign).not.toHaveBeenCalled();
      expect(await app.chains.mock.getBalance(STRANGER, mBTC)).toBe(0n);
    });

    it("lets a swap that doesn't name its recipient through when it is bought to the wallet itself", async () => {
      const w = await wallet();
      rewrite(({ recipient: _dropped, ...t }) => t);
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "confirmed", delivery: "none" });
      expect(await app.chains.mock.getBalance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    });
  });

  describe("a direct route that fails for another reason", () => {
    it("is retried, never taken for a route that can't pay the recipient: nothing is bought to the wallet instead", async () => {
      const w = await wallet();
      const build = app.chains.mock.buildSwap.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "buildSwap").mockImplementation(async (q, wallet, recipient, o) => {
        if (recipient !== wallet) throw new Error("rpc: connection reset");
        return build(q, wallet, recipient, o);
      });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const e = queue(w, { toAddress: COLD, params: { delivery: "direct_or_forward" } }); // a fallback would be allowed
      const done = await drive(e.id, 1);
      expect(done.status).toBe("pending");
      expect(done.error).toBe("rpc: connection reset (retrying)");
      expect(vi.mocked(app.chains.mock.buildSwap).mock.calls.map((c) => c[2])).toEqual([COLD]);
      expect(sign).not.toHaveBeenCalled();
    });
  });

  describe("venues beyond the pinned route", () => {
    it("tells the driver when a buy is to be delivered directly, and when it is not", async () => {
      const w = await wallet();
      const quote = vi.spyOn(app.chains.mock, "quote");
      await drive(queue(w, { toAddress: COLD, params: { delivery: "direct_or_forward" } }).id);
      await drive(queue(w, { toAddress: COLD, params: { delivery: "forward" } }).id);
      await drive(queue(w).id);
      expect(quote.mock.calls.map((c) => c[0].directDelivery)).toEqual([true, false, false]);
    });

    it("keeps the id a venue reports when it sends a transaction as the transaction's hash, from then on", async () => {
      // A venue that lands the transaction itself (Jupiter's /execute) learns the id only then; the simulator answers by the id it signed.
      const w = await wallet();
      let signedHash = "";
      const driver: ChainDriver = app.chains.mock;
      const broadcast = driver.broadcast.bind(driver);
      vi.spyOn(driver, "broadcast").mockImplementation(async (signed) => {
        signedHash = signed.hash;
        await broadcast(signed);
        return { hash: "landed-by-the-venue" };
      });
      const status = app.chains.mock.getTxStatus.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "getTxStatus").mockImplementation((signed, watch) =>
        status({ ...signed, hash: signed.hash === "landed-by-the-venue" ? signedHash : signed.hash }, watch),
      );
      const done = await drive(queue(w).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.txHash).toBe("landed-by-the-venue");
      expect(done.txs.map((t) => t.signed.hash)).toEqual(["landed-by-the-venue"]);
    });
  });

  describe("a direct delivery short of the guaranteed minimum (a token that charges a transfer fee)", () => {
    const deliveredShare = (pct: bigint) => {
      const real = app.chains.mock.getTxStatus.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "getTxStatus").mockImplementation(async (signed, watch) => {
        const s = await real(signed, watch);
        return s.state === "confirmed" && s.amountOut ? { ...s, amountOut: (s.amountOut * pct) / 100n } : s;
      });
    };

    it("is recorded at what the recipient really received, with a warning", async () => {
      const w = await wallet();
      deliveredShare(90n); // the token kept 10%; slippage allowed 1%
      const to = recipient();
      const e = queue(w, { toAddress: to, params: { delivery: "direct_or_defer" } });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
      expect(BigInt(done.actualOut!)).toBeLessThan(BigInt(done.minOut!));
      // The simulator's pool paid in full; what the trade records is the share the recipient was measured to receive.
      expect(BigInt(done.actualOut!)).toBe(((await app.chains.mock.getBalance(to, mBTC)) * 90n) / 100n);
      const [warning, ...more] = logged("executor.short_delivery", e.id);
      expect(more).toEqual([]);
      expect(warning).toMatchObject({ level: "warn" });
      expect(warning!.message).toMatch(/below the guaranteed minimum .*transfer fee/);
    });

    it("stays quiet when the recipient received at least the minimum", async () => {
      const w = await wallet();
      deliveredShare(100n);
      const e = queue(w, { toAddress: COLD, params: { delivery: "direct_or_defer" } });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "confirmed", delivery: "direct" });
      expect(logged("executor.short_delivery", e.id)).toEqual([]);
    });
  });

  describe("tokenized stocks", () => {
    // mETH is the stock of this file (the simulator prices it at ~$3,600); no other test buys it.
    const asStock = async (stock: { halted?: boolean; referencePriceUsd?: number }) => {
      await app.catalog.ensure("mock", mETH);
      app.store.setTokenStock("mock", mETH, {
        provider: "xstocks",
        ticker: "METH",
        isin: null,
        halted: stock.halted ?? false,
        multiplier: null,
        referencePriceUsd: stock.referencePriceUsd ?? 3_600,
        referenceAt: new Date().toISOString(),
      });
    };
    const stockStrategy = (w: Wallet, maxPremiumPct: number | null = 2) =>
      strategy(w, { stockRules: { tradingHours: "any", maxPremiumPct } }, [{ token: mETH, weightBps: 10_000 }]);

    it("a halted stock is never bought: an automatic buy goes back to the pot, unsigned", async () => {
      const w = await wallet();
      const s = await stockStrategy(w);
      await asStock({ halted: true });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const e = autoBuy(w, s, { assetOut: mETH });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "skipped", error: "Deferred: METH: the issuer halted trading; returned to the pot" });
      expect(app.store.hasReturnedCredit(e.id)).toBe(true);
      expect(sign).not.toHaveBeenCalled();
    });

    it("a halted stock is never bought by hand either", async () => {
      const w = await wallet();
      await asStock({ halted: true });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const e = queue(w, { assetOut: mETH });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "skipped", error: "METH: the issuer halted trading" });
      expect(app.store.hasReturnedCredit(e.id)).toBe(false);
      expect(sign).not.toHaveBeenCalled();
    });

    it("a stock that trades is bought", async () => {
      const w = await wallet();
      await asStock({ halted: false });
      const done = await drive(queue(w, { assetOut: mETH }).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(await app.chains.mock.getBalance(w.address, mETH)).toBe(BigInt(done.actualOut!));
    });

    it("without a reference share price the premium can't be checked: back to the pot", async () => {
      const w = await wallet();
      const s = await stockStrategy(w);
      await asStock({});
      vi.spyOn(app.catalog, "stockReference").mockResolvedValue(null); // the issuer's price feed is down
      const e = autoBuy(w, s, { assetOut: mETH });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "skipped", error: "Deferred: METH: no reference share price to check the premium; returned to the pot" });
      expect(app.store.hasReturnedCredit(e.id)).toBe(true);
    });

    describe("a bStock: Binance's list says how many shares one token is", () => {
      // The issuer's price API gives no quote time: its quote counts as the share price only while the US session is open.
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-16T15:00:00Z")); // a Wednesday, 10:00 in New York
      });
      /** mETH listed as a bStock; Binance's list gives its multiplier, or fails (null), and xStocks quotes its share. */
      const asBStock = async (multiplier: string | null, sharePriceUsd: number) => {
        await app.catalog.ensure("mock", mETH);
        app.store.setTokenStock("mock", mETH, {
          provider: "bstocks",
          ticker: "METH",
          isin: null,
          halted: false,
          multiplier: 1,
          referencePriceUsd: null,
          referenceAt: null,
        });
        vi.stubGlobal("fetch", async (input: unknown) => {
          const url = String(input);
          if (url.startsWith("https://www.binance.com/")) {
            return multiplier === null
              ? new Response(null, { status: 503 })
              : Response.json({ data: [{ chainId: "56", contractAddress: mETH, symbol: "METHB", ticker: "METH", type: 3, multiplier, d: 18 }] });
          }
          if (url === "https://api.xstocks.fi/api/v2/public/assets/METHx/price-data") return Response.json({ quote: sharePriceUsd });
          throw new Error(`no such request in this test: ${url}`);
        });
      };

      it("an eighth of a share per token: ~$3,600 a token is ~$28,800 a share, far above a $20,000 share, so back to the pot", async () => {
        const w = await wallet();
        const s = await stockStrategy(w);
        await asBStock("0.125", 20_000);
        const sign = vi.spyOn(app.chains.mock, "sign");
        const e = autoBuy(w, s, { assetOut: mETH });
        const done = await drive(e.id);
        expect(done.status).toBe("skipped");
        expect(done.error).toMatch(/^Deferred: METH: DEX price is 4\d\.\d\d% above the share price \(\$20000\.00\), limit 2%; returned to the pot$/);
        expect(app.store.hasReturnedCredit(e.id)).toBe(true);
        expect(sign).not.toHaveBeenCalled();
      });

      it("the same token at a $30,000 share is a fair price: bought", async () => {
        const w = await wallet();
        const s = await stockStrategy(w);
        await asBStock("0.125", 30_000);
        const done = await drive(autoBuy(w, s, { assetOut: mETH }).id);
        expect(done.status, done.error ?? "").toBe("confirmed");
      });

      it("when the list can't say, the premium can't be checked: back to the pot", async () => {
        const w = await wallet();
        const s = await stockStrategy(w);
        await asBStock(null, 3_600);
        const e = autoBuy(w, s, { assetOut: mETH });
        const done = await drive(e.id);
        expect(done).toMatchObject({ status: "skipped", error: "Deferred: METH: no reference share price to check the premium; returned to the pot" });
        expect(app.store.hasReturnedCredit(e.id)).toBe(true);
      });
    });

    it("a strategy without a premium limit buys whatever the premium", async () => {
      const w = await wallet();
      const s = await stockStrategy(w, null);
      await asStock({ referencePriceUsd: 3_000 }); // the DEX is ~20% above the share
      const reference = vi.spyOn(app.catalog, "stockReference");
      const done = await drive(autoBuy(w, s, { assetOut: mETH }).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(reference).not.toHaveBeenCalled();
    });
  });

  describe("the emergency stop in the executor's loop", () => {
    it("leaves waiting buys and gas top-ups untouched while it is on, and still sends a withdrawal", async () => {
      const a = await wallet();
      const b = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(100) });
      const c = await wallet();
      const buy = queue(a);
      const topUp = queue(b, { kind: "gas_topup", assetIn: mUSD, assetOut: NATIVE, amountIn: usd(10).toString() });
      const withdraw = queue(c, { kind: "withdraw", assetOut: null, amountIn: (E18 / 100n).toString(), toAddress: COLD });
      app.store.updateSettings({ killSwitch: true });
      const quote = vi.spyOn(app.chains.mock, "quote");
      await app.executor.tick();
      expect(quote).not.toHaveBeenCalled();
      for (const id of [buy.id, topUp.id]) expect(app.store.getExecution(id)).toMatchObject({ status: "pending", attempts: 0, error: null, txs: [] });
      expect(app.store.getExecution(withdraw.id)!.status).toBe("submitted");
      expect(await drive(withdraw.id)).toMatchObject({ status: "confirmed" });
      expect(await app.chains.mock.getBalance(COLD, NATIVE)).toBeGreaterThanOrEqual(E18 / 100n);
    });

    it("starts the waiting buy at the next tick once it is off", async () => {
      const w = await wallet();
      const buy = queue(w);
      app.store.updateSettings({ killSwitch: true });
      await app.executor.tick();
      expect(app.store.getExecution(buy.id)!.status).toBe("pending");
      app.store.updateSettings({ killSwitch: false });
      await app.executor.tick();
      expect(app.store.getExecution(buy.id)!.status).toBe("submitted");
    });
  });

  describe("where a transfer may go", () => {
    const transfer = (w: Wallet, kind: "withdraw" | "forward", to: string) =>
      queue(w, { kind, assetOut: null, amountIn: (E18 / 100n).toString(), toAddress: to });

    it("a withdrawal to an address that is neither in the book nor one of ours is never signed", async () => {
      const w = await wallet();
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(transfer(w, "withdraw", STRANGER).id);
      expect(done).toMatchObject({ status: "failed", error: `Destination ${STRANGER} is not in the address book` });
      expect(sign).not.toHaveBeenCalled();
    });

    it("a strategy forward goes only to the address book, not even to another wallet of ours", async () => {
      const w = await wallet();
      const own = await wallet();
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(transfer(w, "forward", own.address).id);
      expect(done).toMatchObject({ status: "failed", error: `Destination ${own.address} is not in the address book` });
      expect(sign).not.toHaveBeenCalled();
    });

    it("a withdrawal to the address book or to another wallet of ours goes out", async () => {
      const w = await wallet();
      const own = await wallet();
      const before = await app.chains.mock.getBalance(own.address, NATIVE);
      expect(await drive(transfer(w, "withdraw", COLD).id)).toMatchObject({ status: "confirmed" });
      expect(await drive(transfer(w, "withdraw", own.address).id)).toMatchObject({ status: "confirmed" });
      expect(await app.chains.mock.getBalance(own.address, NATIVE)).toBe(before + E18 / 100n);
    });
  });

  describe("a withdrawal of the whole native balance (#11)", () => {
    const withdraw = (w: Wallet, amount: bigint, to = COLD) => queue(w, { kind: "withdraw", assetOut: null, amountIn: amount.toString(), toAddress: to });
    const LOW = E18 / 1000n; // under a quarter of the simulator's gas reserve: what used to read as "waiting for gas"

    it("sends the balance minus the network fee, and the recipient receives exactly what was sent", async () => {
      const w = await wallet();
      const to = recipient();
      const estimate = vi.spyOn(app.chains.mock, "estimateTransferFee");
      const done = await drive(withdraw(w, E18, to).id);
      expect(estimate).toHaveBeenCalledWith(w.address, NATIVE, to, "standard"); // the level it is then signed at
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(BigInt(done.amountIn)).toBeLessThan(E18);
      expect(done).toMatchObject({ amountIn: (E18 - FEE).toString(), actualOut: (E18 - FEE).toString(), feeNative: FEE.toString() });
      expect(await app.chains.mock.getBalance(to, NATIVE)).toBe(E18 - FEE);
      expect(await app.chains.mock.getBalance(w.address, NATIVE)).toBe(0n);
      expect(publicExecution(done).note).toBe("Sent balance minus the network fee");
    });

    it("keeps exactly the fee on Solana and the simulator, and 30% over the most the network can ask on EVM", async () => {
      const driver = (kind: ChainDriver["kind"]) => ({ kind, estimateTransferFee: async () => ({ fee: 100n, maxFee: 200n }) }) as unknown as ChainDriver;
      expect(await nativeFeeReserve(driver("evm"), OWNER, COLD, "standard")).toEqual({ fee: 100n, reserve: 260n });
      expect(await nativeFeeReserve(driver("solana"), OWNER, COLD, "standard")).toEqual({ fee: 100n, reserve: 200n });
      expect(await nativeFeeReserve(driver("mock"), OWNER, COLD, "standard")).toEqual({ fee: 100n, reserve: 200n });
    });

    it("leaves an amount that fits beside its fee as it is", async () => {
      const w = await wallet();
      const done = await drive(withdraw(w, E18 - FEE).id);
      expect(done).toMatchObject({ status: "confirmed", amountIn: (E18 - FEE).toString() });
      expect(publicExecution(done).note).toBeNull();
    });

    it("never stays pending when the amount is above the balance minus the fee", async () => {
      const w = await wallet("mock", { [NATIVE]: LOW });
      const done = await drive(withdraw(w, LOW).id);
      expect(done, done.error ?? "").toMatchObject({ status: "confirmed", amountIn: (LOW - FEE).toString() });
    });

    it("fails with the reason, unsigned, when the balance doesn't cover the fee", async () => {
      const w = await wallet("mock", { [NATIVE]: FEE });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(withdraw(w, FEE).id);
      expect(done).toMatchObject({
        status: "failed",
        error: "The wallet holds 0.000063 MOCK, not enough for this transfer's network fee (0.000063 MOCK); nothing was sent",
      });
      expect(sign).not.toHaveBeenCalled();
      expect(await app.chains.mock.getBalance(w.address, NATIVE)).toBe(FEE);
    });

    it("fails instead of waiting for gas when the coin it sends is what it lacks", async () => {
      // The fee came out higher than estimated (simulator), or the account rent didn't fit (Solana's answer): either way
      // more coin is not what the withdrawal waits for.
      const w = await wallet("mock", { [NATIVE]: LOW });
      vi.spyOn(app.chains.mock, "estimateTransferFee").mockResolvedValue({ fee: FEE / 2n, maxFee: FEE / 2n });
      expect(await drive(withdraw(w, LOW).id, 1)).toMatchObject({ status: "failed", error: "Simulation failed (transfer): transfer amount exceeds balance" });

      const rich = await wallet();
      const rent = "InsufficientFundsForRent { account_index: 0 }";
      vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({ ok: false, error: rent, fee: FEE, amountOut: null });
      expect(await drive(withdraw(rich, E18 / 2n).id, 1)).toMatchObject({ status: "failed", error: `Simulation failed (transfer): ${rent}` });
    });
  });

  describe("the wallet and the strategy behind a buy", () => {
    it("a watch-only wallet is never asked to sign", async () => {
      const address = `0x${randomBytes(20).toString("hex")}`;
      const watched = await call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "mock", label: `Watched ${++seq}`, address });
      expect(watched.status).toBe(200);
      app.chains.mock.injectDeposit(address, NATIVE, E18);
      await app.monitor.tick("mock");
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(watched.body).id);
      expect(done).toMatchObject({ status: "failed", error: "Watch-only wallet: import its private key to trade" });
      expect(sign).not.toHaveBeenCalled();
    });

    it("a disabled wallet trades nothing", async () => {
      const w = await wallet();
      app.store.updateWallet(w.id, { enabled: false });
      const quote = vi.spyOn(app.chains.mock, "quote");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "skipped", error: "Wallet is disabled" });
      expect(quote).not.toHaveBeenCalled();
    });

    it("an automatic buy of a strategy switched off since it was planned is not made", async () => {
      const w = await wallet();
      const s = await strategy(w);
      const e = autoBuy(w, s);
      expect((await call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
      const quote = vi.spyOn(app.chains.mock, "quote");
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "skipped", error: "Strategy was disabled or deleted" });
      expect(quote).not.toHaveBeenCalled();
    });

    it("a route that returns nothing is not traded", async () => {
      const w = await wallet();
      const real = app.chains.mock.quote.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => ({ ...(await real(req)), expectedOut: 0n, minOut: 0n }));
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "skipped", error: "No route: the DEX returned zero output" });
      expect(sign).not.toHaveBeenCalled();
    });
  });

  describe("what the wallet holds", () => {
    it("never spends more of a token than the wallet holds: the buy shrinks to the balance", async () => {
      const w = await wallet("mock", { [NATIVE]: E18, [mUSD]: usd(40) });
      const done = await drive(queue(w, { assetIn: mUSD, amountIn: usd(100).toString() }).id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.amountIn).toBe(usd(40).toString());
      expect(await app.chains.mock.getBalance(w.address, mUSD)).toBe(0n);
    });

    it("skips a token buy when the wallet holds none of the token", async () => {
      const w = await wallet();
      const done = await drive(queue(w, { assetIn: mUSD, amountIn: usd(100).toString() }).id);
      expect(done).toMatchObject({ status: "skipped", error: "Token balance is zero" });
    });
  });

  describe("the simulation right before signing", () => {
    it("never signs a swap whose simulated output is below the quote's floor", async () => {
      const w = await wallet();
      const real = app.chains.mock.simulate.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, from) => ({ ...(await real(tx, from)), amountOut: 1n }));
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(w).id, 1);
      // The price moved: tried again with a fresh quote (ADR 0008), never signed below the floor.
      expect(done.status).toBe("pending");
      expect(done.error).toMatch(/^Simulation returned 1 below the minimum \d+; not signing/);
      expect(sign).not.toHaveBeenCalled();
    });

    it("waits for gas money when the simulation runs out of it: not a failed attempt, retried in a few minutes", async () => {
      const w = await wallet();
      const outOfGas: SimulationResult = { ok: false, error: "insufficient funds for gas * price + value", fee: FEE, amountOut: null };
      vi.spyOn(app.chains.mock, "simulate").mockResolvedValue(outOfGas);
      const sign = vi.spyOn(app.chains.mock, "sign");
      const before = Date.now();
      const done = await drive(queue(w).id, 1);
      expect(done).toMatchObject({ status: "pending", attempts: 0, error: "Waiting for MOCK on the wallet to pay network fees and account rent" });
      expect(done.nextAttemptAt).toBeGreaterThanOrEqual(before + 5 * 60_000);
      expect(sign).not.toHaveBeenCalled();
    });

    it("fails a trade whose simulation reverts for any other reason", async () => {
      const w = await wallet();
      vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({ ok: false, error: "execution reverted: STF", fee: FEE, amountOut: null });
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "failed", error: "Simulation failed (swap): execution reverted: STF" });
      expect(sign).not.toHaveBeenCalled();
    });

    it("is never followed by a signature once the execution was taken back meanwhile (a restart re-queued it)", async () => {
      const w = await wallet();
      const e = queue(w);
      const restarted = new Executor({
        store: app.store,
        chains: app.chains,
        vault: app.vault,
        bus: app.bus,
        prices: app.prices,
        catalog: app.catalog,
        config: app.config,
      });
      const real = app.chains.mock.simulate.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "simulate").mockImplementationOnce(async (tx, from) => {
        const result = await real(tx, from);
        restarted.recover(); // puts every unsigned execution back to pending
        return result;
      });
      const sign = vi.spyOn(app.chains.mock, "sign");
      await drive(e.id, 1);
      expect(sign).not.toHaveBeenCalled();
      expect(app.store.getExecution(e.id)).toMatchObject({ status: "pending", error: "Restarted before signing; re-quoting", txs: [] });
      expect(await restarted.drive(e.id)).toMatchObject({ status: "confirmed" });
      expect(sign).toHaveBeenCalledTimes(1);
    });
  });

  describe("tracking what was sent", () => {
    it("a transaction that reverts on chain fails the trade once: its fee is recorded, nothing is re-signed or forwarded", async () => {
      const w = await wallet();
      const e = queue(w, { toAddress: COLD }); // would be forwarded if it had bought anything
      app.chains.mock.failNextTxs = 1;
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "failed", error: "On-chain failure (swap): execution reverted", feeNative: FEE.toString(), actualOut: null });
      expect(done.feeUsd).toBeCloseTo((Number(FEE) / 1e18) * MOCK_NATIVE_PRICE_USD, 9);
      expect(done.txs.map((t) => t.state)).toEqual(["failed"]);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(app.store.childExecutions([e.id])).toEqual([]);
    });

    it("an expired transaction on the last allowed attempt fails the trade instead of signing yet another", async () => {
      const w = await wallet();
      const e = queue(w);
      expect((await drive(e.id, 1)).status).toBe("submitted");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "expired" });
      vi.spyOn(app.chains.mock, "provesNeverLanded").mockResolvedValue(true);
      app.store.updateExecution(e.id, { attempts: 5 });
      const sign = vi.spyOn(app.chains.mock, "sign");
      for (let i = 0; i < 3; i++) {
        await drive(e.id, 1); // three sightings, 15 s apart
        vi.setSystemTime(Date.now() + 15_000);
      }
      const done = app.store.getExecution(e.id)!;
      expect(done).toMatchObject({ status: "failed", error: "Transaction expired before inclusion (max attempts reached)" });
      expect(done.txs.map((t) => t.state)).toEqual(["expired"]);
      expect(sign).not.toHaveBeenCalled();
    });

    it("re-broadcasts a transaction still pending after 15 s, and not before", async () => {
      const w = await wallet();
      const e = queue(w);
      expect((await drive(e.id, 1)).status).toBe("submitted");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
      const broadcast = vi.spyOn(app.chains.mock, "broadcast");
      await drive(e.id, 1);
      expect(broadcast).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 15_001);
      await drive(e.id, 1);
      expect(broadcast).toHaveBeenCalledTimes(1);
      expect(broadcast.mock.calls[0]![0].hash).toBe(app.store.getExecution(e.id)!.txHash);
    });

    describe("a chain that asks for faster re-sends (Solana: a leader may drop a transaction sent once)", () => {
      const resendEvery = (ms: number | undefined) => Object.assign(app.chains.mock, { rebroadcastMs: ms });
      afterEach(() => resendEvery(undefined));

      async function submitted() {
        const w = await wallet();
        const e = queue(w);
        expect((await drive(e.id, 1)).status).toBe("submitted");
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
        return e;
      }

      it("sends the same signed transaction again after the driver's interval, and not before", async () => {
        resendEvery(2_000);
        const e = await submitted();
        const broadcast = vi.spyOn(app.chains.mock, "broadcast");
        vi.setSystemTime(Date.now() + 1_900);
        await drive(e.id, 1);
        expect(broadcast).not.toHaveBeenCalled();
        vi.setSystemTime(Date.now() + 200);
        await drive(e.id, 1);
        expect(broadcast).toHaveBeenCalledTimes(1);
        expect(broadcast.mock.calls[0]![0].hash).toBe(app.store.getExecution(e.id)!.txHash);
        // Every further interval sends it again: until its blockhash is gone the transaction is never signed anew.
        const sign = vi.spyOn(app.chains.mock, "sign");
        for (let i = 0; i < 3; i++) {
          vi.setSystemTime(Date.now() + 2_001);
          await drive(e.id, 1);
        }
        expect(broadcast).toHaveBeenCalledTimes(4);
        expect(sign).not.toHaveBeenCalled();
      });

      it("keeps the default pace for a transaction a venue lands itself (Jupiter /execute is not asked every few seconds)", async () => {
        resendEvery(2_000);
        const e = await submitted();
        const [record] = app.store.getExecution(e.id)!.txs;
        const order = { requestId: "req", signedAt: 1, taker: "w", takerSignature: record!.signed.hash };
        app.store.updateExecution(e.id, { txs: [{ ...record!, signed: { ...record!.signed, order } }] });
        const broadcast = vi.spyOn(app.chains.mock, "broadcast");
        vi.setSystemTime(Date.now() + 14_000);
        await drive(e.id, 1);
        expect(broadcast).not.toHaveBeenCalled();
        vi.setSystemTime(Date.now() + 1_001);
        await drive(e.id, 1);
        expect(broadcast).toHaveBeenCalledTimes(1);
      });

      it("a send that fails is said once in the log instead of being swallowed, and tried again on the next interval", async () => {
        resendEvery(2_000);
        const e = await submitted();
        const broadcast = vi.spyOn(app.chains.mock, "broadcast").mockRejectedValue(new Error("HTTP error (429): rpc.test is rate limiting requests"));
        for (let i = 0; i < 3; i++) {
          vi.setSystemTime(Date.now() + 2_001);
          await drive(e.id, 1);
        }
        expect(broadcast).toHaveBeenCalledTimes(3);
        expect(logged("executor.rebroadcast", e.id)).toHaveLength(1);
        expect(logged("executor.rebroadcast", e.id)[0]).toMatchObject({ level: "warn" });
        expect(app.store.getExecution(e.id)!.status).toBe("submitted"); // nothing is lost: the transaction is still tracked
      });
    });

    it("sends a signed transaction for the first time at the top RPC priority: its blockhash is already running out", async () => {
      const { currentRpcPriority } = await import("../src/lib/rpc-priority.ts");
      const w = await wallet();
      const e = queue(w);
      let seen: number | null = null;
      vi.spyOn(app.chains.mock, "broadcast").mockImplementationOnce(async () => {
        seen = currentRpcPriority();
      });
      expect((await drive(e.id, 1)).status).toBe("submitted");
      expect(seen).toBe(0);
    });

    it("the loop starts the wallet's next execution as soon as one ends, not at the next idle tick (a 40-step batch lost a minute to the waits)", async () => {
      const w = await wallet();
      const first = queue(w);
      const second = queue(w);
      const loop = new Executor({
        store: app.store,
        chains: app.chains,
        vault: app.vault,
        bus: app.bus,
        prices: app.prices,
        catalog: app.catalog,
        config: app.config,
      });
      Object.defineProperty(app.chains.mock, "pollMs", { value: undefined, configurable: true }); // only the hand-off is quick here
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      loop.start(1_500);
      try {
        await vi.advanceTimersByTimeAsync(1_500); // sent
        expect(app.store.getExecution(first.id)!.status).toBe("submitted");
        await vi.advanceTimersByTimeAsync(1_500); // confirmed: the wallet is free
        expect(app.store.getExecution(first.id)!.status).toBe("confirmed");
        expect(app.store.getExecution(second.id)!.status).toBe("pending");
        await vi.advanceTimersByTimeAsync(200);
        expect(app.store.getExecution(second.id)!.status).toBe("submitted");
      } finally {
        loop.stop();
      }
    });

    describe("a token whose analysis is over a day old", () => {
      const stale = (token: string, ageMs = 25 * 3_600_000) =>
        app.store.setTokenRisk("mock", token, { level: "low", flags: [], checkedAt: new Date(Date.now() - ageMs).toISOString() });
      const loopOf = () => {
        const { store, chains, vault, bus, prices, catalog, config } = app;
        return new Executor({ store, chains, vault, bus, prices, catalog, config });
      };

      it("is bought first and analysed again once no buy waits: the flags never decide a buy", async () => {
        const w = await wallet();
        const e = queue(w);
        const token = e.assetOut!;
        stale(token);
        const analyze = vi.spyOn(app.catalog, "analyze");
        const loop = loopOf();
        await loop.tick(); // sent
        expect(analyze).not.toHaveBeenCalled();
        await loop.tick(); // confirmed
        expect(app.store.getExecution(e.id)!.status).toBe("confirmed");
        for (let i = 0; i < 4; i++) await loop.tick();
        await vi.waitFor(() => expect(analyze).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(Date.now() - Date.parse(app.store.getToken("mock", token)!.risk!.checkedAt)).toBeLessThan(60_000));
        await loop.tick();
        expect(analyze).toHaveBeenCalledTimes(1);
      });

      it("gets fresh market data before the buy when the strategy asks for a minimum of liquidity", async () => {
        const w = await wallet();
        const s = await strategy(w, { minLiquidityUsd: 1 });
        const e = queue(w, { strategyId: s.id, kind: "auto_buy" });
        stale(e.assetOut!);
        const refresh = vi.spyOn(app.catalog, "refreshMarket");
        await loopOf().tick();
        expect(refresh).toHaveBeenCalledWith("mock", [e.assetOut]);
      });
    });

    describe("on a chain that names its own pace (Solana)", () => {
      const quickLoop = () => {
        Object.defineProperty(app.chains.mock, "pollMs", { value: 500, configurable: true });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const { store, chains, vault, bus, prices, catalog, config } = app;
        return new Executor({ store, chains, vault, bus, prices, catalog, config });
      };
      afterEach(() => {
        delete (app.chains.mock as { pollMs?: number }).pollMs;
      });

      it("looks at a transaction in flight sooner, starts nothing in between, and goes back to the normal pace when it takes long", async () => {
        const w = await wallet();
        queue(w);
        const loop = quickLoop();
        const status = vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
        loop.start(1_500);
        try {
          await vi.advanceTimersByTimeAsync(1_510); // sent
          status.mockClear();
          const other = queue(await wallet());
          await vi.advanceTimersByTimeAsync(1_010);
          expect(status).toHaveBeenCalledTimes(2);
          expect(app.store.getExecution(other.id)!.status).toBe("pending");
          await vi.advanceTimersByTimeAsync(500);
          expect(app.store.getExecution(other.id)!.status).toBe("submitted");
          await vi.advanceTimersByTimeAsync(15_000);
          status.mockClear();
          await vi.advanceTimersByTimeAsync(3_000);
          expect(status.mock.calls.length).toBeLessThanOrEqual(2 * 2);
        } finally {
          loop.stop();
        }
      });

      it("keeps the normal pace for an order a venue lands: without its id a look reads the wallet's history", async () => {
        const e = queue(await wallet());
        const loop = quickLoop();
        const build = app.chains.mock.sign.bind(app.chains.mock);
        vi.spyOn(app.chains.mock, "sign").mockImplementation(async (...args) => ({
          ...(await build(...args)),
          order: { requestId: "r", signedAt: 0, taker: "w", takerSignature: "t" },
        }));
        const status = vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
        loop.start(1_500);
        try {
          await vi.advanceTimersByTimeAsync(1_510);
          expect(app.store.getExecution(e.id)!.status).toBe("submitted");
          status.mockClear();
          await vi.advanceTimersByTimeAsync(6_000);
          expect(status.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
          loop.stop();
        }
      });

      it("goes back to the normal pace while the chain's node is rate limiting", async () => {
        queue(await wallet());
        const loop = quickLoop();
        const status = vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
        loop.start(1_500);
        try {
          await vi.advanceTimersByTimeAsync(1_510);
          Object.defineProperty(app.chains.mock, "pollMs", { value: undefined, configurable: true });
          await vi.advanceTimersByTimeAsync(500);
          status.mockClear();
          await vi.advanceTimersByTimeAsync(6_000);
          expect(status.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
          loop.stop();
        }
      });

      it("shares that pace between wallets, so more of them never ask the chain more often", async () => {
        for (let i = 0; i < 3; i++) queue(await wallet());
        const loop = quickLoop();
        const status = vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
        loop.start(1_500);
        try {
          await vi.advanceTimersByTimeAsync(1_510);
          status.mockClear();
          await vi.advanceTimersByTimeAsync(6_000);
          expect(status.mock.calls.length).toBeLessThanOrEqual(12); // one per 500 ms, as for one wallet
        } finally {
          loop.stop();
        }
      });

      it("waits out the pause after a failed look, as before", async () => {
        const e = queue(await wallet());
        const loop = quickLoop();
        const status = vi.spyOn(app.chains.mock, "getTxStatus").mockRejectedValue(new Error("429 Too Many Requests"));
        loop.start(1_500);
        try {
          await vi.advanceTimersByTimeAsync(2_100);
          expect(status).toHaveBeenCalledTimes(1);
          await vi.advanceTimersByTimeAsync(4_800);
          expect(status).toHaveBeenCalledTimes(1);
          expect(app.store.getExecution(e.id)!.status).toBe("submitted");
        } finally {
          loop.stop();
        }
      });
    });

    it("an execution still waiting on the chain keeps the loop at its normal pace", async () => {
      const w = await wallet();
      const e = queue(w);
      const loop = new Executor({
        store: app.store,
        chains: app.chains,
        vault: app.vault,
        bus: app.bus,
        prices: app.prices,
        catalog: app.catalog,
        config: app.config,
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const status = vi.spyOn(app.chains.mock, "getTxStatus").mockResolvedValue({ state: "pending" });
      loop.start(1_500);
      try {
        await vi.advanceTimersByTimeAsync(1_500); // sent
        status.mockClear();
        await vi.advanceTimersByTimeAsync(1_499);
        expect(status).toHaveBeenCalledTimes(0);
        await vi.advanceTimersByTimeAsync(2);
        expect(status).toHaveBeenCalledTimes(1);
        expect(app.store.getExecution(e.id)!.status).toBe("submitted");
      } finally {
        loop.stop();
      }
    });
  });

  describe("vault wallets (the vault holds the money, the operator key signs)", () => {
    /** A vault wallet as the vault routes store it: the address is the vault's, the sealed secret is the operator key. */
    async function vaultWallet(opts: { deployed?: boolean; holds?: Record<string, bigint>; operatorGas?: bigint } = {}) {
      const mock = app.chains.mock;
      const { address: operator, secret } = mock.generateKey();
      const id = randomUUID();
      const address = `0x${randomBytes(20).toString("hex")}`;
      const sealed = app.vault.encrypt(secret, walletAad({ id, chain: "mock", address }));
      app.store.insertWallet({ id, chain: "mock", address, label: `Vault ${++seq}`, role: "deposit", secret: sealed, keySource: "contract" });
      setVaultMeta(app.store, id, { owner: OWNER, operator, salt: "0x01", deployed: opts.deployed ?? true });
      for (const [asset, amount] of Object.entries(opts.holds ?? { [NATIVE]: E18 })) if (amount > 0n) mock.injectDeposit(address, asset, amount);
      const gas = opts.operatorGas ?? 10n * E18;
      if (gas > 0n) mock.injectDeposit(operator, NATIVE, gas);
      await app.monitor.tick("mock");
      return { w: app.store.getWallet(id)!, operator };
    }

    /**
     * The chain's vault support, faked: the vault answers with `state`; its swap is signed by the operator and pays the vault.
     * (The simulator debits whoever signs, so the operator is given the coin; what matters here is who signs and who is paid.)
     */
    function installVault(operator: string, state: Partial<VaultState> = {}) {
      const support = {
        factory: () => null,
        predict: async (): Promise<string> => {
          throw new Error("not used by the executor");
        },
        readVault: vi.fn(
          async (_vault: string, tokens: string[]): Promise<VaultState> => ({
            deployed: true,
            owner: OWNER,
            operator,
            paused: false,
            allowedPools: [],
            policies: tokens.map((token) => ({ token, maxPerTrade: 0n, maxPerDay: 0n, allowIn: true, allowOut: true, allowHop: true })),
            ...state,
          }),
        ),
        suggestPools: async () => [],
        ownerTx: {} as VaultSupport["ownerTx"],
        buildSwap: vi.fn(
          async (q: SwapQuote, vault: string, op: string): Promise<PreparedTx[]> => [
            {
              label: "swap",
              from: op,
              recipient: vault,
              payload: {
                type: "swap",
                from: op,
                to: vault,
                assetIn: q.assetIn,
                assetOut: q.assetOut,
                amountIn: q.amountIn.toString(),
                minOut: q.minOut.toString(),
              },
            },
          ],
        ),
        buildForward: vi.fn(
          async (_vault: string, op: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]> => [
            { label: "transfer", from: op, payload: { type: "transfer", from: op, to, asset, amount: amount.toString() } },
          ],
        ),
      } satisfies VaultSupport;
      (app.chains.mock as unknown as { vault?: VaultSupport }).vault = support;
      return support;
    }

    const policy = (token: string, allow: { allowIn: boolean; allowOut: boolean }) => ({ token, maxPerTrade: 0n, maxPerDay: 0n, allowHop: true, ...allow });
    const refusals: {
      name: string;
      status: "skipped" | "failed";
      error: RegExp;
      wallet?: Parameters<typeof vaultWallet>[0];
      state?: (operator: string) => Partial<VaultState>;
      noSupport?: true;
      buy?: Partial<NewExecution>;
    }[] = [
      { name: "the network has no vault support", status: "failed", error: /^This network has no vault support configured$/, noSupport: true },
      { name: "the vault isn't deployed yet", status: "skipped", error: /^The vault isn't deployed yet/, wallet: { deployed: false } },
      { name: "the owner paused the service", status: "skipped", error: /^The vault owner paused the service$/, state: () => ({ paused: true }) },
      { name: "the owner revoked the operator key", status: "skipped", error: /revoked this service's operator key/, state: () => ({ operator: STRANGER }) },
      {
        name: "the policy forbids spending the input",
        status: "skipped",
        error: /doesn't allow spending 0x0+a1/,
        wallet: { holds: { [mUSD]: usd(100) } },
        state: () => ({ policies: [policy(mUSD, { allowIn: false, allowOut: true }), policy(mBTC, { allowIn: true, allowOut: true })] }),
        buy: { assetIn: mUSD, amountIn: usd(50).toString() },
      },
      {
        name: "the policy forbids buying the output",
        status: "skipped",
        error: /doesn't allow buying 0x0+b2/,
        state: () => ({ policies: [policy(mBTC, { allowIn: true, allowOut: false })] }),
      },
      {
        name: "a gas top-up (the operator pays the gas)",
        status: "skipped",
        error: /^Gas top-ups don't apply to vault wallets/,
        wallet: { holds: { [mUSD]: usd(100) } },
        buy: { kind: "gas_topup", assetIn: mUSD, assetOut: NATIVE, amountIn: usd(10).toString() },
      },
      {
        name: "the operator has no coin for fees",
        status: "skipped",
        error: /^Operator 0x[0-9a-f]{40} needs MOCK for network fees$/,
        wallet: { operatorGas: 0n },
      },
      { name: "the vault is empty", status: "skipped", error: /^Vault balance is zero$/, wallet: { holds: {} } },
    ];

    it.each(refusals)("refuses, unsigned, when $name", async ({ status, error, wallet: setup, state, noSupport, buy }) => {
      const { w, operator } = await vaultWallet(setup);
      const support = noSupport ? null : installVault(operator, state?.(operator));
      const sign = vi.spyOn(app.chains.mock, "sign");
      const done = await drive(queue(w, buy).id);
      expect(done.status).toBe(status);
      expect(done.error).toMatch(error);
      expect(support?.buildSwap ?? vi.fn()).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    });

    it("lets an allowed buy through: quoted on V3 routes only, built by the vault, signed with the operator key, paid to the vault", async () => {
      const { w, operator } = await vaultWallet(); // the vault holds 1 coin
      const support = installVault(operator);
      const quote = vi.spyOn(app.chains.mock, "quote");
      const e = queue(w, { amountIn: (5n * E18).toString() });
      const done = await drive(e.id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(done.amountIn).toBe(E18.toString()); // all of the vault's coin is spendable: the operator pays the gas
      expect(quote.mock.calls[0]![0].dexes).toEqual(["uniswap-v3", "pancake-v3"]);
      expect(support.readVault).toHaveBeenCalledWith(w.address, [mBTC]);
      expect(support.buildSwap).toHaveBeenCalledWith(expect.objectContaining({ assetOut: mBTC }), w.address, operator);
      expect(signedPayload(done).signer).toBe(operator);
      expect(await app.chains.mock.getBalance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    });

    it("forwards the vault's whole coin balance: no gas reserve is kept back on a vault", async () => {
      const { w, operator } = await vaultWallet();
      const support = installVault(operator);
      const e = queue(w, { kind: "forward", assetOut: null, amountIn: E18.toString(), toAddress: COLD });
      const done = await drive(e.id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(support.buildForward).toHaveBeenCalledWith(w.address, operator, NATIVE, COLD, E18);
      expect(signedPayload(done, "transfer")).toMatchObject({ signer: operator, to: COLD, amount: E18.toString() });
    });
  });
});

// =====================================================================================================================

describe("a swap whose simulation keeps failing in its route (Jupiter 0x1772)", () => {
  onApp();
  const VENUE = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
  const routeFails = () => {
    const error = "Error processing Instruction 3: custom program error: 0x1772";
    const failure = programFailure(error, [`Program ${VENUE} failed: custom program error: 0x1772`]);
    vi.spyOn(app.chains.mock, "buildSwap").mockRejectedValue(new SwapSimulationError("Jupiter simulated the swap and it fails", error, failure));
  };

  it("is retried with a fresh quote while it has attempts left", async () => {
    const w = await wallet();
    const s = await strategy(w);
    routeFails();
    const after = await drive(autoBuy(w, s).id, 1);
    expect(after.status).toBe("pending");
    expect(after.error).toMatch(/A venue inside the route failed.*retrying/);
  });

  it("then sets the token aside with a growing wait instead of failing and pausing the strategy", async () => {
    const w = await wallet();
    const s = await strategy(w);
    routeFails();
    const leg = autoBuy(w, s);
    app.store.db.prepare("UPDATE executions SET attempts = 5 WHERE id = ?").run(leg.id);
    const after = await drive(leg.id, 1);
    expect(after.status).toBe("skipped");
    expect(after.error).toMatch(/^Deferred: a venue in the route kept failing/);
    expect(app.store.db.prepare("SELECT COUNT(*) AS n FROM asset_status").get()).toEqual({ n: 1 });
    expect(app.store.getKv(`cooldown:${s.id}`)).toBeNull();
  });
});

describe("stock trading hours: stock legs buy during the US session, the rest of the basket as usual", () => {
  onApp();

  const SATURDAY = new Date("2026-12-12T16:00:00Z");
  const MONDAY_OPEN = new Date("2026-12-14T15:00:00Z"); // 10:00 in New York
  const OPENS = "2026-12-14T14:30:00.000Z"; // the first session after SATURDAY
  const WAITS = "Waiting for the US market to open (stock leg): buys from 2026-12-14 14:30 UTC";
  const HALF = [
    { token: mETH, weightBps: 5_000 },
    { token: mBTC, weightBps: 5_000 },
  ];

  beforeEach(() => {
    // Every test starts on a Saturday, with the market closed.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(SATURDAY);
    // The issuer's share price would be fetched once the stored one is five minutes old, and these tests jump days.
    vi.spyOn(app.catalog, "stockReference").mockResolvedValue({ priceUsd: 3_600, unitsPerToken: 1 });
  });
  afterEach(() => {
    // A strategy left on would spend its pot again at a later test's tick.
    for (const st of app.store.listStrategies()) app.store.setStrategyEnabled(st.id, false);
  });

  async function markStock(halted = false) {
    await app.catalog.ensure("mock", mETH);
    app.store.setTokenStock("mock", mETH, {
      provider: "xstocks",
      ticker: "METH",
      isin: null,
      halted,
      multiplier: null,
      referencePriceUsd: 3_600,
      referenceAt: new Date().toISOString(),
    });
  }
  const deposit = async (s: Strategy, amount = E18) =>
    expect((await call("POST", "/api/deposits/simulate", { walletId: s.walletId, asset: NATIVE, amount: amount.toString() })).status).toBe(200);
  /** A strategy that spends each deposit at once, with one deposit of 1 coin ($600) in its pot. */
  async function stockPot(tradingHours: "market_hours" | "any", items: { token: string; weightBps: number }[], patch: Record<string, unknown> = {}) {
    await markStock();
    const w = await wallet();
    const s = await strategy(
      w,
      { schedule: { mode: "per_deposit" }, rebalance: "weights", maxAssetsPerBuy: 5, stockRules: { tradingHours, maxPremiumPct: 2 }, ...patch },
      items,
    );
    await deposit(s);
    return s;
  }
  const planned = (s: Strategy) => app.store.listExecutions({ strategyId: s.id, limit: 50, offset: 0 }).items;
  const legOf = (s: Strategy, token: string, batchId?: string) => planned(s).find((e) => e.assetOut === token && (!batchId || e.batchId === batchId))!;
  /** What the executor's loop would pick up now. */
  const dueNow = (s: Strategy) => app.store.dueExecutions(["pending"], 200).filter((e) => e.strategyId === s.id);
  const waitingReason = (s: Strategy) => app.scheduler.state(app.store.getStrategy(s.id)!).waitingReason;
  const at = (iso: string | Date) => vi.setSystemTime(new Date(iso));

  it("keeps a stock basket waiting while the US market is closed, and buys once it opens", async () => {
    const s = await stockPot("market_hours", [{ token: mETH, weightBps: 10_000 }]);
    await app.scheduler.tick();
    expect(planned(s)).toEqual([]);
    expect(waitingReason(s)).toMatch(/^US market closed: the basket holds stocks, buying resumes 2026-12-14 14:30 UTC$/);

    at(MONDAY_OPEN);
    await app.scheduler.tick();
    expect(planned(s).map((e) => [e.kind, e.assetOut])).toEqual([["auto_buy", mETH]]);
  });

  it("keeps a mixed basket waiting too when every leg of the batch is a stock", async () => {
    const s = await stockPot(
      "market_hours",
      [
        { token: mETH, weightBps: 7_000 },
        { token: mBTC, weightBps: 3_000 },
      ],
      { maxAssetsPerBuy: 1 },
    );
    await app.scheduler.tick();
    expect(planned(s)).toEqual([]);
    expect(waitingReason(s)).toMatch(/^US market closed: the basket holds stocks, buying resumes 2026-12-14 14:30 UTC$/);
  });

  it("buys a stock basket at any hour when the strategy allows it", async () => {
    const s = await stockPot("any", [{ token: mETH, weightBps: 10_000 }]);
    await app.scheduler.tick();
    expect(planned(s).map((e) => [e.kind, e.assetOut, e.notBefore, e.nextAttemptAt])).toEqual([["auto_buy", mETH, null, 0]]);
  });

  it("buys the crypto legs of a mixed basket while the US market is closed; only the stock legs wait", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    expect(dueNow(s).map((e) => e.assetOut)).toEqual([mBTC]);
    expect(legOf(s, mETH)).toMatchObject({
      kind: "auto_buy",
      status: "pending",
      amountIn: (E18 / 2n).toString(),
      notBefore: OPENS,
      nextAttemptAt: Date.parse(OPENS),
      error: WAITS,
    });
    expect(legOf(s, mBTC)).toMatchObject({ amountIn: (E18 / 2n).toString(), notBefore: null, nextAttemptAt: 0, error: null });
    // The whole pot was spent, the stock's half included; the strategy itself is not waiting.
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(waitingReason(s)).toBeNull();
  });

  it("weights: over two batches while closed the stock legs keep their share, and the crypto legs never get it", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    at("2026-12-12T18:00:00Z");
    await deposit(s, E18 / 5n);
    await app.scheduler.tick();
    const batches = [...new Set(planned(s).map((e) => e.batchId!))];
    expect(batches).toHaveLength(2);
    const amounts = batches.map((b) => [BigInt(legOf(s, mETH, b).amountIn), BigInt(legOf(s, mBTC, b).amountIn)]).sort((a, b) => (a[0]! > b[0]! ? -1 : 1));
    expect(amounts).toEqual([
      [E18 / 2n, E18 / 2n],
      [E18 / 10n, E18 / 10n],
    ]);
    expect(
      planned(s)
        .filter((e) => e.assetOut === mETH)
        .map((e) => [e.status, e.notBefore]),
    ).toEqual([
      ["pending", OPENS],
      ["pending", OPENS],
    ]);
  });

  it("drift: the stock legs waiting for the open count as held, so later batches while closed don't send the stock its deficit again", async () => {
    // Another strategy's stock leg waits as well: it is that strategy's money, not this one's.
    await app.scheduler.run(app.store.getStrategy((await stockPot("market_hours", HALF)).id)!, false);
    const s = await stockPot("market_hours", HALF, { rebalance: "drift" });
    const stockShares: number[] = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        at(new Date(SATURDAY.getTime() + i * 3_600_000));
        await deposit(s);
      }
      await app.scheduler.tick();
      // the crypto leg buys at once, so the next batch sees it held
      for (const e of dueNow(s)) expect((await drive(e.id)).status).toBe("confirmed");
      const batch = planned(s)[0]!.batchId!;
      const stock = Number(BigInt(legOf(s, mETH, batch).amountIn));
      const crypto = Number(BigInt(legOf(s, mBTC, batch).amountIn));
      stockShares.push(stock / (stock + crypto));
    }
    // Without them the second batch would give the stock 75%, the third about 83%.
    for (const share of stockShares) expect(share).toBeGreaterThan(0.45), expect(share).toBeLessThan(0.55);
  });

  it("drift: a buy planned to run at once and not bought yet is still left out of the holdings, as before", async () => {
    at(MONDAY_OPEN);
    const s = await stockPot("market_hours", HALF, { rebalance: "drift" });
    await app.scheduler.tick();
    expect(await drive(legOf(s, mBTC).id)).toMatchObject({ status: "confirmed" }); // the stock leg stays pending, not started
    at("2026-12-14T15:05:00Z");
    await deposit(s);
    await app.scheduler.tick();
    const batch = planned(s)[0]!.batchId!;
    const stock = Number(BigInt(legOf(s, mETH, batch).amountIn));
    const crypto = Number(BigInt(legOf(s, mBTC, batch).amountIn));
    expect(stock / (stock + crypto)).toBeGreaterThan(0.7);
  });

  it("a stock leg planned on Saturday counts toward the daily cap of Monday, where it buys, and not of Saturday", async () => {
    const s = await stockPot("market_hours", HALF, { dailyCapUsd: 400 });
    await app.scheduler.tick();
    expect(await drive(legOf(s, mBTC).id)).toMatchObject({ status: "confirmed", usdValue: 300 });
    const waiting = legOf(s, mETH);

    at(MONDAY_OPEN);
    await deposit(s);
    await app.scheduler.tick();
    expect(await drive(waiting.id)).toMatchObject({ status: "confirmed", usdValue: 300 });
    const monday = planned(s).filter((e) => e.batchId !== waiting.batchId);
    expect(monday).toHaveLength(2);
    const done = [];
    for (const e of monday.reverse()) done.push(await drive(e.id));
    expect(done.map((e) => e.status).sort()).toEqual(["confirmed", "skipped"]);
    expect(done.find((e) => e.status === "confirmed")!.usdValue).toBeCloseTo(100, 6);
    expect(done.find((e) => e.status === "skipped")!.error).toBe("Deferred: Daily cap of $400 reached; returned to the pot");
    expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(400, 6);
    at(SATURDAY);
    expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(300, 6);
  });

  it("a run an API key forces keeps the stock legs waiting for the open: only the owner may buy them outside the session", async () => {
    const s = await stockPot("market_hours", HALF);
    expect(await app.scheduler.run(app.store.getStrategy(s.id)!, "agent")).toHaveLength(2);
    expect(dueNow(s).map((e) => e.assetOut)).toEqual([mBTC]);
    const stock = legOf(s, mETH);
    expect(stock.notBefore).toBe(OPENS);
    expect(stock.params.forced).toBeUndefined();
  });

  it("a stock leg held past its open counts toward the day it buys, not the day it could first run", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const waiting = legOf(s, mETH);
    at(new Date(MONDAY_OPEN.getTime() + 86_400_000)); // Tuesday: the emergency stop or a retry kept it waiting
    expect(await drive(waiting.id)).toMatchObject({ status: "confirmed", usdValue: 300 });
    expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(300, 6);
  });

  it("a forced run plans every leg now and buys the stock at once, as before", async () => {
    const s = await stockPot("market_hours", HALF);
    expect(await app.scheduler.run(app.store.getStrategy(s.id)!, "owner")).toHaveLength(2);
    expect(
      dueNow(s)
        .map((e) => e.assetOut)
        .sort(),
    ).toEqual([mBTC, mETH].sort());
    const stock = legOf(s, mETH);
    expect(stock).toMatchObject({ notBefore: null, nextAttemptAt: 0, error: null, params: { forced: true } });
    expect(await drive(stock.id)).toMatchObject({ status: "confirmed", attempts: 1 });
  });

  it("a waiting stock leg is not started before the open, waits out the emergency stop, and is bought once both allow it", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const stock = legOf(s, mETH);
    const quote = vi.spyOn(app.chains.mock, "quote");
    const quoted = (token: string) => quote.mock.calls.filter(([q]) => q.assetOut === token).length;
    for (let i = 0; i < 3; i++) await app.executor.tick();
    expect(app.store.getExecution(legOf(s, mBTC).id)!.status).toBe("confirmed");
    expect(quoted(mETH)).toBe(0);
    expect(app.store.getExecution(stock.id)).toMatchObject({ status: "pending", attempts: 0, txs: [] });

    at(MONDAY_OPEN);
    app.store.updateSettings({ killSwitch: true });
    await app.executor.tick();
    expect(quoted(mETH)).toBe(0);
    app.store.updateSettings({ killSwitch: false });
    for (let i = 0; i < 3 && app.store.getExecution(stock.id)!.status !== "confirmed"; i++) await app.executor.tick();
    expect(app.store.getExecution(stock.id)).toMatchObject({ status: "confirmed", attempts: 1 });
    expect(quoted(mETH)).toBe(1);
  });

  it("taking the stock out of the basket cancels its waiting leg and returns its money to the pot, once", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const stock = legOf(s, mETH);
    const basketId = (s.allocation as { basketId: string }).basketId;
    const edit = async (items: { token: string; weightBps: number }[]) => {
      const b = app.store.getBasket(basketId)!;
      expect((await call("PUT", `/api/baskets/${basketId}`, { name: b.name, chain: b.chain, items })).status).toBe(200);
      await app.scheduler.drain(5_000);
    };
    await edit([{ token: mBTC, weightBps: 10_000 }]);
    expect(app.store.getExecution(stock.id)).toMatchObject({
      status: "cancelled",
      error: "Cancelled: removed from the basket; the money went back to the pot",
    });
    await edit([
      { token: mBTC, weightBps: 9_000 },
      { token: mUSD, weightBps: 1_000 },
    ]);
    expect(app.store.db.prepare("SELECT asset, amount FROM credits WHERE source_execution_id = ?").all(stock.id)).toEqual([
      { asset: NATIVE, amount: stock.amountIn },
    ]);
  });

  it("an operator's cancel drops a waiting stock leg for good, and its money goes back to the pot once", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const stock = legOf(s, mETH);
    expect((await call("POST", `/api/executions/${stock.id}/cancel`)).status).toBe(200);
    expect(app.store.getExecution(stock.id)).toMatchObject({ status: "cancelled", error: "Cancelled by operator" });
    // Nothing was signed: the leg's money is back in the pot, exactly once (a second cancel is refused).
    expect(app.store.returnedCredit(stock.id)).toMatchObject({ amount: stock.amountIn });
    expect((await call("POST", `/api/executions/${stock.id}/cancel`)).status).toBe(409);
  });

  it("a waiting stock leg of a strategy switched off before the open is skipped at the open, its money back in the pot", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const stock = legOf(s, mETH);
    expect((await call("PATCH", `/api/strategies/${s.id}`, { enabled: false })).status).toBe(200);
    at(MONDAY_OPEN);
    expect(await drive(stock.id)).toMatchObject({ status: "skipped", error: "Strategy was disabled or deleted" });
    // The money waits in the pot of the switched-off strategy: back in the books, never lost from them.
    expect(app.store.returnedCredit(stock.id)).toMatchObject({ amount: stock.amountIn });
  });

  it("a waiting stock leg whose issuer halts trading before the open goes back to the pot at the open, unsigned", async () => {
    const s = await stockPot("market_hours", HALF);
    await app.scheduler.tick();
    const stock = legOf(s, mETH);
    await markStock(true);
    at(MONDAY_OPEN);
    const sign = vi.spyOn(app.chains.mock, "sign");
    expect(await drive(stock.id)).toMatchObject({ status: "skipped", error: "Deferred: METH: the issuer halted trading; returned to the pot" });
    expect(app.store.hasReturnedCredit(stock.id)).toBe(true);
    expect(sign).not.toHaveBeenCalled();
  });

  describe("the executor's own check (a stock buy that comes due while the market is closed all the same)", () => {
    async function setup(tradingHours: "market_hours" | "any" = "market_hours") {
      await markStock();
      const w = await wallet();
      return { w, s: await strategy(w, { stockRules: { tradingHours, maxPremiumPct: 2 } }, HALF) };
    }

    it("pushes it to the open: not quoted, not signed, no attempt used, and counted on the day it can run", async () => {
      const { w, s } = await setup();
      const e = autoBuy(w, s, { assetOut: mETH }); // planned during the session and retried, or a holiday the calendar does not know
      const quote = vi.spyOn(app.chains.mock, "quote");
      await app.executor.tick();
      expect(app.store.getExecution(e.id)).toMatchObject({
        status: "pending",
        attempts: 0,
        nextAttemptAt: Date.parse(OPENS),
        notBefore: OPENS,
        error: WAITS,
        txs: [],
      });
      expect(quote).not.toHaveBeenCalled();
      at(MONDAY_OPEN);
      expect(await drive(e.id)).toMatchObject({ status: "confirmed", attempts: 1, usdValue: 60 });
      expect(app.store.spentTodayUsd(s.id)).toBeCloseTo(60, 6);
    });

    it("checks again right before signing: a market that closed during the quote puts the buy back unsigned, its attempt given back", async () => {
      at("2026-12-14T20:59:00Z"); // Monday 15:59 in New York
      const { w, s } = await setup();
      const e = autoBuy(w, s, { assetOut: mETH });
      const mock = app.chains.mock;
      const real = mock.quote.bind(mock);
      vi.spyOn(mock, "quote").mockImplementation(async (req) => {
        at("2026-12-14T21:00:00Z"); // 16:00: closed
        return real(req);
      });
      const sign = vi.spyOn(mock, "sign");
      await app.executor.tick();
      expect(app.store.getExecution(e.id)).toMatchObject({
        status: "pending",
        attempts: 0,
        notBefore: "2026-12-15T14:30:00.000Z",
        nextAttemptAt: Date.parse("2026-12-15T14:30:00.000Z"),
        txs: [],
      });
      expect(sign).not.toHaveBeenCalled();
    });

    it("leaves manual buys and the buys of a forced run alone: the owner asked for them", async () => {
      const { w, s } = await setup();
      expect(await drive(queue(w, { assetOut: mETH }).id)).toMatchObject({ status: "confirmed" });
      expect(await drive(autoBuy(w, s, { assetOut: mETH, params: { forced: true } }).id)).toMatchObject({ status: "confirmed" });
    });

    it("leaves crypto buys alone, and the stock buys of a strategy that allows any time", async () => {
      const { w, s } = await setup();
      expect(await drive(autoBuy(w, s, { assetOut: mBTC }).id)).toMatchObject({ status: "confirmed" });
      const any = await setup("any");
      expect(await drive(autoBuy(any.w, any.s, { assetOut: mETH }).id)).toMatchObject({ status: "confirmed" });
    });

    it("skips the stock buy of a disabled strategy when it comes due instead of holding it for the open", async () => {
      const { w, s } = await setup();
      app.store.setStrategyEnabled(s.id, false);
      expect(await drive(autoBuy(w, s, { assetOut: mETH }).id, 2)).toMatchObject({ status: "skipped", error: "Strategy was disabled or deleted" });
    });
  });
});

// =====================================================================================================================

describe("paper and live on a real network's code path (Sepolia, answered by an in-memory simulator)", () => {
  const SWITCHED_OFF = "Live trading is off, so this was not signed; nothing was sent";
  const paperNote = (id: string) => logged("executor.paper", id).map((ev) => ev.message.split(" — ")[0]);

  describe("when the environment does not allow live trading", () => {
    onApp({ testnet: true });

    it("only paper-trades, even with the owner's switch on live: simulated, never signed; what was confirmed live fails", async () => {
      const w = await wallet("sepolia");
      app.store.updateSettings({ tradingMode: "live" }); // e.g. left on from a run that allowed it
      const sign = vi.spyOn(testnet!, "sign");
      expect(await drive(queue(w).id)).toMatchObject({ status: "failed", error: SWITCHED_OFF, txs: [] });
      const e = queue(w, { params: { runMode: "paper" } });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "confirmed", mode: "paper", txs: [] });
      expect(done.actualOut).toBe(done.expectedOut);
      expect(paperNote(e.id)).toEqual(["Paper trade: simulated successfully"]);
      expect(sign).not.toHaveBeenCalled();
      expect(await testnet!.getBalance(w.address, mBTC)).toBe(0n);
    });
  });

  describe("when the environment allows live trading", () => {
    onApp({ env: { DIVERSIFY_ALLOW_LIVE: "true" }, testnet: true });
    const live = () => app.store.updateSettings({ tradingMode: "live" });
    const paper = () => app.store.updateSettings({ tradingMode: "paper" });

    it("only paper-trades while the owner's switch is on paper", async () => {
      const w = await wallet("sepolia");
      const sign = vi.spyOn(testnet!, "sign");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "confirmed", mode: "paper", txs: [] });
      expect(sign).not.toHaveBeenCalled();
    });

    it("signs and sends once the environment and the owner's switch both say live", async () => {
      const w = await wallet("sepolia");
      live();
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "confirmed", mode: "live" });
      expect(done.txs.map((t) => [t.label, t.state])).toEqual([["swap", "confirmed"]]);
      expect(await testnet!.getBalance(w.address, mBTC)).toBe(BigInt(done.actualOut!));
    });

    it.each(["manual_buy", "withdraw"] as const)("a %s confirmed on paper stays on paper after live was switched on", async (kind) => {
      const w = await wallet("sepolia");
      const e = queue(w, { kind, ...(kind === "withdraw" ? { assetOut: null, toAddress: COLD } : {}) });
      live();
      const sign = vi.spyOn(testnet!, "sign");
      expect(await drive(e.id)).toMatchObject({ status: "confirmed", mode: "paper", txs: [] });
      expect(sign).not.toHaveBeenCalled();
    });

    it.each(["manual_buy", "withdraw"] as const)(
      "a %s confirmed live is never filled on paper after live was switched off; it can be retried",
      async (kind) => {
        const w = await wallet("sepolia");
        live();
        const e = queue(w, { kind, mode: "live", ...(kind === "withdraw" ? { assetOut: null, toAddress: COLD } : {}) });
        paper();
        const before = await testnet!.getBalance(w.address, NATIVE);
        expect(await drive(e.id)).toMatchObject({ status: "failed", mode: "live", error: SWITCHED_OFF, actualOut: null, txs: [] });
        expect(paperNote(e.id)).toEqual([]);
        expect(await testnet!.getBalance(w.address, NATIVE)).toBe(before);
        live();
        addToBook("sepolia", COLD);
        expect((await call("POST", `/api/executions/${e.id}/retry`)).status).toBe(200);
        expect(await drive(e.id)).toMatchObject({ status: "confirmed", mode: "live", txs: [expect.objectContaining({ state: "confirmed" })] });
      },
    );

    it("a one-time run confirmed live buys nothing on paper: its money is back in the pot, and the run says what was not bought", async () => {
      const w = await wallet("sepolia", { [NATIVE]: E18, [mUSD]: usd(100) });
      const s = await strategy(w, { enabled: false, triggerAssets: [mUSD], maxAssetsPerBuy: 2 }, [
        { token: mBTC, weightBps: 5_000 },
        { token: mETH, weightBps: 5_000 },
      ]);
      live();
      const planned = await call<Run>("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: usd(100).toString() });
      expect(planned.status, JSON.stringify(planned.body)).toBe(200);
      const { id, planHash } = planned.body;
      expect((await call("POST", `/api/runs/${id}/confirm`, { planHash, acknowledgeLive: true })).status).toBe(200);
      vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
      const { batchId } = (await call<Run>("POST", `/api/runs/${id}/execute`)).body;
      const [first, second] = app.store.batchExecutions(batchId!);
      expect(await drive(first!.id)).toMatchObject({ status: "confirmed", mode: "live" });

      paper();
      expect(await drive(second!.id)).toMatchObject({ status: "failed", error: SWITCHED_OFF, actualOut: null, txs: [] });
      expect(paperNote(second!.id)).toEqual([]);
      const run = (await call<Run>("GET", `/api/runs/${id}`)).body;
      expect(run).toMatchObject({ status: "done", report: { done: true, confirmed: 1, spent: usd(50).toString(), returnedToPot: usd(50).toString() } });
      expect(run.report!.legs.find((l) => l.executionId === second!.id)).toMatchObject({ token: second!.assetOut, status: "failed", error: SWITCHED_OFF });
      expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([usd(50).toString()]);
      expect(await testnet!.getBalance(w.address, mUSD)).toBe(usd(50));
    });

    it("the purchase after a bridge is never filled on paper: its money waits for the owner, who buys once live is on again", async () => {
      const w = await wallet("sepolia", { [NATIVE]: E18, [mUSD]: usd(50) }); // where the bridged money arrived
      live();
      const op = insertBridgeOp(app.store, {
        adapter: "cctp",
        sourceChain: "sepolia",
        destChain: "sepolia",
        sourceWalletId: w.id,
        destWalletId: w.id,
        recipient: w.address,
        sourceAsset: mUSD,
        destAsset: mUSD,
        amount: usd(50).toString(),
        plan: { minReceive: usd(50).toString(), maxWaitSec: 3_600, buy: { token: mBTC, slippageBps: 100, maxPriceImpactBps: 300 } } as BridgePlan,
        createdBy: "owner",
      });
      app.store.db.prepare("UPDATE bridge_ops SET state = 'DESTINATION_RECEIVED' WHERE id = ?").run(op.id);
      const now = () => getBridgeOp(app.store, op.id)!;
      const step = async () => (await app.bridge.step(now()), now());
      vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);

      paper(); // while the money was on its way
      const queued = await step();
      expect(queued.state).toBe("DESTINATION_EXECUTION");
      expect(await drive(queued.buyExecutionId!)).toMatchObject({ status: "failed", error: SWITCHED_OFF, actualOut: null, txs: [] });
      const asked = await step();
      expect(asked).toMatchObject({ state: "REQUOTE_REQUIRED", note: `The purchase failed: ${SWITCHED_OFF}. The USDC is on the destination wallet` });
      expect(await testnet!.getBalance(w.address, mUSD)).toBe(usd(50));

      live();
      const again = app.bridge.requote(op.id, {}, "owner");
      const bought = await drive(again.buyExecutionId!);
      expect(bought, bought.error ?? "").toMatchObject({ status: "confirmed", mode: "live" });
      expect(await step()).toMatchObject({ state: "SETTLED", note: expect.stringMatching(/^Bought: /) });
      expect(await testnet!.getBalance(w.address, mBTC)).toBe(BigInt(bought.actualOut!));
    });

    it.each(["manual_buy", "withdraw"] as const)("a %s queued before the mode was stored fails instead of signing live", async (kind) => {
      const w = await wallet("sepolia");
      const e = queue(w, { kind, params: { runMode: undefined }, ...(kind === "withdraw" ? { assetOut: null, toAddress: COLD } : {}) });
      live();
      const sign = vi.spyOn(testnet!, "sign");
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "failed", txs: [] });
      expect(done.error).toMatch(/not stored.*start it again/i);
      expect(sign).not.toHaveBeenCalled();
    });

    it.each([
      ["the chain's coin", NATIVE, E18 / 10n],
      ["a token, after its approval landed", mUSD, 50_000_000n],
    ] as const)("a buy confirmed live and refused by the market is tried again live, with one swap in the end: %s", async (_, assetIn, amountIn) => {
      const w = await wallet("sepolia");
      if (assetIn !== NATIVE) testnet!.injectDeposit(w.address, assetIn, amountIn);
      live();
      const real = testnet!.simulate.bind(testnet!);
      let refusals = 2;
      vi.spyOn(testnet!, "simulate").mockImplementation(async (tx, from) => {
        if (tx.label !== "swap" || refusals-- <= 0) return real(tx, from);
        const failure = programFailure("custom program error: 0x1771", [`Program ${JUPITER_V6} failed: custom program error: 0x1771`]);
        return { ok: false, error: "custom program error", fee: null, amountOut: null, failure };
      });
      let e = queue(w, { assetIn, amountIn: amountIn.toString() });
      for (let i = 0; i < 6 && e.status !== "confirmed"; i++) {
        app.store.db.prepare("UPDATE executions SET next_attempt_at = 0 WHERE id = ?").run(e.id);
        e = await drive(e.id);
        expect(e.params.runMode).toBe("live");
      }
      expect(e, e.error ?? "").toMatchObject({ status: "confirmed", mode: "live" });
      expect(refusals).toBeLessThan(0);
      expect(e.txs.filter((t) => t.label === "swap")).toHaveLength(1);
    });

    it("stops before the simulation when the switch goes off while the trade is quoted", async () => {
      const w = await wallet("sepolia");
      live();
      const real = testnet!.quote.bind(testnet!);
      vi.spyOn(testnet!, "quote").mockImplementation(async (req) => {
        paper();
        return real(req);
      });
      const simulate = vi.spyOn(testnet!, "simulate");
      const sign = vi.spyOn(testnet!, "sign");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "failed", error: "Live trading is not enabled" });
      expect(simulate).not.toHaveBeenCalled();
      expect(sign).not.toHaveBeenCalled();
    });

    it("never signs when the switch goes off during the simulation", async () => {
      const w = await wallet("sepolia");
      live();
      const real = testnet!.simulate.bind(testnet!);
      vi.spyOn(testnet!, "simulate").mockImplementation(async (tx, from) => {
        paper();
        return real(tx, from);
      });
      const sign = vi.spyOn(testnet!, "sign");
      const done = await drive(queue(w).id);
      expect(done).toMatchObject({ status: "failed", error: "Live trading is not enabled" });
      expect(sign).not.toHaveBeenCalled();
    });

    it("parks a transaction signed just before the switch went off, and sends it once live is back on", async () => {
      const w = await wallet("sepolia");
      live();
      const real = testnet!.sign.bind(testnet!);
      const sign = vi.spyOn(testnet!, "sign").mockImplementation(async (tx, key, opts) => {
        const signed = await real(tx, key, opts);
        paper();
        return signed;
      });
      const broadcast = vi.spyOn(testnet!, "broadcast");
      const e = queue(w);
      const parked = await drive(e.id, 1);
      expect(parked).toMatchObject({ status: "signed", error: "Signed, not sent: live trading is off" });
      expect(broadcast).not.toHaveBeenCalled();

      sign.mockRestore();
      live();
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "confirmed", mode: "live", txHash: parked.txHash });
      expect(broadcast).toHaveBeenCalledTimes(1);
    });

    it("keeps the forward of a paper buy on paper, even after live was switched on", async () => {
      const w = await wallet("sepolia");
      const buy = await drive(queue(w, { toAddress: COLD }).id); // forward policy: bought to the wallet, then sent on
      expect(buy).toMatchObject({ status: "confirmed", mode: "paper", delivery: "forward" });
      const [child] = app.store.childExecutions([buy.id]);
      expect(child).toMatchObject({ kind: "forward", mode: "paper", amountIn: buy.actualOut });
      live();
      const sign = vi.spyOn(testnet!, "sign");
      const fwd = await drive(child!.id);
      expect(fwd).toMatchObject({ status: "confirmed", mode: "paper", txs: [] });
      expect(paperNote(child!.id)).toEqual(["Paper trade: quote only"]);
      expect(sign).not.toHaveBeenCalled();
      expect(await testnet!.getBalance(COLD, mBTC)).toBe(0n);
    });

    it("keeps money that only exists in a test on paper, whatever the switches say", async () => {
      const w = await wallet("sepolia");
      live();
      const deposit = app.monitor.simulate(app.store.getWallet(w.id)!, NATIVE, E18);
      expect(deposit.simulated).toBe(true);
      const sign = vi.spyOn(testnet!, "sign");
      const simulate = vi.spyOn(testnet!, "simulate");
      const simulated = [
        queue(w, { params: { simulated: true } }),
        queue(w, { depositId: deposit.id }),
        // Five times what the wallet really holds: only the simulated deposit is behind it.
        queue(w, { kind: "withdraw", assetOut: null, amountIn: (5n * E18).toString(), toAddress: COLD, params: { simulated: true } }),
      ];
      for (const e of simulated) {
        const done = await drive(e.id);
        expect(done).toMatchObject({ status: "confirmed", mode: "paper", txs: [] });
        expect(paperNote(e.id)).toEqual(["Paper trade: quote only"]);
      }
      expect(sign).not.toHaveBeenCalled();
      expect(simulate).not.toHaveBeenCalled();
    });

    it("refuses a paper trade whose simulation fails, as a live one would be", async () => {
      const w = await wallet("sepolia");
      const done = await drive(queue(w, { assetOut: mRUG }).id); // the simulator's honeypot
      expect(done).toMatchObject({ status: "failed", error: "Simulation failed: execution reverted: TRANSFER_FROM_FAILED (honeypot)" });
    });

    it("records a paper withdrawal of the whole coin balance as live would send it: the balance minus the fee (#11)", async () => {
      const w = await wallet("sepolia");
      const done = await drive(queue(w, { kind: "withdraw", assetOut: null, amountIn: E18.toString(), toAddress: COLD }).id);
      expect(done, done.error ?? "").toMatchObject({ status: "confirmed", mode: "paper", txs: [], amountIn: (E18 - FEE).toString() });
      expect(publicExecution(done).note).toBe("Sent balance minus the network fee");
      expect(paperNote(done.id)).toEqual(["Paper trade: simulated successfully"]);
    });

    it("simulates the approval of a token buy and quotes the swap that depends on it", async () => {
      const w = await wallet("sepolia", { [NATIVE]: E18, [mUSD]: usd(100) });
      const e = queue(w, { assetIn: mUSD, amountIn: usd(50).toString() });
      expect(await drive(e.id)).toMatchObject({ status: "confirmed", mode: "paper" });
      expect(paperNote(e.id)).toEqual(["Paper trade: approve simulated, swap quoted"]);
    });

    it("leaves a paper trade cancelled while it was simulated as it is, quietly", async () => {
      const w = await wallet("sepolia");
      const e = queue(w);
      const real = testnet!.simulate.bind(testnet!);
      vi.spyOn(testnet!, "simulate").mockImplementation(async (tx, from) => {
        expect((await call("POST", `/api/executions/${e.id}/cancel`)).status).toBe(200);
        return real(tx, from);
      });
      const done = await drive(e.id);
      expect(done).toMatchObject({ status: "cancelled", actualOut: null });
      expect(logged("executor.paper", e.id)).toEqual([]);
      expect(logged("executor.late", e.id)).toEqual([]);
    });
  });
});
