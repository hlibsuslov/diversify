import "./cheap-kdf.ts";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLOSE_CONFIRMATION,
  NATIVE,
  type ApiKeyScope,
  type ConvertPreview,
  type Execution,
  type Run,
  type SendPreview,
  type SendResult,
  type Settings,
  type Strategy,
  type StrategyFundResult,
  type Wallet,
  type Whoami,
} from "@diversify/shared";
import { apiKeyAllowed, buildServer, isReadRequest } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { keyBuyLimit, keyBuyOf } from "../src/engine/key-buys.ts";
import { keySendLimit } from "../src/engine/key-sends.ts";
import { planDeposit } from "../src/engine/planner.ts";
import { settleUnspent } from "../src/engine/settlement.ts";

// ADR 0009: what API keys of any scope spend on buying and funding strategies stays within the owner's daily limit, all keys together.

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const USD = (n: number) => String(Math.round(n * 1_000_000));
type Headers = Record<string, string>;
type Err = { error: string; message: string; nextAction?: string };

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;
let s: Strategy;
let admin: Headers;
let full: Headers;

async function call<T = Err>(method: string, url: string, body?: unknown, headers: Headers = {}) {
  const res = await server.inject({ method: method as "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T & Err };
}
function addKey(scope: ApiKeyScope, name = scope as string): Headers {
  const secret = `test-${name}`;
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`k-${name}`, name, scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
}
const limit = (dailyUsd: number) => app.store.updateSettings({ keyBuys: { dailyUsd } });
const used = () => keyBuyLimit(app.store, "paper").usedUsd;
const count = () => app.store.listExecutions({ limit: 1, offset: 0 }).total;
let credits = 0;
/** Money in the strategy's pot that no key put there. */
const pot = (usd: number, strategyId = s.id) =>
  app.store.addCredit({ id: `pot-${++credits}`, strategyId, walletId: w.id, depositId: null, asset: mUSD, amount: USD(usd) });

const fund = (usd: number, headers = admin, runNow = false) =>
  call<StrategyFundResult>("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: USD(usd), runNow }, headers);
const runNow = (headers = admin) => call<{ executions: number }>("POST", `/api/strategies/${s.id}/run-now`, {}, headers);
const trade = (usd: number, headers = admin) =>
  call<Execution>("POST", "/api/trade/execute", { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: USD(usd), confirm: true }, headers);
const convertPreview = (usd: number, headers = full, to: unknown = { kind: "self" }) =>
  call<ConvertPreview>("POST", "/api/convert/preview", { walletId: w.id, asset: mBTC, to, inputs: [{ asset: mUSD, amount: USD(usd) }] }, headers);
let group = 0;
const convertExecute = (p: ConvertPreview, headers = full) =>
  call("POST", "/api/convert/execute", { ...p.confirmation!, groupId: `group-${++group}-abcdefgh`, confirm: true }, headers);
async function confirmedRun(usd: number, headers = admin): Promise<Run> {
  const run = await call<Run>("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: USD(usd) }, headers);
  expect(run.status, JSON.stringify(run.body)).toBe(200);
  const res = await call<Run>("POST", `/api/runs/${run.body.id}/confirm`, { planHash: run.body.planHash }, headers);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const executeRun = (id: string, headers = admin) => call<Run>("POST", `/api/runs/${id}/execute`, {}, headers);
const close = (headers = admin) => call("POST", `/api/strategies/${s.id}/close`, { pot: { action: "final_investment" }, confirm: CLOSE_CONFIRMATION }, headers);
/** Ends the open buys without a signature; the money of a batch goes back to its pot. */
function failUnsigned() {
  for (const e of app.store.executionsByStatus(["pending"])) {
    const moved = app.store.transitionExecution(e.id, ["pending"], { status: "failed", error: "No route" })!;
    settleUnspent(app.store, moved, "no route");
  }
}
const refused = (res: { status: number; body: Err }) => {
  expect(res.status, JSON.stringify(res.body)).toBe(409);
  expect(res.body.error).toBe("buy_limit");
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-key-buys-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  app.chains.mock.injectDeposit(w.address, mUSD, 5_000_000_000n);
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: "Basket",
    chain: "mock",
    items: [
      { token: mBTC, weightBps: 5_000 },
      { token: mETH, weightBps: 5_000 },
    ],
  });
  const created = await call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled: true,
    walletId: w.id,
    percentBps: 10_000,
    maxAssetsPerBuy: "all",
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: new Date(Date.now() + 3 * 86_400_000).getUTCDay() },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  s = created.body;
  await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD });
  admin = addKey("admin");
  full = addKey("full");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("every way a key can start a purchase", () => {
  /** Each is refused at a limit of $0 below. */
  const COUNTED: Record<string, () => Promise<{ status: number; body: Err }>> = {
    "POST /api/strategies/:id/fund": () => fund(10),
    "POST /api/strategies/:id/run-now": () => (pot(10), runNow()),
    "POST /api/strategies/:id/close": () => (pot(10), close()),
    "POST /api/runs/:id/execute": async () => executeRun((await confirmedRun(10)).id),
    "POST /api/trade/execute": () => trade(10),
    "POST /api/convert/execute": async () => {
      limit(500);
      const p = await convertPreview(10);
      limit(0);
      return convertExecute(p.body);
    },
    "POST /api/executions/:id/retry": async () => {
      const e = await trade(10, {});
      failUnsigned();
      return call("POST", `/api/executions/${e.body.id}/retry`, {}, admin);
    },
    "POST /api/executions/:id/release": async () => {
      const e = await trade(10, {});
      app.store.transitionExecution(e.body.id, ["pending"], { status: "held" });
      return call("POST", `/api/executions/${e.body.id}/release`, {}, admin);
    },
    "POST /api/executions/release-all": async () => {
      const e = await trade(10, {});
      app.store.transitionExecution(e.body.id, ["pending"], { status: "held" });
      return call("POST", "/api/executions/release-all", {}, admin);
    },
  };
  /** What a key may call too and starts no purchase of its own. What the engine buys later with a changed setting is not counted (ADR 0009). */
  const NOT_BUYING = [
    "DELETE /api/baskets/:id",
    "DELETE /api/strategies/:id",
    "PATCH /api/settings",
    "PATCH /api/strategies/:id",
    // The route itself lets only the owner through.
    "PATCH /api/strategies/:id/lane-transfers",
    "PATCH /api/tokens/:chain/:address",
    "PATCH /api/wallets/:id",
    "POST /api/baskets",
    "POST /api/benchmarks",
    "POST /api/deposits/simulate",
    "POST /api/executions/:id/cancel",
    "POST /api/executions/cancel-held",
    "POST /api/owner-questions",
    "POST /api/runs",
    "POST /api/runs/:id/confirm",
    // Its own limit (key-sends.ts); one that funds a strategy counts here too, below.
    "POST /api/send/execute",
    "POST /api/settings/kill-switch",
    "POST /api/strategies",
    "POST /api/strategies/:id/archive",
    "POST /api/strategies/pricing-policy",
    "POST /api/tokens/import",
    "POST /api/tokens/sync",
    "POST /api/transfer-requests",
    "POST /api/wallets",
    "PUT /api/baskets/:id",
    "PUT /api/strategies/:id",
  ];

  it("a new route that a key may write to must be sorted into one of the two lists", () => {
    const api = join(import.meta.dirname, "../src/api");
    const routes = readdirSync(api).flatMap((file) =>
      [...readFileSync(join(api, file), "utf8").matchAll(/\br\.(post|put|patch|delete)\(\s*(?:"([^"]+)"|(\w+))/g)].map((m) => {
        // A path that isn't written out can't be sorted here.
        expect(m[2], `${file}: ${m[0]}`).toBeDefined();
        return [m[1]!.toUpperCase(), m[2]!] as const;
      }),
    );
    expect(routes.length).toBeGreaterThan(80);
    const writable = routes
      .filter(([method, path]) => {
        const url = path.replace(/:\w+/g, "x");
        return !path.startsWith("/api/auth/") && apiKeyAllowed("full", method, url) && !isReadRequest(method, url);
      })
      .map(([method, path]) => `${method} ${path}`);
    expect([...new Set(writable)].sort()).toEqual([...Object.keys(COUNTED), ...NOT_BUYING].sort());
  });

  it.each(Object.keys(COUNTED))("%s is refused past the limit, and queues nothing", async (route) => {
    limit(0);
    let before = 0;
    const res = await COUNTED[route]!();
    before = app.store.executionsByStatus(["pending"]).length;
    refused(res);
    expect(before).toBe(0);
    expect(used()).toBe(0);
    expect(res.body.message).toContain("$0.00 in 24 hours and $0.00 of it is left");
    expect(res.body.nextAction).toContain("only they can raise the limit");
  });

  it("the owner's own purchases and the engine's don't count and aren't held back", async () => {
    limit(0);
    expect((await trade(10, {})).status).toBe(200);
    expect((await fund(10, {}, true)).body.executions).toBeGreaterThan(0);
    pot(10);
    expect((await app.scheduler.run(app.store.getStrategy(s.id)!, false)).length).toBeGreaterThanOrEqual(0);
    expect(used()).toBe(0);
  });
});

describe("what counts", () => {
  it("adds up trades, fundings and runs of all keys, apart from sends", async () => {
    expect((await trade(100)).status).toBe(200);
    expect((await fund(50, full)).status).toBe(200);
    expect((await executeRun((await confirmedRun(25)).id)).status).toBe(200);
    expect(used()).toBeCloseTo(175, 6);
    expect(keySendLimit(app.store, "paper").usedUsd).toBe(0);
    const res = await trade(326);
    refused(res);
    expect(res.body.message).toBe("This would spend $326.00; the daily limit for buying by API keys is $500.00 in 24 hours and $325.00 of it is left");
    expect((await trade(325, full)).status).toBe(200);
  });

  it("a funding and the run it starts are the same money", async () => {
    const res = await fund(300, admin, true);
    expect(res.body.executions).toBe(2);
    expect(used()).toBeCloseTo(300, 6);
  });

  it("only the part of a pot a key's funding didn't already count is new", async () => {
    pot(120);
    await fund(300);
    expect((await runNow()).status).toBe(200);
    expect(used()).toBeCloseTo(420, 6);
  });

  it("funded money that failed buys gave back isn't counted again when it is run again", async () => {
    await fund(300, admin, true);
    for (let i = 0; i < 3; i++) {
      failUnsigned();
      expect((await runNow()).status).toBe(200);
      expect(used()).toBeCloseTo(300, 6);
    }
  });

  it("a buy that ended unsigned stops counting; its retry by a key counts, by the owner doesn't", async () => {
    const e = (await trade(200)).body;
    failUnsigned();
    expect(used()).toBe(0);
    const retry = (headers: Headers) => call("POST", `/api/executions/${e.id}/retry`, {}, headers);
    expect((await retry(full)).status).toBe(200);
    expect(used()).toBeCloseTo(200, 6);
    expect(keyBuyOf(app.store.getExecution(e.id)!)?.keyId).toBe("k-full");
    failUnsigned();
    expect((await retry({})).status).toBe(200);
    expect(used()).toBe(0);
  });

  it("a waiting buy counts whatever its age; a finished one and a funding for 24 hours", async () => {
    const waiting = (await trade(100)).body;
    const finished = (await trade(50)).body;
    await fund(25);
    app.store.transitionExecution(finished.id, ["pending"], { status: "confirmed" });
    const old = new Date(Date.now() - 25 * 3_600_000).toISOString();
    app.store.db.prepare("UPDATE executions SET updated_at = ?, created_at = ?").run(old, old);
    app.store.db.prepare("UPDATE key_funding SET created_at = ?").run(old);
    expect(used()).toBeCloseTo(100, 6);
    expect(app.store.getExecution(waiting.id)!.status).toBe("pending");
  });

  it("paper and live are counted apart, and money funded on paper is new when it is spent live", async () => {
    await fund(400);
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    expect(keyBuyLimit(app.store, "live").usedUsd).toBe(0);
    expect((await runNow()).status).toBe(200);
    expect(keyBuyLimit(app.store, "live").usedUsd).toBeCloseTo(400, 6);
  });

  it("a strategy's buy queued on paper that still waits when live is turned on counts as live", async () => {
    pot(400);
    expect((await runNow()).status).toBe(200);
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    expect(keyBuyLimit(app.store, "live").usedUsd).toBeCloseTo(400, 6);
    refused(await trade(101));
    // Confirmed on paper after all, it stays paper's.
    for (const e of app.store.executionsByStatus(["pending"])) app.store.transitionExecution(e.id, ["pending"], { status: "confirmed" });
    expect(keyBuyLimit(app.store, "live").usedUsd).toBe(0);
    expect(used()).toBeCloseTo(400, 6);
  });

  it("a conversion counts what it swaps, also when it stays on the wallet; one that leaves counts as a send too", async () => {
    const own = await convertPreview(100);
    expect((await convertExecute(own.body)).status).toBe(200);
    expect(used()).toBeCloseTo(100, 6);
    expect(keySendLimit(app.store, "paper").usedUsd).toBe(0);
    const out = await convertPreview(100, full, { kind: "address", address: COLD });
    expect((await convertExecute(out.body)).status).toBe(200);
    expect(used()).toBeCloseTo(200, 6);
    expect(keySendLimit(app.store, "paper").usedUsd).toBeGreaterThan(100);
    // What execute would refuse is said in the preview.
    const over = await convertPreview(301);
    expect(over.body).toMatchObject({ ready: false, confirmation: null, blockers: [{ code: "buy_limit" }] });
  });

  it("without a current price nothing is bought or funded", async () => {
    pot(10);
    vi.spyOn(app.prices, "limitValueUsd").mockResolvedValue(null);
    for (const res of [await trade(10), await fund(10), await runNow()]) {
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("price_unknown");
    }
    expect(count()).toBe(0);
  });
});

describe("money a key sends to a strategy's wallet", () => {
  let other: Wallet;
  let sends = 0;
  beforeEach(async () => {
    other = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Other" })).body;
    app.chains.mock.injectDeposit(other.address, mUSD, 1_000_000_000n);
    app.chains.mock.injectDeposit(other.address, mETH, E18);
    app.chains.mock.injectDeposit(other.address, NATIVE, E18);
  });
  const preview = (usd: number, asset = mUSD) =>
    call<SendPreview>("POST", "/api/send/preview", { walletId: other.id, asset, amount: USD(usd), to: { kind: "wallet", walletId: w.id } }, full);
  const execute = (p: SendPreview) =>
    call<SendResult>("POST", "/api/send/execute", { ...p.confirmation!, idempotencyKey: `send-${++sends}-abcdefgh`, confirm: true }, full);

  it("counts toward buying as well as sending, once each, also while the strategy is off", async () => {
    app.store.db.prepare("UPDATE strategies SET enabled = 0 WHERE id = ?").run(s.id);
    const res = await execute((await preview(200)).body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(used()).toBeCloseTo(200, 6);
    expect(keySendLimit(app.store, "paper").usedUsd).toBeGreaterThanOrEqual(200);
  });

  it("is refused when the limit for buying is used up, at the preview and when it is queued", async () => {
    const ready = (await preview(200)).body;
    limit(199);
    expect((await preview(200)).body).toMatchObject({ ready: false, confirmation: null, blockers: [{ code: "buy_limit" }] });
    refused(await execute(ready));
    expect(count()).toBe(0);
    limit(0);
    refused(await execute(ready));
    expect(keySendLimit(app.store, "paper").usedUsd).toBe(0);
  });

  it("two at once can't both take the last of it", async () => {
    const third = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Third" })).body;
    app.chains.mock.injectDeposit(third.address, mUSD, 1_000_000_000n);
    app.chains.mock.injectDeposit(third.address, NATIVE, E18);
    app.store.updateSettings({ keySends: { dailyUsd: 5_000 } });
    const there = await call<SendPreview>(
      "POST",
      "/api/send/preview",
      { walletId: third.id, asset: mUSD, amount: USD(300), to: { kind: "wallet", walletId: w.id } },
      full,
    );
    const all = await Promise.all([execute((await preview(300)).body), execute(there.body)]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 409]);
    refused(all.find((r) => r.status === 409)! as unknown as { status: number; body: Err });
    expect(used()).toBeCloseTo(300, 6);
  });

  it("not when the strategy doesn't take that asset, nor when no strategy uses the wallet", async () => {
    limit(0);
    expect((await execute((await preview(1, mETH)).body)).status).toBe(200);
    app.store.db.prepare("UPDATE strategies SET enabled = 0, lifecycle = 'archived' WHERE id = ?").run(s.id);
    expect((await execute((await preview(100)).body)).status).toBe(200);
    expect(used()).toBe(0);
  });

  it("the deposit it becomes isn't counted again when a key runs the strategy", async () => {
    const { body } = await execute((await preview(200)).body);
    const hash = `0x${"ab".repeat(32)}`;
    app.store.db.prepare("UPDATE executions SET status = 'confirmed', tx_hash = ? WHERE id = ?").run(hash, body.execution.id);
    app.store.db
      .prepare(
        "INSERT INTO deposits (id, chain, wallet_id, tx_hash, log_index, asset, amount, block_number, status, detected_at) VALUES ('d1', 'mock', ?, ?, 0, ?, ?, '1', 'confirmed', ?)",
      )
      .run(w.id, hash, mUSD, USD(200), new Date().toISOString());
    expect(planDeposit(app.store, app.store.getWallet(w.id)!, app.store.getDeposit("d1")!)).toBe(1);
    pot(50);
    expect((await runNow()).status).toBe(200);
    expect(used()).toBeCloseTo(250, 6);
  });

  it("a conversion sent there counts once: what is swapped, and what goes as it is", async () => {
    const p = await call<ConvertPreview>(
      "POST",
      "/api/convert/preview",
      { walletId: other.id, asset: mUSD, to: { kind: "wallet", walletId: w.id }, inputs: [{ asset: mUSD, amount: USD(100) }] },
      full,
    );
    expect(p.body.ready, JSON.stringify(p.body.blockers)).toBe(true);
    limit(99);
    refused(await convertExecute(p.body));
    limit(100);
    expect((await convertExecute(p.body)).status).toBe(200);
    expect(used()).toBeCloseTo(100, 6);
  });
});

describe("at the edge of the limit", () => {
  it("a limit of $0 also stops runs on money a key put in before; a send that funds nothing goes on", async () => {
    await fund(300);
    limit(0);
    refused(await runNow());
    expect(count()).toBe(0);
    const p = await call<ConvertPreview>(
      "POST",
      "/api/convert/preview",
      { walletId: w.id, asset: mUSD, to: { kind: "address", address: COLD }, inputs: [{ asset: mUSD, amount: USD(10) }] },
      full,
    );
    expect((await convertExecute(p.body)).status, JSON.stringify(p.body.blockers)).toBe(200);
  });

  it("a run larger than what is left is refused whole: no buy, the pot as it was", async () => {
    pot(501);
    refused(await runNow());
    expect(count()).toBe(0);
    expect(app.store.openCredits(s.id).map((c) => c.amount)).toEqual([USD(501)]);
    // The owner runs it.
    expect((await runNow({})).status).toBe(200);
  });

  it("a one-time run too large stays confirmed and credits nothing", async () => {
    const run = await confirmedRun(501);
    refused(await executeRun(run.id));
    expect(app.store.getRun(run.id)!.status).toBe("confirmed");
    expect(app.store.openCredits(s.id)).toEqual([]);
    expect(count()).toBe(0);
    expect(events("fund.apikey")).toHaveLength(0);
    limit(501);
    expect((await executeRun(run.id)).status).toBe(200);
  });
  const events = (type: string) => app.store.listEvents({ type, limit: 100 });

  it("funding with runNow on a pot too large for the key adds the money, buys nothing and says why", async () => {
    pot(495);
    const res = await fund(10, admin, true);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ added: USD(10), executions: 0 });
    expect(res.body.waitingReason).toContain("This would spend $495.00");
    expect(count()).toBe(0);
    expect(used()).toBeCloseTo(10, 6);
  });

  it("a close that would buy past the limit closes nothing", async () => {
    pot(501);
    refused(await close());
    expect(app.store.getStrategy(s.id)!.lifecycle).not.toBe("closing");
  });

  it("parallel keys, trades and fundings on two wallets can't both take the last of it", async () => {
    const other = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Other" })).body;
    app.chains.mock.injectDeposit(other.address, mUSD, 1_000_000_000n);
    app.chains.mock.injectDeposit(other.address, NATIVE, E18);
    const second = addKey("admin", "second");
    const there = (headers: Headers) =>
      call("POST", "/api/trade/execute", { walletId: other.id, assetIn: mUSD, assetOut: mBTC, amountIn: USD(200), confirm: true }, headers);
    pot(200);
    const all = await Promise.all([trade(200), there(second), fund(200, full), trade(200, second), there(full), runNow(second)]);
    expect(all.filter((r) => r.status === 200)).toHaveLength(2);
    for (const r of all.filter((x) => x.status !== 200)) refused(r);
    expect(used()).toBeCloseTo(400, 6);
  });
});

describe("the owner's setting", () => {
  it("starts at $500 for the keys that exist; only the owner changes it, raising it with the master password", async () => {
    const patch = (dailyUsd: number, extra = {}, headers: Headers = {}) => call<Settings>("PATCH", "/api/settings/key-buys", { dailyUsd, ...extra }, headers);
    expect(app.store.getSettings()).toMatchObject({ keyBuys: { dailyUsd: 500 }, keySends: { dailyUsd: 500 } });
    for (const key of [admin, full]) expect((await patch(1, {}, key)).status).toBe(403);
    await call("PATCH", "/api/settings", { keyBuys: { dailyUsd: 9_000 } }, admin);
    expect(app.store.getSettings().keyBuys).toEqual({ dailyUsd: 500 });
    expect((await patch(100)).body.keyBuys).toEqual({ dailyUsd: 100 });
    expect((await patch(200)).status).toBeGreaterThanOrEqual(400);
    expect((await patch(200, { password: "nope" })).status).toBe(401);
    expect(app.store.getSettings().keyBuys).toEqual({ dailyUsd: 100 });
    expect((await patch(200, { password: PASSWORD })).body).toMatchObject({ keyBuys: { dailyUsd: 200 }, keySends: { dailyUsd: 500 } });
  });

  it("whoami says what is left to a key that may trade", async () => {
    await trade(100);
    const who = async (headers: Headers) => (await call<Whoami>("GET", "/api/whoami", undefined, headers)).body.buyLimit;
    for (const key of [admin, full]) expect(await who(key)).toEqual({ dailyUsd: 500, usedUsd: 100, remainingUsd: 400 });
    expect(await who(addKey("read"))).toBeNull();
    expect(await who({})).toBeNull();
  });
});
