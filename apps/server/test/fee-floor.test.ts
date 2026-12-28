import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_BASKET_ITEMS, NATIVE, type BuyFee, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { setVaultMeta, type ExecutionRow } from "../src/db/store.ts";
import { configFingerprint } from "../src/engine/replan.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";
import { settleUnspent } from "../src/engine/settlement.ts";
import { walletAad } from "../src/vault/vault.ts";

/**
 * Issue #26 replayed on the simulator: a 7-token basket, a $4.40 USDT deposit, a swap fee of about $0.02 and an approval of
 * about $0.004. The fee limit is applied when the batch is planned, so no leg is ever planned that the executor would then
 * send back to the pot.
 */

// The simulator has four tokens to buy; the basket of the issue has seven. These exist for this file only (each test file
// runs in its own module graph), priced like the real ones.
const ISSUE_TOKENS = [
  ["AAVE", 300, 2250],
  ["UNI", 9, 1950],
  ["LINK", 23, 1450],
  ["ENA", 0.6, 1450],
  ["ONDO", 1.1, 1450],
  ["LIT", 0.9, 770],
  ["FT", 0.5, 680],
] as const;
const BASKET = ISSUE_TOKENS.map(([symbol, priceUsd, weightBps], i) => {
  const address = `0x00000000000000000000000000000000000000f${i + 1}`;
  MOCK_TOKENS.push({ address, symbol: `m${symbol}`, name: `Mock ${symbol}`, decimals: 18, priceUsd });
  return { token: address, weightBps };
});
const [AAVE, UNI, LINK, ENA, ONDO, LIT, FT] = BASKET.map((b) => b.token);
const mUSD = MOCK_TOKENS[0]!.address;
const mBTC = MOCK_TOKENS[1]!.address;
const E18 = 10n ** 18n;
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(Math.round(n * 1e6)); // mUSD has 6 decimals
/** A fee of `usd` dollars in the simulator's coin. */
const coin = (usd: number) => BigInt(Math.round((usd / MOCK_NATIVE_PRICE_USD) * 1e18));

let app: App;
let server: FastifyInstance;
let defaults: ReturnType<App["store"]["getSettings"]>;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-fee-floor-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  defaults = app.store.getSettings();
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  app.store.updateSettings(defaults);
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

/** Today's mainnet fees of the issue: ~$0.02 a swap and ~$0.004 an approval, $0.024 a buy paid with a token. */
function issueFees(swapUsd = 0.02, approvalUsd = 0.004): void {
  vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(swapUsd));
  vi.spyOn(app.chains.mock, "estimateApprovalFee").mockResolvedValue(coin(approvalUsd));
}

/** A strategy's own wallet with `gas` of the coin (1 by default, well above the reserve), recorded before the strategy exists. */
async function wallet(gas = E18): Promise<Wallet> {
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `Wallet ${++seq}` });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (gas > 0n) app.chains.mock.injectDeposit(res.body.address, NATIVE, gas);
  await app.monitor.tick("mock");
  return res.body;
}

/** A wallet holding `native` of the coin, below a gas reserve of `reserve` (base units; the coin is $600). */
async function belowReserve(native: bigint, reserve: bigint): Promise<Wallet> {
  app.store.updateSettings({ gasReserve: { ...app.store.getSettings().gasReserve, mock: reserve.toString() } });
  return wallet(native);
}

/** The wallet of the issue: 0.00046 coin, just under a 0.0005 reserve (mainnet's), after the first batch's fees. */
const lowOnGas = () => belowReserve(460_000_000_000_000n, 500_000_000_000_000n);

/** Seven tokens of (nearly) equal weight: how many legs a batch makes depends on the floor and the fee budget alone. */
const EVEN = BASKET.map((b, i) => ({ token: b.token, weightBps: i < 6 ? 1430 : 1420 }));

async function strategy(w: Wallet, patch: Record<string, unknown> = {}, items: { token: string; weightBps: number }[] = BASKET): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Basket ${++seq}`, chain: "mock", items });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: `WEB3 ${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxAssetsPerBuy: 20,
    maxFeePct: 2,
    // These tests are about what a strategy always did: a leg below the floor is dropped. New strategies start adaptive.
    executionMode: "instant",
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

/** A real deposit to the wallet, scanned and batched: the buys it planned. */
async function deposit(w: Wallet, asset: string, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, asset, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  // Largest first: the order the batch planned its legs in, whatever order they were written in.
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!)
    .sort((a, b) => (BigInt(b.amountIn) > BigInt(a.amountIn) ? 1 : BigInt(b.amountIn) < BigInt(a.amountIn) ? -1 : 0));
}

const waiting = async (s: Strategy) => (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.waitingReason;
const amountUsd = (e: ExecutionRow) => Number(e.amountIn) / 1e6;

describe("issue #26: a $4.40 deposit into a 7-token basket at ~$0.024 a buy", () => {
  it("plans no leg below the fee floor ($0.024 at 2% = $1.20), and every leg it plans is bought: nothing goes back to the pot", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w);
    const legs = await deposit(w, mUSD, usd(4.4));

    // Not seven legs of $0.29 to $0.99: the two largest weights, each well above $1.20.
    expect(legs.map((e) => e.kind)).toEqual(["auto_buy", "auto_buy"]);
    expect(legs.map((e) => e.assetOut)).toEqual([AAVE, UNI]);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
    // Split between the two by their weights (22.5 : 19.5).
    expect(legs.map((e) => amountUsd(e))).toEqual([expect.closeTo(2.36, 2), expect.closeTo(2.04, 2)]);
    expect(legs.reduce((sum, e) => sum + BigInt(e.amountIn), 0n)).toBe(usd(4.4));
    const batch = app.store.getBatch(legs[0]!.batchId!)!;
    expect(batch.plan.feeEstimateUsd).toBeCloseTo(2 * 0.024, 10);

    for (const e of legs) {
      const done = await app.executor.drive(e.id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(app.store.hasReturnedCredit(e.id)).toBe(false);
    }
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(app.store.getKv(`cooldown:${s.id}`)).toBeNull();
  });

  it("at 1% the smallest buy is $2.40: the whole deposit is one leg", async () => {
    issueFees();
    const w = await wallet();
    await strategy(w, { maxFeePct: 1 });
    const legs = await deposit(w, mUSD, usd(4.4));
    expect(legs.map((e) => [e.assetOut, e.amountIn])).toEqual([[AAVE, usd(4.4).toString()]]);
  });

  it("counts the approval: without it ($0.02 a buy) the floor is $1.00 and the same deposit makes three legs", async () => {
    issueFees(0.02, 0);
    const w = await wallet();
    await strategy(w);
    const legs = await deposit(w, mUSD, usd(4.4));
    expect(legs).toHaveLength(3);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1);
  });
});

describe("a shared fee budget (feePolicy portfolio): issue #26's $4.40 over 7 tokens at ~$0.024 a buy, 2%", () => {
  it("buys three legs where each-on-its-own buys two: the batch pays at most 2% of $4.40, each buy at most 6% of itself", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { feePolicy: "portfolio" });
    const legs = await deposit(w, mUSD, usd(4.4));
    expect(legs.map((e) => e.assetOut)).toEqual([AAVE, UNI, LINK]);
    // Each buy carries its share of the $0.088 budget, and the shares never add up to more than it.
    const shares = legs.map((e) => e.params.feeAllowanceUsd as number);
    for (const [i, e] of legs.entries()) expect(shares[i]).toBeLessThanOrEqual(0.06 * amountUsd(e) + 1e-12);
    expect(shares.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(0.088 + 1e-9);
    for (const e of legs) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("holds a buy to its share: a fee that grew past it sends the buy back to the pot", async () => {
    issueFees();
    const w = await wallet();
    await strategy(w, { feePolicy: "portfolio" });
    const [first] = await deposit(w, mUSD, usd(4.4));
    issueFees(0.04);
    const after = await app.executor.drive(first!.id);
    expect(after.status).toBe("skipped");
    expect(after.error).toMatch(/over this \$\d+\.\d+ buy's share of the batch's fee budget/);
  });

  it("is refused as hybrid without a per-buy cap, and with a cap below the batch limit", async () => {
    const w = await wallet();
    const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Basket ${++seq}`, chain: "mock", items: BASKET });
    const base = {
      name: "H",
      enabled: false,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.body.id },
      maxFeePct: 2,
    };
    expect((await call("POST", "/api/strategies", { ...base, feePolicy: "hybrid" })).status).toBe(400);
    expect((await call("POST", "/api/strategies", { ...base, feePolicy: "portfolio", maxLegFeePct: 1 })).status).toBe(400);
    const ok = await call<Strategy>("POST", "/api/strategies", { ...base, feePolicy: "hybrid", maxLegFeePct: 4 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ feePolicy: "hybrid", maxLegFeePct: 4 });
  });
});

describe('maxAssetsPerBuy "auto"', () => {
  it("is saved and read back as auto, and makes as many legs as are worth making", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "auto" });
    expect(s.maxAssetsPerBuy).toBe("auto");
    expect(app.store.getStrategy(s.id)!.maxAssetsPerBuy).toBe("auto");
    // $4.40 at $1.20 a buy paid for two legs; neither is worth making ($4.80, a fee of a quarter of the limit), so one is bought (ADR 0024).
    expect((await deposit(w, mUSD, usd(4.4))).map((e) => e.assetOut)).toEqual([AAVE]);
    // $20 buys three worth making, and never the token just bought ahead of the ones behind.
    const legs = await deposit(w, mUSD, usd(20));
    expect(legs).toHaveLength(3);
    expect(legs.map((e) => e.assetOut)).not.toContain(AAVE);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(4.8);
    // $140 pays for all seven at their weights (the smallest, 6.8%, is $9.52).
    expect(await deposit(w, mUSD, usd(140))).toHaveLength(7);
  });

  it("is refused in any other spelling, and numbers keep their range", async () => {
    const w = await wallet();
    for (const maxAssetsPerBuy of ["Auto", "max", 0, MAX_BASKET_ITEMS + 1, 2.5]) {
      const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Basket ${++seq}`, chain: "mock", items: BASKET });
      const res = await call("POST", "/api/strategies", {
        name: `Bad ${seq}`,
        walletId: w.id,
        allocation: { mode: "basket", basketId: basket.body.id },
        maxAssetsPerBuy,
      });
      expect(res.status, String(maxAssetsPerBuy)).toBe(400);
    }
  });
});

describe("what the panel shows as one buy's fee", () => {
  it("counts the approval a token buy sends first, and 2.1 times as much from a vault", async () => {
    issueFees();
    const own = await wallet();
    const res = await call<BuyFee>("GET", `/api/chains/mock/buy-fee?walletId=${own.id}`);
    expect(res.status).toBe(200);
    expect(res.body.token.economy).toBeCloseTo(0.024, 10);
    expect(res.body.native.economy).toBeCloseTo(0.02, 10);
    // Without a wallet (a new address): a wallet of its own.
    expect((await call<BuyFee>("GET", "/api/chains/mock/buy-fee")).body).toEqual(res.body);

    const { address: operator, secret } = app.chains.mock.generateKey();
    const id = randomUUID();
    const address = `0x${randomBytes(20).toString("hex")}`;
    app.store.insertWallet({
      id,
      chain: "mock",
      address,
      label: `Vault ${++seq}`,
      role: "deposit",
      secret: app.vault.encrypt(secret, walletAad({ id, chain: "mock", address })),
      keySource: "contract",
    });
    setVaultMeta(app.store, id, { owner: "0x3333333333333333333333333333333333333333", operator, salt: "0x01", deployed: true });
    expect((await call<BuyFee>("GET", `/api/chains/mock/buy-fee?walletId=${id}`)).body.token.economy).toBeCloseTo(0.0504, 10);
  });

  it("knows no fee it can't estimate, and no wallet or chain it doesn't run", async () => {
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockRejectedValue(new Error("rpc down"));
    expect((await call<BuyFee>("GET", "/api/chains/mock/buy-fee")).body.token).toEqual({ economy: null, standard: null, fast: null });
    expect((await call("GET", "/api/chains/mock/buy-fee?walletId=nope")).status).toBe(404);
    expect((await call("GET", "/api/chains/ethereum/buy-fee")).status).toBe(404);
    expect((await call("GET", "/api/chains/nowhere/buy-fee")).status).toBe(400);
  });
});

describe("a gas refill from the batch", () => {
  it("issue #26 with the wallet low on gas: the refill is sized for the swaps planned and counted in the fee estimate, and nothing is sent back", async () => {
    issueFees();
    const w = await lowOnGas();
    const s = await strategy(w);
    const all = await deposit(w, mUSD, usd(4.4));
    const topUp = all.find((e) => e.kind === "gas_topup")!;
    const legs = all.filter((e) => e.kind === "auto_buy");

    // Back to the reserve plus three buys at $0.024 (two legs and the refill itself): 0.00016 coin, $0.096. Not reserve + 20 swaps ($0.42).
    expect(topUp).toMatchObject({ assetIn: mUSD, assetOut: NATIVE, amountIn: usd(0.096).toString() });
    expect(legs.map((e) => e.assetOut)).toEqual([AAVE, UNI]);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
    // The refill's own swap and approval are in the estimate, and the whole batch stays within 2% of $4.40.
    const batch = app.store.getBatch(legs[0]!.batchId!)!;
    expect(batch.plan.feeEstimateUsd).toBeCloseTo(3 * 0.024, 10);
    expect(batch.plan.feeEstimateUsd!).toBeLessThanOrEqual(0.02 * 4.4);

    for (const e of all) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(all.some((e) => app.store.hasReturnedCredit(e.id))).toBe(false);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("never takes so much that a leg drops below the floor: a batch with room for one leg runs without the refill", async () => {
    issueFees();
    const w = await lowOnGas();
    await strategy(w);
    // $1.25 is one leg at $1.20; a refill of $0.096 would leave $1.15, and its fee would take the batch over 2% too.
    const all = await deposit(w, mUSD, usd(1.25));
    expect(all.map((e) => [e.kind, e.amountIn])).toEqual([["auto_buy", usd(1.25).toString()]]);
    expect(app.store.getBatch(all[0]!.batchId!)!.plan.feeEstimateUsd).toBeCloseTo(0.024, 10);
  });

  it("its fee comes out of the batch's fee budget: fewer legs than the floor alone would allow", async () => {
    issueFees();
    const w = await lowOnGas();
    await strategy(w, {}, EVEN);
    // $5.50 at $1.20 a buy makes four legs. A $0.144 refill leaves $5.36, still four legs by the floor, but 2% of $5.50 is
    // $0.11: the refill's $0.024 and four legs' $0.096 would be $0.12. Three legs fit.
    const all = await deposit(w, mUSD, usd(5.5));
    expect(all.filter((e) => e.kind === "gas_topup")).toHaveLength(1);
    const legs = all.filter((e) => e.kind === "auto_buy");
    expect(legs).toHaveLength(3);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
    const fee = app.store.getBatch(legs[0]!.batchId!)!.plan.feeEstimateUsd!;
    expect(fee).toBeCloseTo(4 * 0.024, 10);
    expect(fee).toBeLessThanOrEqual(0.02 * 5.5);
  });

  it("a large refill leaves fewer legs, each still at the floor", async () => {
    issueFees();
    // No coin at all and a 0.003 reserve: the refill takes its 15% cap, $1.44 of $9.60.
    const w = await belowReserve(0n, 3_000_000_000_000_000n);
    await strategy(w, {}, EVEN);
    const all = await deposit(w, mUSD, usd(9.6));
    expect(all.find((e) => e.kind === "gas_topup")!.amountIn).toBe(usd(1.44).toString());
    // $8.16 left: six legs of $1.36, not seven of $1.17 (the fee budget alone would allow seven).
    const legs = all.filter((e) => e.kind === "auto_buy");
    expect(legs).toHaveLength(6);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
  });

  it("is left out when what it leaves is below the strategy's minimum trade", async () => {
    issueFees();
    const w = await belowReserve(0n, 1_000_000_000_000_000n);
    await strategy(w, { minTradeUsd: 5 });
    // $5.50 is one $5 trade; a $0.65 refill would leave $4.85. The batch buys without it.
    const all = await deposit(w, mUSD, usd(5.5));
    expect(all.map((e) => [e.kind, e.amountIn])).toEqual([["auto_buy", usd(5.5).toString()]]);
  });

  it("is never bought from a batch that buys nothing", async () => {
    issueFees();
    const w = await lowOnGas();
    const s = await strategy(w);
    expect(await deposit(w, mUSD, usd(1))).toEqual([]);
    expect(await waiting(s)).toMatch(/^Accumulating: \$1\.00 in the pot/);
  });

  it("is not planned for a vault wallet, whose operator pays the gas; a vault's buy costs about 2.1 times as much", async () => {
    issueFees();
    const { address: operator, secret } = app.chains.mock.generateKey();
    const id = randomUUID();
    const address = `0x${randomBytes(20).toString("hex")}`;
    const sealed = app.vault.encrypt(secret, walletAad({ id, chain: "mock", address }));
    app.store.insertWallet({ id, chain: "mock", address, label: `Vault ${++seq}`, role: "deposit", secret: sealed, keySource: "contract" });
    setVaultMeta(app.store, id, { owner: "0x3333333333333333333333333333333333333333", operator, salt: "0x01", deployed: true });
    const vault = (await call<Wallet[]>("GET", "/api/wallets")).body.find((x) => x.id === id)!;
    await strategy(vault);
    // The vault holds no coin, far below the reserve: a refill would be planned, and then refused by the executor.
    const all = await deposit(vault, mUSD, usd(10));
    expect(all.length).toBeGreaterThan(0);
    expect(all.every((e) => e.kind === "auto_buy")).toBe(true);
    // $0.024 × 2.1 = $0.0504 a buy: at 2% the smallest is $2.52, so $10 makes at most three legs.
    expect(all.length).toBeLessThanOrEqual(3);
    for (const e of all) expect(amountUsd(e)).toBeGreaterThanOrEqual(2.52);
  });
});

describe("catch-up off remembers the tokens a batch left out", () => {
  it("the next deposit buys the tokens the last one left out, and within a few deposits every token is bought", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w);
    const bought: string[][] = [];
    for (let n = 0; n < 6; n++) {
      const legs = await deposit(w, mUSD, usd(4.4));
      for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
      bought.push(legs.map((e) => e.assetOut!));
      for (const e of legs) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    }
    expect(bought[0]).toEqual([AAVE, UNI]);
    expect(new Set(bought[1])).toEqual(new Set([LINK, ENA, ONDO]));
    expect(new Set(bought.flat())).toEqual(new Set(BASKET.map((b) => b.token)));
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("a buy sent back to the pot goes first in the next batch", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxFeePct: 1 }); // $2.40 a buy: one leg per $4.40 deposit
    const [first] = await deposit(w, mUSD, usd(4.4));
    expect(first!.assetOut).toBe(AAVE);
    expect((await app.executor.drive(first!.id)).status).toBe("confirmed");
    const [second] = await deposit(w, mUSD, usd(4.4));
    expect(second!.assetOut).toBe(UNI); // owed since the first deposit
    // A fee spike while UNI's buy waited: it goes back to the pot unbought.
    issueFees(0.2, 0.04);
    const deferred = await app.executor.drive(second!.id);
    expect(deferred.status).toBe("skipped");
    expect(app.store.hasReturnedCredit(second!.id)).toBe(true);
    issueFees();
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "over" });

    // $8.80 now: by weight AAVE would lead, but UNI is owed the $4.40 it didn't get.
    const legs = await deposit(w, mUSD, usd(4.4));
    expect(legs[0]!.assetOut).toBe(UNI);
    expect(legs.map((e) => e.assetOut)).toContain(AAVE);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(2.4);
  });

  it("simulated deposits neither use nor change what is owed", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w);
    await deposit(w, mUSD, usd(4.4));
    const owed = app.store.getKv(`owed:${s.id}`);
    expect(owed).not.toEqual({});
    // A test deposit (the API's simulated deposit on a real chain): paper money, planned without fees, all seven tokens.
    app.monitor.simulate(app.store.getWallet(w.id)!, mUSD, usd(4.4));
    await app.scheduler.tick();
    const paper = app.store.listExecutions({ limit: 1000, offset: 0 }).items.filter((e) => e.strategyId === s.id && e.status === "pending");
    expect(paper.length).toBeGreaterThanOrEqual(7);
    expect(app.store.getKv(`owed:${s.id}`)).toEqual(owed);
  });
});

describe("a pot too small for one buy within the fee limit", () => {
  it("waits, says how much one buy needs, and buys once the pot reaches it", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w);
    expect(await deposit(w, mUSD, usd(1))).toEqual([]);
    expect(await waiting(s)).toBe("Accumulating: $1.00 in the pot, the smallest buy within the 2% fee limit is $1.20 (network fee ~$0.024 a buy)");
    expect(app.store.openCredits(s.id)).toHaveLength(1);

    const legs = await deposit(w, mUSD, usd(0.5));
    expect(legs.map((e) => [e.assetOut, e.amountIn])).toEqual([[AAVE, usd(1.5).toString()]]);
    expect(await waiting(s)).toBeNull();
  });

  it("holds a forced run to the fee limit too, with the same reason", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 } });
    expect(await deposit(w, mUSD, usd(1))).toEqual([]);
    const res = await call<{ message: string }>("POST", `/api/strategies/${s.id}/run-now`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/smallest buy within the 2% fee limit is \$1\.20/);
  });

  it("leaves a coin too small for a buy of its own in the pot, and spends the rest", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { triggerAssets: [mUSD, mBTC] });
    // $0.97 of mBTC can't pay for a buy of its own ($1.20); it waits while the $4.40 of mUSD is spent.
    expect(await deposit(w, mBTC, 1_000n)).toEqual([]);
    const legs = await deposit(w, mUSD, usd(4.4));
    expect(legs.map((e) => e.assetIn)).toEqual([mUSD, mUSD]);
    expect(app.store.openCredits(s.id).map((c) => c.asset)).toEqual([mBTC]);
    await app.scheduler.tick();
    expect(await waiting(s)).toMatch(/^Accumulating: \$0\.97 in the pot, the smallest buy within the 2% fee limit is \$1\.20/);
  });

  it("waits while the network fee can't be estimated, instead of buying without the limit", async () => {
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockRejectedValue(new Error("rpc: fee history unavailable"));
    const w = await wallet();
    const s = await strategy(w);
    expect(await deposit(w, mUSD, usd(4.4))).toEqual([]);
    expect(await waiting(s)).toMatch(/^Waiting for a network fee estimate to check the fee limit: rpc: fee history unavailable/);
  });
});

/** The pot's books for the dollar: every unit of what was deposited is in exactly one place. */
function books(strategyId: string) {
  const r = reconcileStrategy(app.store, strategyId)!;
  const a = r.assets.find((x) => x.asset === mUSD)!;
  const n = (k: keyof typeof a) => BigInt(a[k] as string);
  return {
    report: r,
    deposited: n("deposited"),
    available: n("available"),
    spent: n("spent"),
    inFlight: n("inFlight"),
    unexplained: n("unexplained"),
    orphaned: n("orphaned"),
  };
}
const keptFor = (strategyId: string, token: string) =>
  app.store
    .openCredits(strategyId)
    .filter((c) => c.reservedFor === token)
    .reduce((sum, c) => sum + BigInt(c.amount), 0n);

async function driveAll(rows: ExecutionRow[]): Promise<void> {
  for (const e of rows) expect((await app.executor.drive(e.id)).status).toBe("confirmed");
}

// The app is shared by every test of this file: the strategies the earlier ones left (some with a pot) must not plan into these.
const switchOffEarlier = () => {
  for (const other of app.store.listStrategies()) app.store.setStrategyEnabled(other.id, false);
};

describe('maxAssetsPerBuy "all" and the adaptive mode: every token keeps its share', () => {
  beforeEach(switchOffEarlier);

  it("buys the legs worth their fee and keeps the others for their token, until what is kept is worth a buy", async () => {
    issueFees(); // $0.024 a buy: at 2% the smallest buy is $1.20
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "all", executionMode: "adaptive" });
    expect(s).toMatchObject({ maxAssetsPerBuy: "all", executionMode: "adaptive" });

    // $4.40: every share is below $1.20. Nothing is planned and the pot stays whole, free for the next deposit.
    expect(await deposit(w, mUSD, usd(4.4))).toEqual([]);
    expect(await waiting(s)).toMatch(/^Accumulating: \$4\.40 in the pot, the share of each token is below the smallest buy \(\$1\.20/);
    expect(app.store.openCredits(s.id).map((c) => c.reservedFor)).toEqual([null]);

    // +$10 = $14.40: five shares reach $1.20 and are bought (by their weights); LIT ($1.11) and FT ($0.98) are kept for their tokens.
    const first = await deposit(w, mUSD, usd(10));
    expect(first.map((e) => e.assetOut).sort()).toEqual([AAVE, UNI, LINK, ENA, ONDO].sort());
    expect(first.find((e) => e.assetOut === AAVE)!.amountIn).toBe(usd(3.24).toString());
    expect(keptFor(s.id, LIT!)).toBe(usd(1.1088));
    expect(keptFor(s.id, FT!)).toBe(usd(0.9792));
    expect(app.store.getBatch(first[0]!.batchId!)!.plan.legs).toHaveLength(7); // every token of the basket is in the plan
    await driveAll(first);
    let b = books(s.id);
    expect(b.deposited).toBe(usd(14.4));
    expect(b.spent + b.available + b.inFlight).toBe(usd(14.4));
    expect(b.unexplained).toBe(0n);
    expect(b.report.balanced).toBe(true);

    // +$10: the same five are bought again and LIT and FT are kept again, so what is kept for them grows to $1.88 and $1.66.
    // The next tick finds each reserve worth a buy ($1.20) and buys it, as its own batch.
    const second = await deposit(w, mUSD, usd(10));
    expect(second.map((e) => e.assetOut).sort()).toEqual([AAVE, UNI, LINK, ENA, ONDO].sort());
    expect(keptFor(s.id, LIT!)).toBe(usd(1.1088) + usd(0.77));
    expect(keptFor(s.id, FT!)).toBe(usd(0.9792) + usd(0.68));
    await driveAll(second);
    await app.scheduler.tick();
    const accumulated = app.store
      .listExecutions({ kind: "auto_buy", status: "pending", limit: 50, offset: 0 })
      .items.filter((e) => e.strategyId === s.id)
      .map((e) => app.store.getExecution(e.id)!);
    expect(accumulated.map((e) => [e.assetOut, e.amountIn]).sort()).toEqual(
      [
        [LIT, (usd(1.1088) + usd(0.77)).toString()],
        [FT, (usd(0.9792) + usd(0.68)).toString()],
      ].sort(),
    );
    await driveAll(accumulated);
    expect(keptFor(s.id, LIT!)).toBe(0n);
    expect(keptFor(s.id, FT!)).toBe(0n);
    b = books(s.id);
    expect(b.deposited).toBe(usd(24.4));
    expect(b.spent + b.available).toBe(usd(24.4));
    expect(b.unexplained).toBe(0n);
    expect(b.orphaned).toBe(0n);
    expect(b.report.balanced).toBe(true);
  });

  it("a token whose last buy was too small for the price check waits out its hold, and is asked again when the hold is over", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "all", executionMode: "adaptive" });
    // AAVE's last buy came back: the price check read the shortfall as the route's fixed cost; about $5 would pass.
    const failure = { code: "independent_price", class: "market" as const, reason: "Quote pays $0.39 for $0.44", detail: { minUsd: 5 } };
    app.executor.health.recordFailure("mock", AAVE!, failure);
    // $14.40 while the hold is on: AAVE's $3.24 share is kept for it, not tried.
    const first = await deposit(w, mUSD, usd(14.4));
    expect(first.map((e) => e.assetOut)).not.toContain(AAVE);
    expect(keptFor(s.id, AAVE!)).toBe(usd(3.24));
    await driveAll(first);
    await app.scheduler.tick();
    const aaveBuys = () =>
      app.store.listExecutions({ kind: "auto_buy", limit: 100, offset: 0 }).items.filter((e) => e.strategyId === s.id && e.assetOut === AAVE);
    expect(aaveBuys()).toEqual([]);
    // The hold is over: what is kept is asked again as it is, below the $5 the check named (a price off for a moment is not a size).
    app.executor.health.release("mock", [AAVE!], new Set(["independent_price"]));
    await app.scheduler.tick();
    const aave = aaveBuys();
    expect(aave).toHaveLength(1);
    expect(BigInt(aave[0]!.amountIn)).toBe(usd(3.24));
    expect(await app.executor.drive(aave[0]!.id)).toMatchObject({ status: "confirmed" });
    expect(app.store.getAssetStatus("mock", AAVE!)).toMatchObject({ state: "available", detail: null });
    expect(books(s.id).unexplained).toBe(0n);
  });

  it("a token the batch buys anyway takes the money kept for it along, and no extra swap is made", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "all", executionMode: "adaptive" });
    await deposit(w, mUSD, usd(4.4));
    await deposit(w, mUSD, usd(10)); // LIT $1.1088 and FT $0.9792 kept
    // A pot of $20: LIT's share ($1.54) is worth a buy by itself; what is kept for it joins that buy.
    const legs = await deposit(w, mUSD, usd(20));
    const lit = legs.filter((e) => e.assetOut === LIT);
    expect(lit).toHaveLength(1);
    expect(lit[0]!.amountIn).toBe((usd(1.54) + usd(1.1088)).toString());
    expect(keptFor(s.id, LIT!)).toBe(0n);
    expect(books(s.id).unexplained).toBe(0n);
  });

  it("economy waits for a stricter fee share: where adaptive buys five legs at $14.40, economy ($2.40 at 1%) buys two", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "all", executionMode: "economy" });
    expect(await deposit(w, mUSD, usd(4.4))).toEqual([]);
    expect(await waiting(s)).toMatch(/the smallest buy is \$2\.40|below the smallest buy \(\$2\.40/);
    const legs = await deposit(w, mUSD, usd(10));
    expect(legs.map((e) => e.assetOut).sort()).toEqual([AAVE, UNI].sort());
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(2.4);
    for (const t of [LINK, ENA, ONDO, LIT, FT]) expect(keptFor(s.id, t!)).toBeGreaterThan(0n);
    await driveAll(legs);
    expect(books(s.id).report.balanced).toBe(true);
  });

  it("'all' holds small legs whichever mode asks for it; a number or 'auto' with the instant mode still drops them", async () => {
    issueFees();
    const w = await wallet();
    await strategy(w, { maxAssetsPerBuy: "all", executionMode: "instant" });
    await deposit(w, mUSD, usd(4.4));
    expect((await deposit(w, mUSD, usd(10))).map((e) => e.assetOut)).toHaveLength(5);

    const w2 = await wallet();
    await strategy(w2, { maxAssetsPerBuy: "auto", executionMode: "instant" });
    // $14.40 at $1.20: six legs (the smallest is dropped and its share goes to the others), none of them held.
    const legs = await deposit(w2, mUSD, usd(14.4));
    expect(legs.reduce((sum, e) => sum + BigInt(e.amountIn), 0n)).toBe(usd(14.4));
    expect(app.store.openCredits(app.store.listStrategies().at(-1)!.id)).toEqual([]);
  });

  it("the adaptive mode with a number of tokens holds the small legs among the tokens it picked", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: 3, executionMode: "adaptive", catchUpBps: 0 }, EVEN);
    // Seven even tokens, three a batch: each of the three has a third of $2.40, $0.80, below $1.20: nothing is bought.
    expect(await deposit(w, mUSD, usd(2.4))).toEqual([]);
    // $4.80 = $1.60 each: bought.
    const legs = await deposit(w, mUSD, usd(2.4));
    expect(legs).toHaveLength(3);
    expect(books(s.id).unexplained).toBe(0n);
  });
});

describe("execution mode on strategies: new ones adaptive, older ones as they were", () => {
  beforeEach(switchOffEarlier);

  it("a new strategy starts adaptive, an edit that names no mode keeps it, and the mode is part of the configuration", async () => {
    const w = await wallet();
    const created = await strategy(w, { executionMode: undefined });
    expect(created.executionMode).toBe("adaptive");
    const before = configFingerprint(app.store, app.store.getStrategy(created.id)!);

    const body = {
      ...created,
      state: undefined,
      id: undefined,
      lifecycle: undefined,
      closedAt: undefined,
      chain: undefined,
      createdAt: undefined,
      updatedAt: undefined,
    };
    const same = await server.inject({ method: "PUT", url: `/api/strategies/${created.id}`, payload: { ...body, executionMode: undefined } });
    expect(same.statusCode, same.body).toBe(200);
    expect((same.json() as Strategy).executionMode).toBe("adaptive");
    expect(configFingerprint(app.store, app.store.getStrategy(created.id)!)).toBe(before);

    const economy = await server.inject({ method: "PUT", url: `/api/strategies/${created.id}`, payload: { ...body, executionMode: "economy" } });
    expect((economy.json() as Strategy).executionMode).toBe("economy");
    expect(configFingerprint(app.store, app.store.getStrategy(created.id)!)).not.toBe(before);
  });

  it("a strategy saved before the setting reads back as instant, with the fingerprint it always had", async () => {
    const w = await wallet();
    const s = await strategy(w, { executionMode: "instant", maxAssetsPerBuy: "auto" });
    // Strip the field from the stored config, as a row written by an older version has it.
    const row = app.store.db.prepare("SELECT config FROM strategies WHERE id = ?").get(s.id) as { config: string };
    const config = JSON.parse(row.config) as Record<string, unknown>;
    const withMode = configFingerprint(app.store, app.store.getStrategy(s.id)!);
    delete config.executionMode;
    app.store.db.prepare("UPDATE strategies SET config = ? WHERE id = ?").run(JSON.stringify(config), s.id);
    const legacy = app.store.getStrategy(s.id)!;
    expect(legacy.executionMode).toBe("instant");
    expect(legacy.maxAssetsPerBuy).toBe("auto");
    expect(configFingerprint(app.store, legacy)).toBe(withMode);
  });

  it("the fingerprint of a strategy that uses neither new setting is the one the previous version computed", async () => {
    const { createHash } = await import("node:crypto");
    const w = await wallet();
    // The older stock rules named outright: a strategy that names no policy now starts on ANY_TIME_DEX, a new setting.
    const s = await strategy(w, {
      executionMode: "instant",
      maxAssetsPerBuy: 5,
      stockRules: { tradingHours: "market_hours", maxPremiumPct: 2, closedMarket: "wait" },
    });
    const row = app.store.getStrategy(s.id)!;
    // The previous version's recipe, written out: keys sorted, token and weight alone per basket item, no execution mode.
    const canonical = (v: unknown): string => {
      if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
      if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        return `{${Object.keys(o)
          .sort()
          .filter((k) => o[k] !== undefined)
          .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
          .join(",")}}`;
      }
      return JSON.stringify(v ?? null);
    };
    const basketId = row.allocation.mode === "basket" ? row.allocation.basketId : "";
    const relevant = {
      allocation: row.allocation,
      baskets: [{ id: basketId, items: app.store.getBasket(basketId)!.items.map((i) => [i.token, i.weightBps]) }],
      maxAssetsPerBuy: row.maxAssetsPerBuy,
      catchUpBps: row.catchUpBps,
      unavailableFunds: row.unavailableFunds,
      stockRules: row.stockRules,
      maxPriceImpactBps: row.maxPriceImpactBps,
      minLiquidityUsd: row.minLiquidityUsd,
      maxFeePct: row.maxFeePct,
      feeLevel: row.feeLevel,
      dex: row.dex,
      slippageBps: row.slippageBps,
      minTradeUsd: row.minTradeUsd,
      maxTradeUsd: row.maxTradeUsd,
      walletId: row.walletId,
      destination: row.destination,
    };
    expect(configFingerprint(app.store, row)).toBe(createHash("sha256").update(canonical(relevant)).digest("hex").slice(0, 16));
  });

  it("the readiness view says per token what a buy needs now, what is kept and what is missing", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "all", executionMode: "adaptive" });
    await deposit(w, mUSD, usd(4.4));
    await deposit(w, mUSD, usd(10)); // LIT $1.1088 and FT $0.9792 kept; the others bought
    const res = await call<import("@diversify/shared").StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`);
    expect(res.status).toBe(200);
    const lit = res.body.assets.find((a) => a.token === LIT)!;
    expect(lit.minimum).toMatchObject({ technicalUsd: expect.closeTo(1.2, 6), economicUsd: expect.closeTo(1.2, 6), reservedUsd: expect.closeTo(1.1088, 6) });
    expect(lit.minimum!.missingUsd).toBeCloseTo(1.2 - 1.1088, 6);
    expect(lit.minimum!.reason).toMatch(/\$1\.11 is kept for it; a buy needs \$1\.20, \$0\.091 more/);
    expect(lit.kept).toEqual([{ asset: mUSD, amount: usd(1.1088).toString() }]);
    const ft = res.body.assets.find((a) => a.token === FT)!;
    expect(ft.minimum!.reservedUsd).toBeCloseTo(0.9792, 6);
  });
});

describe("one approval for the buys of a batch through one router", () => {
  /** The driver leaves the approval out while the allowance covers a buy, as on EVM chains. */
  const share = (on = true) => {
    app.chains.mock.sharesApprovals = on;
  };
  beforeEach(() => {
    // Nothing of an earlier test runs beside these: no open buy, no token set aside.
    switchOffEarlier();
    app.store.db.exec("UPDATE executions SET status = 'cancelled' WHERE status IN ('pending', 'quoted', 'simulated', 'signed', 'submitted')");
    app.store.db.exec("DELETE FROM asset_status");
  });
  afterEach(() => {
    share(false);
    app.chains.mock.allowances.clear();
  });
  /** A swap at $0.0216 and an approval at $0.0072: 150k and 50k gas at 0.1 gwei with ETH at $1,440. */
  const mainnetFees = () => issueFees(0.0216, 0.0072);
  const drive = async (legs: ExecutionRow[]) => {
    const done: ExecutionRow[] = [];
    for (const e of legs) done.push(await app.executor.drive(e.id));
    return done;
  };
  const labels = (e: ExecutionRow) => e.txs.map((t) => t.label);
  const planOf = (e: ExecutionRow) => app.store.getBatch(e.batchId!)!.plan;

  /** A strategy whose tokens were all bought once, so the routes of their quotes are known. */
  async function known(patch: Record<string, unknown> = {}, items?: { token: string; weightBps: number }[]) {
    share();
    mainnetFees();
    const w = await wallet(1000n * E18);
    // A number of tokens: as many legs as the fee limit allows, which is where an approval decides. "auto" counts fewer (ADR 0024).
    const s = await strategy(w, patch, items);
    const first = await deposit(w, mUSD, usd(100));
    expect(first).toHaveLength((items ?? BASKET).length);
    const done = await drive(first);
    expect(done.map((e) => e.status)).toEqual(first.map(() => "confirmed"));
    // The largest leg approved what the whole batch needed, no more, and the others only swapped.
    expect(done.map(labels)).toEqual(first.map((_, i) => (i === 0 ? ["approve", "swap"] : ["swap"])));
    expect([...app.chains.mock.allowances.values()]).toEqual([0n]);
    return { w, s };
  }

  it("plans the first batch as before, and later ones with the approval on the largest leg", async () => {
    const { w } = await known({}, EVEN);
    // $9.80 over seven even tokens: $1.40 each is under a swap with its own approval ($1.44) and over a swap with room ($1.35), but the
    // largest leg can't pay the approval: six legs, as before.
    expect(await deposit(w, mUSD, usd(9.8))).toHaveLength(6);
    const legs = await deposit(w, mUSD, usd(13));
    expect(legs).toHaveLength(7);
    // Seven swaps and one approval, not seven.
    expect(planOf(legs[0]!).feeEstimateUsd).toBeCloseTo(7 * 0.0216 + 0.0072, 10);
  });

  it("a leg that only fits without an approval is planned after one that pays it, and all are bought", async () => {
    const items = [
      { token: AAVE!, weightBps: 7_000 },
      { token: UNI!, weightBps: 3_000 },
    ];
    const { w, s } = await known({}, items);
    // $4.70: $3.29 and $1.41. The second is under $1.44, and was dropped when each leg counted an approval.
    const legs = await deposit(w, mUSD, usd(4.7));
    expect(legs.map(amountUsd)).toEqual([expect.closeTo(3.29, 2), expect.closeTo(1.41, 2)]);
    // Run by the engine itself: in the order the batch planned them, so the leg that pays the approval goes first.
    const now = () => legs.map((e) => app.store.getExecution(e.id)!);
    await vi.waitFor(async () => {
      await app.executor.tick();
      expect(now().map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
    }, 10_000);
    const done = now();
    expect(done.map(labels)).toEqual([["approve", "swap"], ["swap"]]);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it('"auto" counts a buy worth making by the same approval: $18.50 buys both tokens, $4.70 one', async () => {
    const items = [
      { token: AAVE!, weightBps: 7_000 },
      { token: UNI!, weightBps: 3_000 },
    ];
    const { w } = await known({ maxAssetsPerBuy: "auto" }, items);
    // A quarter of the 2% limit: $5.76 for a swap with its own approval, $5.40 for one that uses another's. $12.95 and $5.55.
    const legs = await deposit(w, mUSD, usd(18.5));
    expect(legs.map(amountUsd)).toEqual([expect.closeTo(12.95, 2), expect.closeTo(5.55, 2)]);
    expect(planOf(legs[0]!).feeEstimateUsd).toBeCloseTo(2 * 0.0216 + 0.0072, 10);
    expect((await drive(legs)).map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
    // $4.70 paid for two legs within the limit; neither part is worth making, so one token gets all of it, the one behind.
    const one = await deposit(w, mUSD, usd(4.7));
    expect(one.map(amountUsd)).toEqual([expect.closeTo(4.7, 2)]);
  });

  it("a fee that rose by a fifth since the plan still lets every leg through, by a half it is small change over the limit; doubled, it returns the money", async () => {
    const items = [
      { token: AAVE!, weightBps: 7_000 },
      { token: UNI!, weightBps: 3_000 },
    ];
    const { w } = await known({}, items);
    const legs = await deposit(w, mUSD, usd(4.7));
    issueFees(0.0216 * 1.2, 0.0072 * 1.2);
    expect((await drive(legs)).map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
    mainnetFees();
    // $0.0324 on a $1.41 buy: 2.3% against 2%, $0.004 over (ADR 0034).
    const half = await deposit(w, mUSD, usd(4.7));
    issueFees(0.0216 * 1.5, 0.0072 * 1.5);
    expect((await drive(half)).map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
    mainnetFees();
    const again = await deposit(w, mUSD, usd(4.7));
    expect(again).toHaveLength(2);
    issueFees(0.0216 * 2, 0.0072 * 2);
    const [large, small] = await drive(again);
    expect(large!.status).toBe("confirmed");
    expect(small!).toMatchObject({ status: "skipped", txs: [] });
    expect(small!.error).toMatch(/over the 2% limit/);
  });

  it("a leg whose route turns out to need an approval of its own is held to the limit with it, and signs nothing", async () => {
    const items = [
      { token: AAVE!, weightBps: 7_000 },
      { token: UNI!, weightBps: 3_000 },
    ];
    const { w } = await known({}, items);
    const legs = await deposit(w, mUSD, usd(4.7));
    await app.executor.drive(legs[0]!.id);
    app.chains.mock.allowances.clear();
    const small = await app.executor.drive(legs[1]!.id);
    expect(small).toMatchObject({ status: "skipped", txs: [] });
    expect(small.error).toMatch(/over the 2% limit/);
  });

  it("two routers are two approvals: each router's largest leg has to pay for its own", async () => {
    const items = [
      { token: AAVE!, weightBps: 7_000 },
      { token: UNI!, weightBps: 3_000 },
    ];
    const { w, s } = await known({}, items);
    const last = [...app.store.lastSwapRoutes(s.id, w.id)];
    expect(last).toEqual(expect.arrayContaining([[UNI, { router: "mock" }]]));
    vi.spyOn(app.store, "lastSwapRoutes").mockReturnValue(new Map([...last, [UNI!, { router: "other" }]]));
    expect(await deposit(w, mUSD, usd(4.7))).toHaveLength(1);
  });

  it("a swap seen to use more gas is checked with it and planned with it from then on; less gas lowers nothing", async () => {
    share();
    mainnetFees();
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    let gas = 100_000n;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (r) => ({ ...(await quote(r)), swapGas: gas }));
    const w = await wallet();
    const s = await strategy(w, {}, [{ token: AAVE!, weightBps: 10_000 }]);
    const [cheap] = await deposit(w, mUSD, usd(1.5));
    expect((await app.executor.drive(cheap!.id)).status).toBe("confirmed");

    gas = 300_000n;
    const [dear] = await deposit(w, mUSD, usd(1.5));
    const refused = await app.executor.drive(dear!.id);
    expect(refused).toMatchObject({ status: "skipped", txs: [] });
    expect(refused.error).toMatch(/fee ~\$0\.04/);
    // Planned at 300k gas now: $1.50 waits until it is worth such a swap, instead of being tried every five minutes.
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    expect(await deposit(w, mUSD, usd(2))).toEqual([]);
    expect(await waiting(s)).toMatch(/\$2\.00 in the pot, the smallest buy within the 2% fee limit is \$2\.52 \(the route costs more gas/);
    // The money of the refused buy goes along with the next one: no swap of its own.
    const [enough] = await deposit(w, mUSD, usd(0.6));
    expect(amountUsd(enough!)).toBeCloseTo(1.5 + 2.6, 6);
    expect((await app.executor.drive(enough!.id)).status).toBe("confirmed");
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  it("the built swap's own gas, when it is more than its quote told, stops the buy before the signature", async () => {
    share();
    issueFees(0.0216, 0);
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    let gas = 100_000n;
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, from) => ({ ...(await simulate(tx, from)), gas }));
    const w = await wallet();
    await strategy(w, {}, [{ token: AAVE!, weightBps: 10_000 }]);
    app.chains.mock.allowances.set(`${w.address.toLowerCase()}:${mUSD.toLowerCase()}`, usd(100));
    const [cheap] = await deposit(w, mUSD, usd(1.5));
    expect((await app.executor.drive(cheap!.id)).status).toBe("confirmed");
    gas = 300_000n;
    const [dear] = await deposit(w, mUSD, usd(1.5));
    const refused = await app.executor.drive(dear!.id);
    expect(refused).toMatchObject({ status: "skipped", txs: [] });
    expect(refused.error).toMatch(/over the 2% limit/);
    expect(refused.params.swapRoute).toEqual({ router: "mock", gas: 300_000 });
  });

  /** The simulator's own fees, which it also charges: $0.0378 a swap and $0.0378 an approval, so $3.78 is the smallest buy at 2%. */
  const approvedThen = async (before: (legs: ExecutionRow[]) => void = () => {}) => {
    share();
    const w = await wallet(1000n * E18);
    await strategy(w, {}, [{ token: AAVE!, weightBps: 10_000 }]);
    const legs = await deposit(w, mUSD, usd(3.8));
    before(legs);
    return legs[0]!;
  };
  /** What the swap (not its approval) uses when it is simulated; `at` runs at that moment. */
  const swapUses = (gas: bigint, at: () => void = () => {}) => {
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, from) => {
      if (tx.label === "swap") at();
      return { ...(await simulate(tx, from)), gas };
    });
  };

  describe("a buy whose approval is paid", () => {
    it("goes on whatever gas its swap turns out to use, and the next plan knows it", async () => {
      swapUses(180_000n);
      const done = await app.executor.drive((await approvedThen()).id);
      expect(labels(done)).toEqual(["approve", "swap"]);
      expect(done).toMatchObject({ status: "confirmed", params: { swapRoute: { gas: 180_000 } } });
    });

    it("goes on when the fee rose, or can't be read, between the approval and the swap", async () => {
      for (const change of [
        () => vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.0378 * 1.12)),
        () => vi.spyOn(app.chains.mock, "estimateSwapFee").mockRejectedValue(new Error("fee history unavailable")),
      ]) {
        vi.restoreAllMocks();
        swapUses(130_000n, change);
        const done = await app.executor.drive((await approvedThen()).id);
        expect(done.status, done.error ?? "").toBe("confirmed");
      }
    });

    it("gets the same answer after a restart in between", async () => {
      const quote = app.chains.mock.quote.bind(app.chains.mock);
      vi.spyOn(app.chains.mock, "quote").mockImplementation(async (r) => ({ ...(await quote(r)), swapGas: 140_000n }));
      let stopped = false;
      swapUses(180_000n, () => {
        if (!stopped) app.store.updateSettings({ killSwitch: true });
        stopped = true;
      });
      const e = await approvedThen();
      const held = await vi.waitFor(async () => {
        await app.executor.tick();
        const row = app.store.getExecution(e.id)!;
        expect(row).toMatchObject({ status: "pending", error: expect.stringMatching(/Not signed/) });
        return row;
      }, 10_000);
      expect(labels(held)).toEqual(["approve"]);
      app.store.updateSettings({ killSwitch: false });
      app.executor.recover();
      // The route quoted now is a dear one too.
      vi.spyOn(app.chains.mock, "quote").mockImplementation(async (r) => ({ ...(await quote(r)), swapGas: 180_000n }));
      const done = await app.executor.drive(e.id);
      expect(done.status, done.error ?? "").toBe("confirmed");
      expect(labels(done)).toEqual(["approve", "swap"]);
    });
  });

  const PAIR = [
    { token: AAVE!, weightBps: 7_000 },
    { token: UNI!, weightBps: 3_000 },
  ];
  const cooldownOf = (s: Strategy) => app.store.getKv<{ until: number }>(`cooldown:${s.id}`);
  const row = (e: ExecutionRow) => app.store.getExecution(e.id)!;
  const setParams = (e: ExecutionRow, values: Record<string, unknown>) =>
    app.store.db.prepare("UPDATE executions SET params = ? WHERE id = ?").run(JSON.stringify({ ...row(e).params, ...values }), e.id);
  const setDue = (...rows: ExecutionRow[]) => {
    for (const e of rows) app.store.updateExecution(e.id, { nextAttemptAt: 0 });
  };

  it("money kept for a token below a buy of its own goes along with its next buy", async () => {
    const { w, s } = await known({ unavailableFunds: "keep" }, PAIR);
    const [large, small] = await deposit(w, mUSD, usd(4.7));
    await app.executor.drive(large!.id);
    app.chains.mock.allowances.clear();
    expect((await app.executor.drive(small!.id)).status).toBe("skipped");
    expect(app.store.openCredits(s.id).map((c) => [c.reservedFor, Number(c.amount) / 1e6])).toEqual([[UNI, expect.closeTo(1.41, 2)]]);
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    const next = await deposit(w, mUSD, usd(100));
    expect(next.map((e) => [e.assetOut, amountUsd(e)])).toEqual([
      [AAVE, expect.closeTo(70, 2)],
      [UNI, expect.closeTo(31.41, 2)],
    ]);
    expect(app.store.openCredits(s.id)).toEqual([]);
  });

  describe("a buy counted on another one's approval", () => {
    /** $3.29 and $1.41, and one failed quote of the first, which pays the approval: it is tried again in some seconds. */
    async function payerPostponed() {
      const { w, s } = await known({}, PAIR);
      const [payer, follower] = (await deposit(w, mUSD, usd(4.7))) as [ExecutionRow, ExecutionRow];
      const quote = app.chains.mock.quote.bind(app.chains.mock);
      const spy = vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new Error("socket hang up"));
      spy.mockImplementation((r) => quote(r));
      await app.executor.tick();
      expect(row(payer)).toMatchObject({ status: "pending", txs: [] });
      expect(row(payer).nextAttemptAt).toBeGreaterThan(Date.now());
      await app.executor.tick();
      return { w, s, payer, follower, spy };
    }

    it("waits behind it while it is tried again, then both are bought with one approval", async () => {
      const { s, payer, follower, spy } = await payerPostponed();
      expect(row(follower)).toMatchObject({ status: "pending", attempts: 0, txs: [], error: expect.stringMatching(/approval/) });
      expect(row(follower).nextAttemptAt).toBeGreaterThanOrEqual(row(payer).nextAttemptAt);
      expect(cooldownOf(s)?.until ?? 0).toBeLessThanOrEqual(Date.now());
      // Not due: nothing is asked meanwhile.
      const asked = spy.mock.calls.length;
      for (let i = 0; i < 5; i++) await app.executor.tick();
      expect(spy.mock.calls.length).toBe(asked);
      setDue(payer, follower);
      await vi.waitFor(async () => {
        await app.executor.tick();
        expect([row(payer).status, row(follower).status]).toEqual(["confirmed", "confirmed"]);
      }, 10_000);
      expect([labels(row(payer)), labels(row(follower))]).toEqual([["approve", "swap"], ["swap"]]);
      expect(app.store.openCredits(s.id)).toEqual([]);
    });

    it("gives its money back once when that buy is cancelled", async () => {
      const { s, payer, follower } = await payerPostponed();
      app.store.transaction(() => {
        const gone = app.store.transitionExecution(payer.id, ["pending"], { status: "cancelled" })!;
        settleUnspent(app.store, gone, "cancelled");
      });
      const done = await app.executor.drive(follower.id, 1);
      expect(done).toMatchObject({ status: "skipped", txs: [], error: expect.stringMatching(/over the 2% limit.*returned to the pot/) });
      expect(app.store.openCredits(s.id).reduce((n, c) => n + BigInt(c.amount), 0n)).toBe(usd(4.7));
      expect(books(s.id).unexplained).toBe(0n);
    });

    it("waits for no longer than an hour in all", async () => {
      const { payer, follower } = await payerPostponed();
      const since = row(follower).params.approvalWaitSince as number;
      expect(since).toBeGreaterThan(Date.now() - 60_000);
      setParams(follower, { approvalWaitSince: since - 3_600_001 });
      expect(await app.executor.drive(follower.id, 1)).toMatchObject({ status: "skipped", txs: [] });
      expect(row(payer).status).toBe("pending");
    });

    it("doesn't wait for a buy through another router", async () => {
      const { payer, follower } = await payerPostponed();
      setParams(payer, { swapRoute: { router: "other" } });
      expect((await app.executor.drive(follower.id, 1)).status).toBe("skipped");
    });

    it("doesn't wait for a buy planned after it: no two wait for each other", async () => {
      const { payer, follower } = await payerPostponed();
      app.store.db.prepare("UPDATE executions SET created_at = ? WHERE id = ?").run(new Date(Date.now() + 1_000).toISOString(), payer.id);
      expect((await app.executor.drive(follower.id, 1)).status).toBe("skipped");
    });

    it("pays for the approval itself when it can, and the next one uses it", async () => {
      const items = [
        { token: AAVE!, weightBps: 6_000 },
        { token: UNI!, weightBps: 2_500 },
        { token: LINK!, weightBps: 1_500 },
      ];
      const { w, s } = await known({}, items);
      // $5.46, $2.28 and $1.37: the first is gone, the second is worth an approval, the third isn't.
      const [gone, second, third] = (await deposit(w, mUSD, usd(9.1))) as [ExecutionRow, ExecutionRow, ExecutionRow];
      app.store.transaction(() => settleUnspent(app.store, app.store.transitionExecution(gone.id, ["pending"], { status: "cancelled" })!, "cancelled"));
      await vi.waitFor(async () => {
        await app.executor.tick();
        expect([row(second).status, row(third).status]).toEqual(["confirmed", "confirmed"]);
      }, 10_000);
      expect([labels(row(second)), labels(row(third))]).toEqual([["approve", "swap"], ["swap"]]);
      expect(books(s.id).unexplained).toBe(0n);
    });
  });

  it("a slice of a thin token is cut to a size its route's gas allows", async () => {
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (r) => ({ ...(await quote(r)), swapGas: 300_000n }));
    share();
    mainnetFees();
    const size = (at: number, cost: number) => ({
      usd: at,
      amountIn: String(at),
      status: "TRADABLE",
      reason: null,
      buy: null,
      sell: null,
      alternatives: [],
      roundTripCostPct: cost,
      referenceDeviationPct: null,
    });
    const sizes = [size(1, 0.2), size(10, 30), size(100, 60)];
    const w = await wallet();
    const s = await strategy(w, {}, [{ token: ENA!, weightBps: 10_000 }]);
    app.store.setKv(`tradability:mock:${ENA!.toLowerCase()}`, {
      chain: "mock",
      token: ENA,
      symbol: "mENA",
      quoteAsset: "musd",
      checkedAt: new Date().toISOString(),
      sizes,
      maxTradableUsd: 1,
      status: "TRADABLE",
    });
    const [first] = await deposit(w, mUSD, usd(50));
    // The route's gas isn't known yet: a cut to $1.44 is over the limit with it.
    await app.executor.drive(first!.id);
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    const [again] = row(first!).status === "skipped" ? await deposit(w, mUSD, usd(1)) : [first];
    const done = await app.executor.drive(again!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    // Two swaps' worth of gas and an approval: $0.0504 at 2%.
    expect(done.usdValue).toBeCloseTo(2.52, 2);
  });

  it("a figure of gas nobody believes holds a pot back for four swaps' worth at most, and an old one not at all", async () => {
    share();
    mainnetFees();
    const quote = app.chains.mock.quote.bind(app.chains.mock);
    let gas = 5_000_000_000n;
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (r) => ({ ...(await quote(r)), swapGas: gas }));
    const w = await wallet();
    const s = await strategy(w, {}, [{ token: AAVE!, weightBps: 10_000 }]);
    const [odd] = await deposit(w, mUSD, usd(1.5));
    expect(await app.executor.drive(odd!.id)).toMatchObject({ status: "skipped", txs: [] });
    app.store.setKv(`cooldown:${s.id}`, { until: 0, reason: "" });
    gas = 100_000n;
    expect(await deposit(w, mUSD, usd(2))).toEqual([]);
    expect(await waiting(s)).toMatch(/smallest buy within the 2% fee limit is \$4\.68/);
    const old = new Date(Date.now() - 6 * 3_600_000 - 1_000).toISOString();
    app.store.db.prepare("UPDATE executions SET updated_at = ? WHERE id = ?").run(old, odd!.id);
    const [buy] = await deposit(w, mUSD, usd(0.6));
    expect(amountUsd(buy!)).toBeGreaterThan(1.5);
    expect((await app.executor.drive(buy!.id)).status).toBe("confirmed");
  });

  it("a buy that stopped after its approval was paid says what that cost", async () => {
    const simulate = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementation(async (tx, from) =>
      tx.label === "swap" ? { ok: false, amountOut: null, fee: null, error: "execution reverted" } : simulate(tx, from),
    );
    const done = await app.executor.drive((await approvedThen()).id);
    expect(done.status).not.toBe("confirmed");
    expect(labels(done)).toEqual(["approve"]);
    expect(done.feeUsd).toBeCloseTo(0.0378, 6);
  });
});
