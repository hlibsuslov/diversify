import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Basket, type SplitPreview, type Strategy, type StrategyReadiness, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, registerMockToken } from "../src/chains/mock/driver.ts";
import { JupiterError } from "../src/chains/solana/jupiter.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { foldAlternatives } from "../src/engine/allocator.ts";
import { configFingerprint } from "../src/engine/replan.ts";
import { reconcileStrategy } from "../src/engine/reconcile.ts";

/**
 * Logical baskets: a basket item may list alternatives, other tokens of the same chain that stand for the same underlying (the
 * owner's choice). The planner buys the first alternative that isn't set aside, only while the item's own token is, and never a
 * token that isn't listed. What was bought is recorded as the token it really was, with the item it stands for.
 */

const E18 = 10n ** 18n;
const mUSD = MOCK_TOKENS[0]!.address;
const PASSWORD = "correct horse battery staple";
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const PRIMARY = addr(0xa01); // the item's own token
const ALT1 = addr(0xa02);
const ALT2 = addr(0xa03);
const OTHER = addr(0xb01); // another item of the basket
const STRANGER = addr(0xc01); // a token that is not listed anywhere
const SESSION = new Date("2026-12-16T15:00:00Z");

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(): Promise<Wallet> {
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" });
  expect(res.status).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function basketOf(items: unknown[]): Promise<Basket> {
  const res = await call<Basket>("POST", "/api/baskets", { name: "Logical", chain: "mock", items });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function strategyOf(walletId: string, basketId: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Logical",
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId },
    maxAssetsPerBuy: 5,
    catchUpBps: 0,
    maxFeePct: 5,
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

const withAlternatives = (alternatives: string[] = [ALT1, ALT2]) => [
  { token: PRIMARY, weightBps: 6_000, alternatives },
  { token: OTHER, weightBps: 4_000 },
];

async function depositUsdt(w: Wallet, amount: bigint): Promise<ExecutionRow[]> {
  const before = new Set(app.store.listExecutions({ limit: 1000, offset: 0 }).items.map((e) => e.id));
  app.chains.mock.injectDeposit(w.address, mUSD, amount);
  await app.monitor.tick("mock");
  await app.scheduler.tick();
  return app.store
    .listExecutions({ limit: 1000, offset: 0 })
    .items.filter((e) => !before.has(e.id))
    .map((e) => app.store.getExecution(e.id)!);
}

const setAside = (token: string) => app.executor.health.recordFailure("mock", token, { code: "no_route", class: "asset", reason: "no route" });
const keptFor = (strategyId: string, token: string) =>
  app.store
    .openCredits(strategyId)
    .filter((c) => c.reservedFor === token)
    .reduce((sum, c) => sum + BigInt(c.amount), 0n);
const balanced = (strategyId: string) => {
  const r = reconcileStrategy(app.store, strategyId)!;
  expect(r.assets.find((a) => a.asset === mUSD)!.unexplained).toBe("0");
  return r.balanced;
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
  vi.setSystemTime(SESSION);
  dir = mkdtempSync(join(tmpdir(), "diversify-logical-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  app.chains.mock.feeDivisor = 1_000n;
  for (const [address, symbol] of [
    [PRIMARY, "ASMLx"],
    [ALT1, "ASMLon"],
    [ALT2, "ASMLb"],
    [OTHER, "SAPx"],
    [STRANGER, "STRX"],
  ] as const) {
    registerMockToken({ address, symbol, name: symbol, decimals: 8, priceUsd: 100 });
    await app.catalog.ensure("mock", address);
  }
});
afterEach(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await app.executor.drain(5_000);
  vi.restoreAllMocks();
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a basket item and its alternatives", () => {
  it("is saved with the alternatives normalized, and refused when a token would be listed twice or the share in stablecoins has one", async () => {
    const saved = await basketOf(withAlternatives([ALT1.toUpperCase().replace("0X", "0x"), ALT2]));
    expect(saved.items[0]!.alternatives).toEqual([ALT1, ALT2]);
    const bad = async (items: unknown[]) => (await call("POST", "/api/baskets", { name: "Bad", chain: "mock", items })).status;
    expect(
      await bad([
        { token: PRIMARY, weightBps: 6_000, alternatives: [PRIMARY] },
        { token: OTHER, weightBps: 4_000 },
      ]),
    ).toBe(400);
    expect(
      await bad([
        { token: PRIMARY, weightBps: 6_000, alternatives: [OTHER] },
        { token: OTHER, weightBps: 4_000 },
      ]),
    ).toBe(400);
    expect(
      await bad([
        { token: PRIMARY, weightBps: 6_000, alternatives: [ALT1] },
        { token: OTHER, weightBps: 4_000, alternatives: [ALT1] },
      ]),
    ).toBe(400);
    expect(
      await bad([
        { token: "cash", weightBps: 6_000, alternatives: [ALT1] },
        { token: OTHER, weightBps: 4_000 },
      ]),
    ).toBe(400);
    expect(
      await bad([
        { token: PRIMARY, weightBps: 6_000, alternatives: ["nope"] },
        { token: OTHER, weightBps: 4_000 },
      ]),
    ).toBe(400);
    expect(
      await bad([
        {
          token: PRIMARY,
          weightBps: 6_000,
          alternatives: Array(6)
            .fill(0)
            .map((_, i) => addr(0xd00 + i)),
        },
        { token: OTHER, weightBps: 4_000 },
      ]),
    ).toBe(400);
  });

  it("buys the item's own token while it can be bought: the alternatives are not touched", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id);
    const legs = await depositUsdt(w, 10_000_000n);
    expect(legs.map((e) => e.assetOut).sort()).toEqual([PRIMARY, OTHER].sort());
    for (const e of legs) expect(e.params.basketToken).toBeUndefined();
    expect(balanced(s.id)).toBe(true);
  });

  it("buys the first alternative that isn't set aside while the item's own token is, and records both", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id);
    setAside(PRIMARY);
    const legs = await depositUsdt(w, 10_000_000n);
    expect(legs.map((e) => e.assetOut).sort()).toEqual([ALT1, OTHER].sort());
    const alt = legs.find((e) => e.assetOut === ALT1)!;
    // The share is the item's own: 60% of the batch, not what a missing token would hand the others.
    expect(alt.amountIn).toBe("6000000");
    expect(alt.params).toMatchObject({ basketToken: PRIMARY, legToken: PRIMARY, targetWeightBps: 6_000 });
    expect(legs.find((e) => e.assetOut === OTHER)!.params.basketToken).toBeUndefined();
    const plan = app.store.getBatch(alt.batchId!)!.plan;
    expect(plan.legs).toContainEqual(expect.objectContaining({ token: ALT1, basketToken: PRIMARY }));
    // The state shows it, and the item is not "set aside" while an alternative can be bought.
    const readiness = (await call<StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`)).body;
    const item = readiness.assets.find((a) => a.token === PRIMARY)!;
    expect(item).toMatchObject({ boughtAs: ALT1 });
    expect(item.state).not.toBe("no_route");

    const done = await Promise.all(legs.map((e) => app.executor.drive(e.id)));
    expect(done.map((e) => e.status)).toEqual(["confirmed", "confirmed"]);
    expect(balanced(s.id)).toBe(true);
    expect(app.store.acquiredByToken(s.id).has(ALT1)).toBe(true);
    // Never a token the owner didn't list.
    expect(app.store.listExecutions({ limit: 100, offset: 0 }).items.some((e) => e.assetOut === STRANGER)).toBe(false);
  });

  it("never buys a saved alternative that is another company's share, and warns the owner", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id);
    const stock = { provider: "xstocks" as const, isin: null, halted: false, multiplier: 1, referencePriceUsd: null, referenceAt: null };
    app.store.setTokenStock("mock", PRIMARY, { ...stock, ticker: "ASML", underlyingIsin: "USN070592100" });
    app.store.setTokenStock("mock", ALT1, { ...stock, ticker: "SAP", underlyingIsin: "DE0007164600" });
    app.store.setTokenStock("mock", ALT2, { ...stock, ticker: "ASML" });
    setAside(PRIMARY);
    const legs = await depositUsdt(w, 10_000_000n);
    expect(legs.map((e) => e.assetOut)).toContain(ALT2);
    expect(legs.map((e) => e.assetOut)).not.toContain(ALT1);
    const readiness = (await call<StrategyReadiness>("GET", `/api/strategies/${s.id}/readiness`)).body;
    expect(readiness.assets.find((a) => a.token === PRIMARY)).toMatchObject({ boughtAs: ALT2 });
    const warned = app.store.db.prepare("SELECT message FROM events WHERE type = 'baskets.wrong_token'").all() as { message: string }[];
    expect(warned.map((e) => e.message)).toEqual([expect.stringMatching(/ASMLon.*not the share of ASMLx.*Remove it/)]);
    expect(app.store.getBasket(b.id)?.items[0]?.alternatives).toEqual([ALT1, ALT2]);
  });

  it("goes down the list in the owner's order, and keeps the item's share for it when every representation is set aside", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id);
    setAside(PRIMARY);
    setAside(ALT1);
    expect((await depositUsdt(w, 10_000_000n)).map((e) => e.assetOut).sort()).toEqual([ALT2, OTHER].sort());

    setAside(ALT2);
    const legs = await depositUsdt(w, 10_000_000n);
    // Nothing of the item is bought, and its 60% is kept in the pot for it (policy "keep"), never spent on another token.
    expect(legs.map((e) => e.assetOut)).toEqual([OTHER]);
    expect(legs[0]!.amountIn).toBe("4000000");
    expect(keptFor(s.id, PRIMARY)).toBe(6_000_000n);
    expect(balanced(s.id)).toBe(true);
  });

  it("when an alternative can't be bought after all, the money goes back kept for the item and the next alternative takes over", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id);
    setAside(PRIMARY);
    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementation(async (req) => {
      if (req.assetOut === ALT1) throw new JupiterError("Jupiter quote failed (HTTP 400): The token is not tradable", 400, "TOKEN_NOT_TRADABLE");
      return real(req);
    });
    const legs = await depositUsdt(w, 10_000_000n);
    const alt = legs.find((e) => e.assetOut === ALT1)!;
    const done = await app.executor.drive(alt.id);
    expect(done.status).toBe("skipped");
    // The money is the item's: reserved for PRIMARY, not for the alternative that failed.
    expect(keptFor(s.id, PRIMARY)).toBe(6_000_000n);
    expect(app.executor.health.blocked("mock", ALT1)).not.toBeNull();
    // The next tick spends it on the next alternative.
    await app.scheduler.tick();
    const next = app.store.listExecutions({ kind: "auto_buy", status: "pending", limit: 50, offset: 0 }).items.filter((e) => e.assetOut === ALT2);
    expect(next.map((e) => e.amountIn)).toEqual(["6000000"]);
    expect(app.store.getExecution(next[0]!.id)!.params.basketToken).toBe(PRIMARY);
    expect((await app.executor.drive(next[0]!.id)).status).toBe("confirmed");
    expect(keptFor(s.id, PRIMARY)).toBe(0n);
    expect(balanced(s.id)).toBe(true);
  });

  it("counts what the alternatives hold toward the item's weight, and lists none of them as a separate holding", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives());
    const s = await strategyOf(w.id, b.id, { catchUpBps: 10_000 });
    setAside(PRIMARY);
    await Promise.all((await depositUsdt(w, 10_000_000n)).map((e) => app.executor.drive(e.id)));
    const split = (await call<SplitPreview>("POST", `/api/strategies/${s.id}/next-split`, {})).body;
    const row = (token: string) => split.rows.find((r) => r.token === token);
    expect(row(ALT1)).toBeUndefined();
    expect(row(PRIMARY)!.inBasket).toBe(true);
    expect(row(PRIMARY)!.valueUsd).toBeGreaterThan(0); // what the alternative holds is the item's
    expect(row(PRIMARY)!.currentWeightBps).toBe(6_000);

    const folded = foldAlternatives(
      new Map([
        [ALT1, 5],
        [OTHER, 2],
        [PRIMARY, 1],
      ]),
      [{ token: PRIMARY, alternatives: [ALT1, ALT2] }, { token: OTHER }],
    );
    expect([...folded]).toEqual([
      [OTHER, 2],
      [PRIMARY, 6],
    ]);
  });

  it("a deposit of an alternative isn't spent again, and a change of alternatives is a change of the configuration", async () => {
    const w = await setupWallet();
    const b = await basketOf(withAlternatives([ALT1]));
    const s = await strategyOf(w.id, b.id, { triggerAssets: ["*"] });
    app.chains.mock.injectDeposit(w.address, ALT1, 5n * 10n ** 8n);
    await app.monitor.tick("mock");
    expect(app.store.openCredits(s.id)).toEqual([]);

    const before = configFingerprint(app.store, app.store.getStrategy(s.id)!);
    const put = await call<Basket>("PUT", `/api/baskets/${b.id}`, { name: "Logical", chain: "mock", items: withAlternatives([ALT1, ALT2]) });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(configFingerprint(app.store, app.store.getStrategy(s.id)!)).not.toBe(before);
    // Taking the alternative out again goes back to the fingerprint it had.
    await call("PUT", `/api/baskets/${b.id}`, { name: "Logical", chain: "mock", items: withAlternatives([ALT1]) });
    expect(configFingerprint(app.store, app.store.getStrategy(s.id)!)).toBe(before);
    // A basket without alternatives keeps the fingerprint an item list of token and weight alone always gave it.
    const plain = await basketOf([
      { token: PRIMARY, weightBps: 6_000 },
      { token: OTHER, weightBps: 4_000 },
    ]);
    const sPlain = await strategyOf(w.id, plain.id, { name: "Plain", enabled: false });
    expect(configFingerprint(app.store, app.store.getStrategy(sPlain.id)!)).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("a buy that didn't go through, tried again by hand", () => {
  const refuse = (code: string) => app.executor.health.recordFailure("mock", PRIMARY, { code, class: "market", reason: "over the limit" });
  const retryAt = async (id: string) => (await call<Strategy>("GET", `/api/strategies/${id}`)).body.state.retryAt;

  it("says when the next look is, and the owner's run ends the wait and buys", async () => {
    const w = await setupWallet();
    const s = await strategyOf(w.id, (await basketOf([{ token: PRIMARY, weightBps: 10_000 }])).id);
    const hold = refuse("price_impact");
    expect(await depositUsdt(w, 10_000_000n)).toEqual([]);
    expect(await retryAt(s.id)).toBe(new Date(hold.nextCheckAt).toISOString());

    const run = await call<{ executions: number }>("POST", `/api/strategies/${s.id}/run-now`);
    expect([run.status, run.body.executions]).toEqual([200, 1]);
    expect(await retryAt(s.id)).toBeNull();
  });

  it("leaves a wait that is not a failed buy's", async () => {
    const w = await setupWallet();
    const s = await strategyOf(w.id, (await basketOf([{ token: PRIMARY, weightBps: 10_000 }])).id);
    refuse("halted");
    expect(await depositUsdt(w, 10_000_000n)).toEqual([]);
    expect(await retryAt(s.id)).toBeNull();
    expect((await call("POST", `/api/strategies/${s.id}/run-now`)).status).toBe(409);
  });
});
