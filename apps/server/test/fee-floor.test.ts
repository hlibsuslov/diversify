import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NATIVE, type BuyFee, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { setVaultMeta, type ExecutionRow } from "../src/db/store.ts";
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
const [AAVE, UNI, LINK, ENA, ONDO] = BASKET.map((b) => b.token);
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

describe('maxAssetsPerBuy "auto"', () => {
  it("is saved and read back as auto, and makes as many legs as the fee limit allows", async () => {
    issueFees();
    const w = await wallet();
    const s = await strategy(w, { maxAssetsPerBuy: "auto" });
    expect(s.maxAssetsPerBuy).toBe("auto");
    expect(app.store.getStrategy(s.id)!.maxAssetsPerBuy).toBe("auto");
    // $4.40 at $1.20 a buy: two legs, as in the issue.
    expect((await deposit(w, mUSD, usd(4.4))).map((e) => e.assetOut)).toEqual([AAVE, UNI]);
    // $20 pays for all seven at their weights (the smallest, 6.8%, is $1.36).
    const legs = await deposit(w, mUSD, usd(20));
    expect(legs).toHaveLength(7);
    for (const e of legs) expect(amountUsd(e)).toBeGreaterThanOrEqual(1.2);
  });

  it("is refused in any other spelling, and numbers keep their range", async () => {
    const w = await wallet();
    for (const maxAssetsPerBuy of ["Auto", "max", 0, 21, 2.5]) {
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
