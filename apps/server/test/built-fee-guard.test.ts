import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { NATIVE, softAllowanceUsd, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import type { PreparedTx } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { FEE_REFUSED_FOR_MS } from "../src/engine/seen-fees.ts";

/**
 * The fee limit is held to the swap that is signed (docs/design/solana-cheaper-buys.md, P1), on the simulator made to behave like
 * Solana: no approvals, and a simulation that names the built transaction's whole fee (SimulationResult.exactFee). The estimate is what
 * a plan starts from; the built fee is what the wallet pays.
 */

const mUSD = MOCK_TOKENS[0]!.address;
const mBTC = MOCK_TOKENS[1]!.address;
const mETH = MOCK_TOKENS[2]!.address;
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const coin = (usdValue: number) => BigInt(Math.round((usdValue / MOCK_NATIVE_PRICE_USD) * 1e18));
const E18 = 10n ** 18n;

let app: App;
let server: FastifyInstance;
let dir = "";
let seq = 0;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-built-fee-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  // Like Solana: a wallet that holds the token and the coin swaps without an approval.
  app.chains.mock.sharesApprovals = true;
});
afterAll(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

/** The estimate a plan starts from (dollars a swap), and what the swap of each buy is then built to pay, try after try. */
function fees(estimateUsd: number, builtUsd: (assetOut: string, build: number) => number) {
  const mock = app.chains.mock;
  const builds: { assetOut: string; fee: bigint }[] = [];
  const signed: PreparedTx[] = [];
  vi.spyOn(mock, "estimateSwapFee").mockResolvedValue(coin(estimateUsd));
  vi.spyOn(mock, "estimateApprovalFee").mockResolvedValue(0n);
  const simulate = mock.simulate.bind(mock);
  vi.spyOn(mock, "simulate").mockImplementation(async (tx, wallet) => {
    const sim = await simulate(tx, wallet);
    const p = tx.payload as Record<string, string>;
    if (p.type !== "swap" || !sim.ok) return sim;
    const fee = coin(builtUsd(p.assetOut!, builds.filter((b) => b.assetOut === p.assetOut).length));
    builds.push({ assetOut: p.assetOut!, fee });
    return { ...sim, exactFee: fee };
  });
  const sign = mock.sign.bind(mock);
  vi.spyOn(mock, "sign").mockImplementation(async (tx, key, opts) => {
    signed.push(tx);
    return sign(tx, key, opts);
  });
  return { builds, signed };
}

async function wallet(): Promise<Wallet> {
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: `Wallet ${++seq}` });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, E18);
  // An allowance that never runs out: no buy of these tests sends an approval.
  app.chains.mock.allowances.set(`${res.body.address.toLowerCase()}:${mUSD.toLowerCase()}`, 10n ** 30n);
  await app.monitor.tick("mock");
  return res.body;
}

async function strategy(w: Wallet, items: { token: string; weightBps: number }[], patch: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `Basket ${++seq}`, chain: "mock", items });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: `S ${seq}`,
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: { mode: "per_deposit" },
    catchUpBps: 0,
    maxFeePct: 1,
    executionMode: "instant",
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function deposit(w: Wallet, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!);
}

const ONE = [{ token: mBTC, weightBps: 10_000 }];
const waiting = async (s: Strategy) => (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body.state.waitingReason;
const endCooldown = (s: Strategy) => app.store.setKv(`cooldown:${s.id}`, null);

describe("a swap built to pay more than the buy's fee limit allows", () => {
  it("is not signed: built once more, then the buy goes back to the pot whole", async () => {
    // Planned at $0.01 a swap: a $1.50 buy may pay $0.015. Its swap is built to pay $0.06, twice.
    const seen = fees(0.01, () => 0.06);
    const w = await wallet();
    const s = await strategy(w, ONE);
    const [buy] = await deposit(w, usd(1.5));
    expect(buy!.kind).toBe("auto_buy");

    await app.executor.drive(buy!.id, 1);
    const again = app.store.getExecution(buy!.id)!;
    expect(again.status).toBe("pending");
    expect(again.error).toMatch(/building it once more/);
    expect(again.attempts).toBe(0);

    const done = await app.executor.drive(buy!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/fee ~\$0\.060 is too high for a \$1\.50 buy \(over the 1% limit/);
    expect(seen.builds).toHaveLength(2);
    expect(seen.signed).toEqual([]);
    expect(done.feeNative ?? "0").toBe("0");
    // The whole $1.50 is in the pot again.
    expect(app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n)).toBe(usd(1.5));
  });

  it("is signed when the second build is within the limit", async () => {
    const seen = fees(0.01, (_token, build) => (build === 0 ? 0.06 : 0.012));
    const w = await wallet();
    await strategy(w, ONE);
    const [buy] = await deposit(w, usd(1.5));
    const done = await app.executor.drive(buy!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(seen.builds.map((b) => b.fee)).toEqual([coin(0.06), coin(0.012)]);
    expect(seen.signed).toHaveLength(1);
  });

  it("is what the next plan counts: the same buy is not planned again, a buy large enough for that fee is", async () => {
    const seen = fees(0.01, () => 0.06);
    const w = await wallet();
    const s = await strategy(w, ONE);
    const [buy] = await deposit(w, usd(1.5));
    expect((await app.executor.drive(buy!.id)).status).toBe("skipped");
    endCooldown(s);

    // $0.06 with a quarter of room is $0.075: at 1% the smallest buy is $7.50, whatever the estimate says.
    await app.scheduler.tick();
    expect(app.store.executionsByStatus(["pending"]).filter((e) => e.strategyId === s.id)).toEqual([]);
    expect(await waiting(s)).toMatch(/kept for mBTC until it can be bought/);
    expect(seen.builds).toHaveLength(2);
    expect(await deposit(w, usd(5.9))).toEqual([]);

    // New money that is enough on its own takes the kept $1.50 along.
    const [large] = await deposit(w, usd(1.7));
    expect(large!.amountIn).toBe(usd(9.1).toString());
    const done = await app.executor.drive(large!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
  });

  it("is forgotten after an hour: the estimate plans again, and one build tells whether the route is still that dear", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    fees(0.01, () => 0.06);
    const w = await wallet();
    const s = await strategy(w, ONE);
    const [buy] = await deposit(w, usd(1.5));
    expect((await app.executor.drive(buy!.id)).status).toBe("skipped");
    vi.setSystemTime(Date.now() + FEE_REFUSED_FOR_MS + 60_000);
    await app.scheduler.tick();
    expect(app.store.executionsByStatus(["pending"]).filter((e) => e.strategyId === s.id)).toHaveLength(1);
  });

  it("holds a buy of a shared fee budget to its share, by the built fee", async () => {
    const seen = fees(0.01, () => 0.06);
    const w = await wallet();
    await strategy(w, ONE, { feePolicy: "portfolio" });
    const [buy] = await deposit(w, usd(1.5));
    expect(buy!.params.feeAllowanceUsd).toBeCloseTo(0.015, 6);
    const done = await app.executor.drive(buy!.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/over this \$1\.50 buy's share of the batch's fee budget/);
    expect(seen.signed).toEqual([]);
  });
});

describe("a fill its market maker pays for (SwapQuote.networkFee 0)", () => {
  /** Every quote is such a fill, and its transaction costs the wallet nothing. */
  function makerPays() {
    const mock = app.chains.mock;
    const quote = mock.quote.bind(mock);
    vi.spyOn(mock, "quote").mockImplementation(async (req) => ({ ...(await quote(req)), networkFee: 0n }));
  }

  it("is checked at no swap fee: a fee that rose since the plan refuses a swap of ours, not the fill", async () => {
    const seen = fees(0.01, () => 0);
    const w = await wallet();
    await strategy(w, ONE);
    const [paid, filled] = [await deposit(w, usd(1.5)), await deposit(w, usd(1.5))].flat();
    // The estimate triples before either runs: $0.03 is 2% of $1.50.
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.03));
    const refused = await app.executor.drive(paid!.id);
    expect(refused.status).toBe("skipped");
    expect(refused.error).toMatch(/fee ~\$0\.030 is too high for a \$1\.50 buy/);

    makerPays();
    const done = await app.executor.drive(filled!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(seen.signed).toHaveLength(1);
    // A fill says nothing of what a swap costs: it is not remembered for the plan.
    expect(app.store.getExecution(filled!.id)!.params.builtFee).toBeUndefined();
  });

  it("still pays for the send that follows it: a forwarded fill is held to its limit with that fee", async () => {
    // The simulator prices a send like a swap: a forwarded buy is planned at $0.02, so 2% needs $1.00.
    fees(0.01, () => 0);
    makerPays();
    const w = await wallet();
    const to = `0x${"ab".repeat(19)}${String(++seq).padStart(2, "0")}`;
    const book = await call("POST", "/api/address-book", { chain: "mock", label: `Hold ${seq}`, address: to, password: PASSWORD });
    expect(book.status, JSON.stringify(book.body)).toBe(200);
    await strategy(w, ONE, { destination: { mode: "forward", address: to, delivery: "forward" }, maxFeePct: 2 });
    const [first, second] = [await deposit(w, usd(1.1)), await deposit(w, usd(1.1))].flat();
    // Fees double: a swap of ours and its send would be $0.04, the fill pays the send alone, $0.02 of the $0.022 allowed.
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.02));
    const done = await app.executor.drive(first!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    // At four times the send alone is over, small change (half of the limit here, ADR 0034) counted.
    vi.spyOn(app.chains.mock, "estimateSwapFee").mockResolvedValue(coin(0.04));
    const refused = await app.executor.drive(second!.id);
    expect(refused.status).toBe("skipped");
    expect(refused.error).toMatch(/fee ~\$0\.040 is too high for a \$1\.10 buy/);
  });
});

describe("a plan made of what swaps really paid", () => {
  it("buys what the estimate alone would hold back, once three swaps were paid, and every buy it plans is let through", async () => {
    // The estimate is read on a busy route ($0.03); this strategy's swaps are built to pay $0.01.
    fees(0.03, () => 0.01);
    const w = await wallet();
    const s = await strategy(w, ONE);
    // By the estimate a 1% limit needs $3 a buy.
    expect(await deposit(w, usd(2))).toEqual([]);
    expect(await waiting(s)).toMatch(/smallest buy within the 1% fee limit is \$3\.00/);
    for (let n = 0; n < 3; n++) {
      const [buy] = await deposit(w, usd(n === 0 ? 2 : 4));
      expect((await app.executor.drive(buy!.id)).status).toBe("confirmed");
    }
    // Now $0.01 with a quarter of room: the smallest buy is $1.25.
    const [small] = await deposit(w, usd(1.3));
    expect(small!.amountIn).toBe(usd(1.3).toString());
    const done = await app.executor.drive(small!.id);
    expect(done.status, done.error ?? "").toBe("confirmed");
    expect(await deposit(w, usd(1.2))).toEqual([]);
    expect(await waiting(s)).toMatch(/smallest buy within the 1% fee limit is \$1\.25/);
  });

  it("does not hide a real rise: the dearer swap is refused once, and the plans after it count it", async () => {
    let builtUsd = 0.01;
    const seen = fees(0.03, () => builtUsd);
    const w = await wallet();
    const s = await strategy(w, ONE);
    for (let n = 0; n < 3; n++) {
      const [buy] = await deposit(w, usd(4));
      expect((await app.executor.drive(buy!.id)).status).toBe("confirmed");
    }
    builtUsd = 0.02;
    const [small] = await deposit(w, usd(1.3));
    expect((await app.executor.drive(small!.id)).status).toBe("skipped");
    endCooldown(s);
    const builds = seen.builds.length;
    for (let tick = 0; tick < 3; tick++) await app.scheduler.tick();
    // Not planned again and again: $0.02 with room is $0.025, so $2.50 a buy.
    expect(seen.builds).toHaveLength(builds);
    expect(app.store.executionsByStatus(["pending"]).filter((e) => e.strategyId === s.id)).toEqual([]);
    expect(await waiting(s)).toMatch(/kept for mBTC until it can be bought/);
    expect(await deposit(w, usd(1.1))).toEqual([]);
    const [enough] = await deposit(w, usd(1.5));
    expect(enough!.amountIn).toBe(usd(3.9).toString());
    expect((await app.executor.drive(enough!.id)).status).toBe("confirmed");
  });

  it("no swap is signed whose fee, with what the buy paid before, is over the buy's limit by more than small change (property)", async () => {
    let x = 11;
    const next = (n: number) => {
      x = (x * 1_103_515_245 + 12_345) % 2_147_483_648;
      return x % n;
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    const built = () => 0.002 + next(30) / 1000; // $0.002 to $0.031 a swap
    const seen = fees(0.01, built);
    const w = await wallet();
    const s = await strategy(w, [
      { token: mBTC, weightBps: 5_000 },
      { token: mETH, weightBps: 5_000 },
    ]);
    const prices = { valueUsd: (fee: bigint) => (Number(fee) / 1e18) * MOCK_NATIVE_PRICE_USD };
    let confirmed = 0;
    for (let round = 0; round < 40; round++) {
      endCooldown(s);
      vi.setSystemTime(Date.now() + 40 * 60_000);
      for (const buy of await deposit(w, usd(1 + next(8)))) {
        const before = seen.builds.length;
        const done = await app.executor.drive(buy.id);
        const last = seen.builds[seen.builds.length - 1];
        if (done.status !== "confirmed") continue;
        confirmed++;
        expect(seen.builds.length).toBeGreaterThan(before);
        expect(prices.valueUsd(last!.fee)).toBeLessThanOrEqual(softAllowanceUsd(0.01 * done.usdValue!) + 1e-9);
      }
    }
    expect(confirmed).toBeGreaterThan(5);
    expect(seen.builds.length).toBeGreaterThan(confirmed);
  });
});

describe("the rent of the recipient's token accounts (P3)", () => {
  const TWO = [
    { token: mBTC, weightBps: 5_000 },
    { token: mETH, weightBps: 5_000 },
  ];
  // 0.4 coin an account; a wallet holds one coin, less a quarter of its reserve and the buys' fees.
  const RENT = (E18 * 4n) / 10n;
  afterEach(() => {
    app.chains.mock.accountRent = 0n;
  });

  async function planned(w: Wallet, moreCoin: bigint, forward: boolean): Promise<ExecutionRow[]> {
    fees(0.001, () => 0.001);
    app.chains.mock.accountRent = RENT;
    if (moreCoin > 0n) app.chains.mock.injectDeposit(w.address, NATIVE, moreCoin);
    const to = `0x${"cd".repeat(19)}${String(++seq).padStart(2, "0")}`;
    if (forward) expect((await call("POST", "/api/address-book", { chain: "mock", label: `Hold ${seq}`, address: to, password: PASSWORD })).status).toBe(200);
    app.store.updateSettings({ gasTopUp: { ...app.store.getSettings().gasTopUp, enabled: false } });
    await strategy(w, TWO, { maxAssetsPerBuy: 2, ...(forward ? { destination: { mode: "forward", address: to, delivery: "forward" } } : {}) });
    return (await deposit(w, usd(20))).filter((e) => e.kind === "auto_buy");
  }

  it("a strategy that keeps what it buys opens one account a token: one coin opens both", async () => {
    const w = await wallet();
    expect(await planned(w, 0n, false)).toHaveLength(2);
  });

  it("a strategy that forwards opens two a token, its own and the recipient's: one coin opens them for one token, the other waits", async () => {
    const w = await wallet();
    const legs = await planned(w, 0n, true);
    expect(new Set(legs.map((e) => e.assetOut)).size).toBe(1);
    // With the coin for all four accounts both are bought.
    const rich = await wallet();
    expect(new Set((await planned(rich, E18, true)).map((e) => e.assetOut))).toEqual(new Set([mBTC, mETH]));
  });
});
