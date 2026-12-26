import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import {
  NATIVE,
  type Balance,
  type Execution,
  type ExecutionStatus,
  type QuoteView,
  type Strategy,
  type Wallet,
  type WithdrawEstimate,
} from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { publicExecution } from "../src/db/store.ts";
import { MOCK_NATIVE_PRICE_USD, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { providerSettings } from "../src/engine/providers.ts";
import { v3Fixture } from "./relay/fixtures.ts";
import type { ExecutionRow, NewExecution } from "../src/db/store.ts";

// The trading routes (wallets, executions, manual trades, withdrawals) through HTTP, as the panel and API keys reach them.

const E18 = 10n ** 18n;
const [mUSD, mBTC, , , mRUG] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const STRANGER = "0x2222222222222222222222222222222222222222";
const STATUSES: ExecutionStatus[] = ["held", "pending", "quoted", "simulated", "signed", "submitted", "confirmed", "failed", "skipped", "cancelled"];

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Err = { error: string; message: string };

let dir: string;
let app: App;
let server: FastifyInstance;
let tick: MockInstance<App["executor"]["tick"]>;

async function boot(env: Record<string, string> = {}) {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none", ...env }));
  server = await buildServer(app);
  // The trade and withdrawal routes start an executor pass in the background. Here they only queue: each test decides
  // whether anything runs, and nothing is still running when the database closes.
  tick = vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
}

async function call<T = unknown>(method: Method, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function apiKey(scope: "read" | "control" | "admin"): Promise<Record<string, string>> {
  const res = await call<{ secret: string }>("POST", "/api/api-keys", { name: `${scope} agent`, scope });
  expect(res.status).toBe(200);
  return { authorization: `Bearer ${res.body.secret}` };
}

/** A wallet whose key the vault holds, with some native coin for gas. */
async function keyedWallet(label = "Deposits", gas = 1n * E18): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  if (gas > 0n) {
    app.chains.mock.injectDeposit(res.body.address, NATIVE, gas);
    await app.monitor.tick("mock");
  }
  return res.body;
}

/** A watch-only wallet: no key, no vault needed. */
async function watchWallet(address: string, label = "Watched"): Promise<Wallet> {
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "mock", label, address });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function strategy(walletId: string): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Basket", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled: true,
    walletId,
    percentBps: 5000,
    triggerAssets: ["*", NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function toBook(address: string): Promise<void> {
  const res = await call("POST", "/api/address-book", { chain: "mock", address, label: "Cold wallet", password: PASSWORD });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

function addExecution(walletId: string, status: ExecutionStatus, over: Partial<NewExecution> = {}): ExecutionRow {
  return app.store.insertExecution({
    kind: "manual_buy",
    mode: "paper",
    status,
    chain: "mock",
    walletId,
    depositId: null,
    strategyId: null,
    parentId: null,
    assetIn: NATIVE,
    assetOut: mBTC,
    amountIn: "1000",
    toAddress: null,
    ...over,
  })!;
}

const statusOf = (id: string) => app.store.getExecution(id)?.status ?? null;
const executionCount = () => app.store.listExecutions({ limit: 1, offset: 0 }).total;
const walletEvents = () => app.store.listEvents({ type: "wallets", limit: 10 }).map((e) => e.message);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-routes-trading-"));
  await boot();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("DELETE /api/wallets/:id refuses", () => {
  it("every API key, whatever its scope, and keeps the wallet, its key and its strategies", async () => {
    const w = await keyedWallet();
    const s = await strategy(w.id);
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await call<Err>("DELETE", `/api/wallets/${w.id}`, undefined, await apiKey(scope));
      expect(res.status, scope).toBe(403);
      expect(res.body.error, scope).toBe("forbidden");
    }
    expect(app.store.getWallet(w.id)?.secret).toBeInstanceOf(Uint8Array);
    expect(app.store.getStrategy(s.id)).not.toBeNull();
    expect(walletEvents().some((m) => m.includes("removed"))).toBe(false);
    // The same request from the owner goes through: what was refused is the key, not the request.
    expect((await call("DELETE", `/api/wallets/${w.id}`)).status).toBe(200);
  });

  it("an unknown wallet id, and removes nothing", async () => {
    const w = await keyedWallet();
    const res = await call<Err>("DELETE", "/api/wallets/no-such-wallet");
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
    expect(app.store.listWallets().map((x) => x.id)).toEqual([w.id]);
  });

  it.each(["signed", "submitted"] as const)("a wallet with a %s transaction: the record that tracks and re-broadcasts it must survive", async (status) => {
    const w = await keyedWallet();
    const s = await strategy(w.id);
    const e = addExecution(w.id, status, { strategyId: s.id });
    const res = await call<Err>("DELETE", `/api/wallets/${w.id}`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("in_flight");
    expect(app.store.getWallet(w.id)?.secret).toBeInstanceOf(Uint8Array);
    expect(statusOf(e.id)).toBe(status);
    expect(app.store.getStrategy(s.id)).not.toBeNull();
  });

  it("a request without a sign-in session, and an owner session from another origin", async () => {
    await server.close();
    app.stop();
    await boot({ DIVERSIFY_AUTH: "wallet" });
    const session = await ownerSession();
    const w = (await call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Watched", address: COLD }, session)).body;
    expect(app.store.getWallet(w.id)).not.toBeNull();

    expect((await call<Err>("DELETE", `/api/wallets/${w.id}`)).status).toBe(401);
    const crossSite = await call<Err>("DELETE", `/api/wallets/${w.id}`, undefined, { ...session, origin: "http://evil.example" });
    expect(crossSite.status).toBe(403);
    expect(crossSite.body.error).toBe("bad_origin");
    expect(app.store.getWallet(w.id)).not.toBeNull();

    expect((await call("DELETE", `/api/wallets/${w.id}`, undefined, session)).status).toBe(200);
    expect(app.store.getWallet(w.id)).toBeNull();
  });
});

describe("DELETE /api/wallets/:id lets the owner", () => {
  it("delete a wallet with a key: it leaves the list, its sealed key leaves the database, and the log says so", async () => {
    const w = await keyedWallet();
    const keep = await keyedWallet("Other");
    const res = await call<{ ok: boolean }>("DELETE", `/api/wallets/${w.id}`);
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect((await call<Wallet[]>("GET", "/api/wallets")).body.map((x) => x.id)).toEqual([keep.id]);
    expect(app.store.db.prepare("SELECT COUNT(*) AS n FROM wallets WHERE id = ?").get(w.id)).toEqual({ n: 0 });
    expect(walletEvents()[0]).toBe(`Wallet 'Deposits' removed (${w.address}) — its encrypted key was deleted`);
  });

  it("delete a watch-only wallet; the log does not mention a key", async () => {
    const w = await watchWallet(COLD);
    expect((await call("DELETE", `/api/wallets/${w.id}`)).status).toBe(200);
    expect(walletEvents()[0]).toBe(`Wallet 'Watched' removed (${COLD})`);
  });

  it("delete a wallet whose trades are not signed yet: they, its strategies and its deposits go with it; other wallets keep theirs", async () => {
    const w = await keyedWallet();
    const other = await keyedWallet("Other");
    const s = await strategy(w.id);
    const keep = await strategy(other.id);
    const gone = STATUSES.filter((st) => st !== "signed" && st !== "submitted").map((st) => addExecution(w.id, st, { strategyId: s.id }));
    const theirs = [addExecution(other.id, "pending", { strategyId: keep.id }), addExecution(other.id, "submitted")];
    expect(app.store.listDeposits({ walletId: w.id, limit: 10, offset: 0 }).total).toBe(1); // the gas money

    expect((await call("DELETE", `/api/wallets/${w.id}`)).status).toBe(200);
    for (const e of gone) expect(app.store.getExecution(e.id), e.status).toBeNull();
    expect(app.store.getStrategy(s.id)).toBeNull();
    expect(app.store.listDeposits({ walletId: w.id, limit: 10, offset: 0 }).total).toBe(0);
    // Another wallet's transaction in flight never blocks this one, and nothing of the other wallet changes.
    expect(theirs.map((e) => statusOf(e.id))).toEqual(["pending", "submitted"]);
    expect(app.store.getStrategy(keep.id)).not.toBeNull();
    expect(app.store.getWallet(other.id)?.secret).toBeInstanceOf(Uint8Array);
  });

  it("delete a wallet that still holds funds: nothing is read on-chain, the funds stay at the address", async () => {
    // The panel makes the owner confirm a backup or an empty wallet first; the server's guard is the owner session.
    const w = await keyedWallet("Funded", 3n * E18);
    app.chains.mock.injectDeposit(w.address, mUSD, 500n * 10n ** 6n);
    const reads = vi.spyOn(app.chains.mock, "getBalance");
    expect((await call("DELETE", `/api/wallets/${w.id}`)).status).toBe(200);
    expect(reads).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(w.address, NATIVE)).toBe(3n * E18);
    expect(await app.chains.mock.getBalance(w.address, mUSD)).toBe(500n * 10n ** 6n);
  });

  it("delete a wallet while the vault is locked, and one on a chain this server no longer runs", async () => {
    const w = await keyedWallet();
    expect((await call("POST", "/api/vault/lock")).status).toBe(200);
    expect((await call("DELETE", `/api/wallets/${w.id}`)).status).toBe(200);
    expect(app.store.getWallet(w.id)).toBeNull();

    const off = app.store.insertWallet({ id: "eth-wallet", chain: "ethereum", address: COLD, label: "Old", role: "deposit", secret: null });
    expect((await call("DELETE", `/api/wallets/${off.id}`)).status).toBe(200);
    expect(app.store.getWallet(off.id)).toBeNull();
  });

  it("delete the destination of a queued withdrawal: the withdrawal is then refused, not sent to an address whose key is gone", async () => {
    const from = await keyedWallet("Hot");
    const to = await keyedWallet("Spare", 0n);
    const queued = await call<Execution>("POST", "/api/withdraw", {
      walletId: from.id,
      asset: NATIVE,
      amount: (E18 / 10n).toString(),
      to: to.address,
      confirm: true,
    });
    expect(queued.status, JSON.stringify(queued.body)).toBe(200);

    expect((await call("DELETE", `/api/wallets/${to.id}`)).status).toBe(200);
    const done = await app.executor.drive(queued.body.id);
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/not in the address book/);
    expect(await app.chains.mock.getBalance(to.address, NATIVE)).toBe(0n);
  });

  // The in-flight guard reads the persisted statuses only. While the executor is between "simulated" and "signed" (its
  // sign() call awaits the key and, on real chains, the RPC), a delete goes through and the cascade removes the row the
  // executor is about to write. Nothing is broadcast, and the executor's step must not fail on the vanished row (it used to
  // read it in its error handler and reject the engine pass).
  it("delete a wallet while the executor is signing for it, without the engine pass failing", async () => {
    const w = await keyedWallet("Hot", 2n * E18);
    const buy = await call<Execution>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      confirm: true,
    });
    expect(buy.status, JSON.stringify(buy.body)).toBe(200);

    const mock = app.chains.mock;
    const sign = mock.sign.bind(mock);
    let deleted = 0;
    vi.spyOn(mock, "sign").mockImplementationOnce(async (tx, key, opts) => {
      deleted = (await call("DELETE", `/api/wallets/${w.id}`)).status;
      return sign(tx, key, opts);
    });
    const broadcast = vi.spyOn(mock, "broadcast");
    tick.mockRestore();

    await expect(app.executor.tick()).resolves.toBeUndefined();
    // Either the delete waits for the signature to settle, or it wins and nothing signed for the deleted wallet is sent.
    expect(deleted === 409 || broadcast.mock.calls.length === 0).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("POST /api/executions/release-all and /api/executions/cancel-held", () => {
  /** Three held executions over two wallets (a buy and a withdrawal among them), and one execution in every other status. */
  async function everyStatus(): Promise<{ held: ExecutionRow[]; others: ExecutionRow[] }> {
    const a = await watchWallet("0x" + "aa".repeat(20), "A");
    const b = await watchWallet("0x" + "bb".repeat(20), "B");
    const held = [addExecution(a.id, "held"), addExecution(b.id, "held"), addExecution(a.id, "held", { kind: "withdraw", assetOut: null, toAddress: COLD })];
    for (const e of held) app.store.updateExecution(e.id, { error: "Held: emergency stop", nextAttemptAt: Date.now() + 3_600_000, attempts: 2 });
    const others = STATUSES.filter((s) => s !== "held").map((s) => addExecution(a.id, s));
    return { held, others };
  }
  const rows = (list: ExecutionRow[]) => list.map((e) => app.store.getExecution(e.id));
  const published = () => {
    const ids: string[] = [];
    app.bus.subscribe((ev) => {
      if (ev.type === "execution") ids.push(ev.execution.id);
    });
    return ids;
  };

  it("release-all moves every held execution to pending, due now, and leaves every other status as it was", async () => {
    const { held, others } = await everyStatus();
    const before = rows(others);
    const events = published();

    expect(await call("POST", "/api/executions/release-all")).toEqual({ status: 200, body: { count: 3 } });
    for (const e of held) expect(app.store.getExecution(e.id)).toMatchObject({ status: "pending", error: null, nextAttemptAt: 0, attempts: 2 });
    expect(rows(others)).toEqual(before);
    expect(events.sort()).toEqual(held.map((e) => e.id).sort());
    // Nothing is held any more: a second press releases nothing.
    expect(await call("POST", "/api/executions/release-all")).toEqual({ status: 200, body: { count: 0 } });
  });

  it("cancel-held cancels every held execution and leaves every other status (pending ones included) as it was", async () => {
    const { held, others } = await everyStatus();
    const before = rows(others);
    const events = published();

    expect(await call("POST", "/api/executions/cancel-held")).toEqual({ status: 200, body: { count: 3 } });
    for (const e of held) expect(app.store.getExecution(e.id)).toMatchObject({ status: "cancelled", error: "Cancelled by operator", nextAttemptAt: 0 });
    expect(rows(others)).toEqual(before);
    expect(events.sort()).toEqual(held.map((e) => e.id).sort());
    expect(await call("POST", "/api/executions/cancel-held")).toEqual({ status: 200, body: { count: 0 } });
    // Cancelled is final: a release afterwards finds nothing to release.
    expect(await call("POST", "/api/executions/release-all")).toEqual({ status: 200, body: { count: 0 } });
  });

  it.each(["read", "control"] as const)("a %s API key can do neither, and nothing moves", async (scope) => {
    const { held, others } = await everyStatus();
    const auth = await apiKey(scope);
    const before = rows([...held, ...others]);
    for (const url of ["/api/executions/release-all", "/api/executions/cancel-held"]) {
      const res = await call<Err>("POST", url, undefined, auth);
      expect(res.status, url).toBe(403);
      expect(res.body.error, url).toBe("forbidden");
    }
    expect(rows([...held, ...others])).toEqual(before);
  });

  it("an admin API key can do both, with the same effect as the owner", async () => {
    const { held, others } = await everyStatus();
    const before = rows(others);
    const auth = await apiKey("admin");
    expect(await call("POST", "/api/executions/release-all", undefined, auth)).toEqual({ status: 200, body: { count: 3 } });
    expect(held.map((e) => statusOf(e.id))).toEqual(["pending", "pending", "pending"]);

    for (const e of held) app.store.updateExecution(e.id, { status: "held" });
    expect(await call("POST", "/api/executions/cancel-held", undefined, auth)).toEqual({ status: 200, body: { count: 3 } });
    expect(held.map((e) => statusOf(e.id))).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(rows(others)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("POST /api/executions/:id/{retry,cancel,release}", () => {
  const moves = [
    { verb: "retry", from: ["failed", "skipped"], to: "pending" },
    // Never once a transaction may be signed (simulated) or is out: cancelling those would forget money on its way.
    { verb: "cancel", from: ["pending", "held", "quoted"], to: "cancelled" },
    { verb: "release", from: ["held"], to: "pending" },
  ] as const;

  for (const m of moves) {
    it(`${m.verb} moves only ${m.from.join(", ")} to ${m.to}; every other status is refused and left as it was`, async () => {
      const w = await watchWallet(COLD);
      // A retried manual buy spends only what is free (ADR 0006): the wallet holds its coin, no strategy claims it.
      app.chains.mock.injectDeposit(COLD, NATIVE, E18);
      for (const status of STATUSES) {
        const e = addExecution(w.id, status);
        app.store.updateExecution(e.id, { error: "earlier error", attempts: 3, nextAttemptAt: Date.now() + 3_600_000 });
        const res = await call<Execution & Err>("POST", `/api/executions/${e.id}/${m.verb}`);
        const row = app.store.getExecution(e.id)!;
        if ((m.from as readonly string[]).includes(status)) {
          expect(res.status, `${m.verb} ${status}`).toBe(200);
          expect(res.body.status).toBe(m.to);
          expect(row).toMatchObject({
            status: m.to,
            error: m.verb === "cancel" ? "Cancelled by operator" : null,
            attempts: m.verb === "retry" ? 0 : 3,
            nextAttemptAt: 0,
          });
        } else {
          expect(res.status, `${m.verb} ${status}`).toBe(409);
          expect(res.body).toEqual({ error: "bad_state", message: `Can't ${m.verb} an execution that is ${status}` });
          expect(row).toMatchObject({ status, error: "earlier error", attempts: 3 });
        }
      }
    });
  }

  it("answers 404 for an unknown execution", async () => {
    for (const verb of ["retry", "cancel", "release"]) {
      const res = await call<Err>("POST", `/api/executions/nope/${verb}`);
      expect(res.status, verb).toBe(404);
      expect(res.body.error).toBe("not_found");
    }
  });

  it("refuses, without publishing anything, when the engine moved the execution between the read and the write", async () => {
    const w = await watchWallet(COLD);
    const e = addExecution(w.id, "pending");
    const events: unknown[] = [];
    app.bus.subscribe((ev) => {
      if (ev.type === "execution") events.push(ev);
    });
    // The write is conditional on the status that was read; null is what it returns when the engine got there first.
    vi.spyOn(app.store, "transitionExecution").mockReturnValueOnce(null);
    const res = await call<Err>("POST", `/api/executions/${e.id}/cancel`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/just changed state/);
    expect(events).toEqual([]);
  });

  it("are not open to read or control API keys; an admin key may use them", async () => {
    const w = await watchWallet(COLD);
    for (const scope of ["read", "control"] as const) {
      const auth = await apiKey(scope);
      for (const [verb, status] of [
        ["retry", "failed"],
        ["cancel", "pending"],
        ["release", "held"],
      ] as const) {
        const e = addExecution(w.id, status);
        expect((await call("POST", `/api/executions/${e.id}/${verb}`, undefined, auth)).status, `${scope} ${verb}`).toBe(403);
        expect(statusOf(e.id)).toBe(status);
      }
    }
    const admin = await apiKey("admin");
    const e = addExecution(w.id, "held");
    expect((await call("POST", `/api/executions/${e.id}/release`, undefined, admin)).status).toBe(200);
    expect(statusOf(e.id)).toBe("pending");
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("the routes refuse a principal without the admin scope on their own", () => {
  // Defense in depth: the onRequest gate already turns read and control keys away from these routes. Here a test hook
  // lets a control-scope principal past that gate, so what is checked is the route's own requireAdmin.
  it("for every state-changing trading route, and nothing changes", async () => {
    server.addHook("preHandler", async (req) => {
      if (req.headers["x-test-principal"] === "control") req.principal = { kind: "apikey", address: null, scope: "control" };
    });
    const w = await watchWallet(STRANGER);
    const failed = addExecution(w.id, "failed");
    const pending = addExecution(w.id, "pending");
    const held = addExecution(w.id, "held");
    const count = executionCount();
    const control = { "x-test-principal": "control" };
    for (const [method, url, body] of [
      ["PATCH", `/api/wallets/${w.id}`, { label: "Renamed" }],
      ["DELETE", `/api/wallets/${w.id}`, undefined],
      ["POST", `/api/executions/${failed.id}/retry`, undefined],
      ["POST", `/api/executions/${pending.id}/cancel`, undefined],
      ["POST", `/api/executions/${held.id}/release`, undefined],
      ["POST", "/api/executions/release-all", undefined],
      ["POST", "/api/executions/cancel-held", undefined],
      ["POST", "/api/trade/execute", { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: "1000", confirm: true }],
      ["POST", "/api/withdraw", { walletId: w.id, asset: NATIVE, amount: "1000", to: COLD, confirm: true }],
      ["POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: "1000" }],
    ] as const) {
      const res = await call<Err>(method, url, body, control);
      expect(res.status, `${method} ${url}`).toBe(403);
      expect(res.body.error, `${method} ${url}`).toBe("forbidden");
    }
    expect(app.store.getWallet(w.id)).toMatchObject({ label: "Watched" });
    expect([failed, pending, held].map((e) => statusOf(e.id))).toEqual(["failed", "pending", "held"]);
    expect(executionCount()).toBe(count);
    expect(app.store.listDeposits({ walletId: w.id, limit: 10, offset: 0 }).total).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("wallets", () => {
  it("are listed without their sealed keys, to any API key", async () => {
    const w = await keyedWallet();
    const res = await call<Wallet[]>("GET", "/api/wallets", undefined, await apiKey("read"));
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ id: w.id, hasKey: true, keySource: "standalone" });
    expect(Object.keys(res.body[0]!)).not.toContain("secret");
    expect(Object.keys(res.body[0]!)).not.toContain("hdIndex");
  });

  it("are renamed and paused by the owner or an admin key, not by read or control keys", async () => {
    const w = await watchWallet(COLD);
    const renamed = await call<Wallet>("PATCH", `/api/wallets/${w.id}`, { label: "Savings" });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ label: "Savings", enabled: true });

    for (const scope of ["read", "control"] as const) {
      expect((await call("PATCH", `/api/wallets/${w.id}`, { enabled: false }, await apiKey(scope))).status, scope).toBe(403);
    }
    expect(app.store.getWallet(w.id)?.enabled).toBe(true);

    const paused = await call<Wallet>("PATCH", `/api/wallets/${w.id}`, { enabled: false }, await apiKey("admin"));
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ label: "Savings", enabled: false });
    expect(app.store.getWallet(w.id)?.enabled).toBe(false);

    expect((await call<Err>("PATCH", "/api/wallets/nope", { label: "x" })).status).toBe(404);
    expect((await call<Err>("PATCH", `/api/wallets/${w.id}`, { label: "" })).status).toBe(400);
  });

  it("show the native balance always, and only the tokens with a balance that strategies, deposits or trades touched", async () => {
    const w = await keyedWallet();
    await strategy(w.id); // basket: mBTC, nothing held yet
    app.chains.mock.injectDeposit(w.address, mUSD, 250n * 10n ** 6n);
    await app.monitor.tick("mock");
    // A token that only an execution delivered (no deposit of it was scanned): found through the executions' asset_out.
    const mETH = MOCK_TOKENS[2]!.address;
    addExecution(w.id, "confirmed", { assetOut: mETH });
    app.chains.mock.injectDeposit(w.address, mETH, 5n * E18);

    const res = await call<Balance[]>("GET", `/api/wallets/${w.id}/balances`, undefined, await apiKey("read"));
    expect(res.status).toBe(200);
    expect(Object.fromEntries(res.body.map((b) => [b.symbol, b.amount]))).toEqual({
      MOCK: (1n * E18).toString(),
      mUSD: (250n * 10n ** 6n).toString(),
      mETH: (5n * E18).toString(),
    });
    expect(res.body.find((b) => b.symbol === "mUSD")).toMatchObject({ asset: mUSD, decimals: 6 });
  });

  it("a balance that can't be read fails the answer with a code and a next action: never a missing row or a zero", async () => {
    const w = await watchWallet(COLD);
    app.chains.mock.injectDeposit(w.address, mUSD, 250n * 10n ** 6n);
    await app.monitor.tick("mock");
    vi.spyOn(app.chains.mock, "getWalletBalances").mockRejectedValueOnce(
      new Error("HTTP error (429): Too Many Requests at https://rpc.example/?api-key=SECRET"),
    );
    const res = await call<Err & { nextAction: string }>("GET", `/api/wallets/${w.id}/balances`);
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "balances_unavailable", nextAction: expect.stringMatching(/Retry/) });
    expect(JSON.stringify(res.body)).not.toContain("SECRET");
    // Read again once the RPC answers: the token is there.
    const ok = await call<Balance[]>("GET", `/api/wallets/${w.id}/balances`);
    expect(ok.body.find((b) => b.asset === mUSD)).toMatchObject({ amount: (250n * 10n ** 6n).toString() });
  });

  it("lists the coin first and a token nothing vouches for (spam sent to the address) last", async () => {
    const w = await watchWallet(COLD);
    const spam = "0x5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a";
    app.chains.mock.injectDeposit(w.address, spam, 7n);
    app.chains.mock.injectDeposit(w.address, mUSD, 5n * 10n ** 6n);
    const res = await call<Balance[]>("GET", `/api/wallets/${w.id}/balances`);
    expect(res.body.map((b) => b.asset)).toEqual([NATIVE, mUSD, spam]);
  });

  it("lists every token the wallet holds, also one no strategy or deposit names, read in one go", async () => {
    const w = await watchWallet(COLD);
    app.chains.mock.injectDeposit(w.address, mUSD, 5n * 10n ** 6n); // not scanned: no deposit row names it
    const batch = vi.spyOn(app.chains.mock, "getWalletBalances");
    const res = await call<Balance[]>("GET", `/api/wallets/${w.id}/balances`);
    expect(res.body.map((b) => b.asset).sort()).toEqual([NATIVE, mUSD].sort());
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it("balances: 404 for an unknown wallet, 400 for a wallet on a chain this server doesn't run", async () => {
    expect((await call<Err>("GET", "/api/wallets/nope/balances")).status).toBe(404);
    const off = app.store.insertWallet({ id: "eth-wallet", chain: "ethereum", address: COLD, label: "Old", role: "deposit", secret: null });
    const res = await call<Err>("GET", `/api/wallets/${off.id}/balances`);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("chain_disabled");
  });
});

describe("GET /api/executions", () => {
  it("filters by status, kind and wallet, pages newest first, and never exposes params, the quote or the signed transactions", async () => {
    const a = await watchWallet(COLD, "A");
    const b = await watchWallet(STRANGER, "B");
    const held = addExecution(a.id, "held");
    const out = addExecution(a.id, "pending", { kind: "withdraw", assetOut: null, toAddress: STRANGER });
    const theirs = addExecution(b.id, "pending", { params: { slippageBps: 100 } });
    const ids = async (query: string) => {
      const res = await call<{ items: Execution[]; total: number }>("GET", `/api/executions?${query}`, undefined, await apiKey("read"));
      expect(res.status, query).toBe(200);
      for (const item of res.body.items) for (const hidden of ["params", "quote", "txs", "nextAttemptAt"]) expect(Object.keys(item)).not.toContain(hidden);
      return { ids: res.body.items.map((e) => e.id), total: res.body.total };
    };
    expect(await ids("status=held")).toEqual({ ids: [held.id], total: 1 });
    expect(await ids("kind=withdraw")).toEqual({ ids: [out.id], total: 1 });
    expect(await ids(`walletId=${b.id}`)).toEqual({ ids: [theirs.id], total: 1 });
    expect(await ids("limit=2")).toEqual({ ids: [theirs.id, out.id], total: 3 });
    expect(await ids("limit=2&offset=2")).toEqual({ ids: [held.id], total: 3 });
    expect((await call("GET", "/api/executions?status=lost")).status).toBe(400);
  });
});

describe("deposits", () => {
  it("a simulated deposit on a paused wallet is refused as not scanned, and none is recorded", async () => {
    const w = await watchWallet(COLD);
    expect((await call("PATCH", `/api/wallets/${w.id}`, { enabled: false })).status).toBe(200);
    const res = await call<Err>("POST", "/api/deposits/simulate", { walletId: w.id, asset: NATIVE, amount: "1000" });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("not_scanned");
    expect(app.store.listDeposits({ walletId: w.id, limit: 10, offset: 0 }).total).toBe(0);
  });

  it("are listed per wallet; an admin key may simulate one, a control key may not", async () => {
    const a = await watchWallet(COLD, "A");
    const b = await watchWallet(STRANGER, "B");
    expect((await call("POST", "/api/deposits/simulate", { walletId: a.id, asset: mUSD, amount: "1000000" }, await apiKey("control"))).status).toBe(403);
    const made = await call<{ id: string; walletId: string; amount: string }>(
      "POST",
      "/api/deposits/simulate",
      { walletId: a.id, asset: mUSD, amount: "1000000" },
      await apiKey("admin"),
    );
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ walletId: a.id, amount: "1000000" });

    const list = async (walletId: string) => (await call<{ items: { id: string }[]; total: number }>("GET", `/api/deposits?walletId=${walletId}`)).body;
    expect(await list(a.id)).toEqual({ items: [expect.objectContaining({ id: made.body.id })], total: 1 });
    expect(await list(b.id)).toEqual({ items: [], total: 0 });
  });
});

// ---------------------------------------------------------------------------------------------------------------------

describe("POST /api/trade/quote", () => {
  it("quotes for any API key and queues nothing; the slippage and DEX choice reach the driver", async () => {
    const w = await watchWallet(STRANGER);
    const quote = vi.spyOn(app.chains.mock, "quote");
    const body = { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: (E18 / 10n).toString(), slippageBps: 250 };
    const res = await call<QuoteView>("POST", "/api/trade/quote", body, await apiKey("read"));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ dex: "mock", amountIn: body.amountIn, liquidityUsd: 2_000_000 });
    expect(BigInt(res.body.minOut)).toBeLessThan(BigInt(res.body.expectedOut));
    expect(res.body.warnings).toEqual(["Paper mode: nothing will be sent on-chain"]);
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ slippageBps: 250, wallet: w.address, dexes: undefined }));

    expect((await call("POST", "/api/trade/quote", { ...body, dex: "mock" })).status).toBe(200);
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ dexes: ["mock"] }));
    expect(executionCount()).toBe(0);
  });

  it("warns about a price impact over 5%, thin liquidity and an unknown impact", async () => {
    const w = await watchWallet(STRANGER);
    const big = await call<QuoteView>("POST", "/api/trade/quote", { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: (400n * E18).toString() });
    expect(big.status).toBe(200);
    expect(big.body.warnings).toContainEqual(expect.stringMatching(/^Price impact \d+\.\d\d% is above the 5\.00% limit$/));

    const thin = await call<QuoteView>("POST", "/api/trade/quote", { walletId: w.id, assetIn: NATIVE, assetOut: mRUG, amountIn: "1000" });
    expect(thin.body.warnings).toContain("Thin liquidity ($900): large buys may move the price");

    const real = app.chains.mock.quote.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "quote").mockImplementationOnce(async (req) => ({ ...(await real(req)), priceImpactBps: null }));
    const unknown = await call<QuoteView>("POST", "/api/trade/quote", { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: "1000" });
    expect(unknown.body.warnings).toContain("Price impact unknown");
  });

  it("refuses an unknown wallet, a bad token address, a zero amount, a disabled chain, and a pair with no route", async () => {
    const w = await watchWallet(STRANGER);
    const q = { walletId: w.id, assetIn: NATIVE, assetOut: mBTC, amountIn: "1000" };
    const expectErr = async (body: Record<string, unknown>, status: number, error: string) => {
      const res = await call<Err>("POST", "/api/trade/quote", body);
      expect(res.status, JSON.stringify(res.body)).toBe(status);
      expect(res.body.error).toBe(error);
      return res.body;
    };
    await expectErr({ ...q, walletId: "nope" }, 404, "not_found");
    await expectErr({ ...q, assetOut: "0x1234" }, 400, "bad_asset");
    await expectErr({ ...q, amountIn: "0" }, 400, "bad_amount");
    app.store.insertWallet({ id: "eth-wallet", chain: "ethereum", address: COLD, label: "Old", role: "deposit", secret: null });
    await expectErr({ ...q, walletId: "eth-wallet" }, 400, "chain_disabled");
    vi.spyOn(app.chains.mock, "quote").mockRejectedValueOnce(new Error("no pool for this pair"));
    expect((await expectErr(q, 422, "no_quote")).message).toBe("No quote: no pool for this pair");
  });
});

describe("POST /api/trade/execute", () => {
  const trade = (walletId: string, extra: Record<string, unknown> = {}) => ({
    walletId,
    assetIn: NATIVE,
    assetOut: mBTC,
    amountIn: (E18 / 10n).toString(),
    slippageBps: 150,
    confirm: true,
    ...extra,
  });

  it("queues a pending manual buy that stays on the wallet, in the current mode, and starts the executor", async () => {
    const w = await watchWallet(STRANGER);
    // A manual buy spends only what is free on the wallet (ADR 0006): this one holds the coin, no strategy claims it.
    app.chains.mock.injectDeposit(STRANGER, NATIVE, E18);
    const res = await call<Execution>("POST", "/api/trade/execute", trade(w.id));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      kind: "manual_buy",
      status: "pending",
      mode: "paper",
      walletId: w.id,
      strategyId: null,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: (E18 / 10n).toString(),
      toAddress: null,
      deliveryPolicy: null,
    });
    expect(app.store.getExecution(res.body.id)?.params).toEqual({
      slippageBps: 150,
      dex: "auto",
      maxPriceImpactBps: 1_000,
      runMode: "paper",
      feeReserve: "126000000000000",
    });
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("is refused while the emergency stop is on, and queues nothing", async () => {
    const w = await watchWallet(STRANGER);
    app.store.updateSettings({ killSwitch: true });
    const res = await call<Err>("POST", "/api/trade/execute", trade(w.id));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("kill_switch");
    expect(executionCount()).toBe(0);
    expect(tick).not.toHaveBeenCalled();
  });

  it("pays another address only for the owner and only to an address-book entry", async () => {
    const w = await keyedWallet();
    const booked = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
    await toBook(booked);

    const admin = await apiKey("admin");
    const byKey = await call<Err>("POST", "/api/trade/execute", trade(w.id, { to: booked }), admin);
    expect(byKey.status).toBe(403);
    expect(byKey.body.error).toBe("owner_required");
    expect((await call<Err>("POST", "/api/trade/execute", trade(w.id, { to: STRANGER }))).body.error).toBe("not_in_address_book");
    expect((await call<Err>("POST", "/api/trade/execute", trade(w.id, { to: "not-an-address-at-all-1234" }))).body.error).toBe("bad_address");
    expect(executionCount()).toBe(0);

    // The book holds the lower-case form; the recipient is matched and stored in that form whatever case it was typed in.
    const paid = await call<Execution>(
      "POST",
      "/api/trade/execute",
      trade(w.id, { to: booked.toUpperCase().replace("0X", "0x"), delivery: "direct_or_forward" }),
    );
    expect(paid.status, JSON.stringify(paid.body)).toBe(200);
    expect(paid.body).toMatchObject({ toAddress: booked, deliveryPolicy: "direct_or_forward" });
    // Without a recipient an admin key may still buy to the wallet itself.
    expect((await call("POST", "/api/trade/execute", trade(w.id), admin)).status).toBe(200);
    expect(executionCount()).toBe(2);
  });

  it("needs confirm: true, a known wallet and valid tokens; read and control keys can't trade", async () => {
    const w = await watchWallet(STRANGER);
    expect((await call("POST", "/api/trade/execute", trade(w.id, { confirm: false }))).status).toBe(400);
    expect((await call<Err>("POST", "/api/trade/execute", trade("nope"))).status).toBe(404);
    expect((await call<Err>("POST", "/api/trade/execute", trade(w.id, { assetOut: "0x12" }))).body.error).toBe("bad_asset");
    for (const scope of ["read", "control"] as const) {
      expect((await call("POST", "/api/trade/execute", trade(w.id), await apiKey(scope))).status, scope).toBe(403);
    }
    expect(executionCount()).toBe(0);
  });
});

describe("POST /api/withdraw", () => {
  const withdraw = (walletId: string, to: string, extra: Record<string, unknown> = {}) => ({
    walletId,
    asset: NATIVE,
    amount: (E18 / 10n).toString(),
    to,
    confirm: true,
    ...extra,
  });

  it("is owner-only: no API key, whatever its scope, queues one that the owner may", async () => {
    const w = await keyedWallet();
    const spare = await keyedWallet("Spare", 0n);
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await call<Err>("POST", "/api/withdraw", withdraw(w.id, spare.address), await apiKey(scope));
      expect(res.status, scope).toBe(403);
      expect(res.body.error, scope).toBe("forbidden");
    }
    expect(executionCount()).toBe(0);
    expect(tick).not.toHaveBeenCalled();
    expect((await call("POST", "/api/withdraw", withdraw(w.id, spare.address))).status).toBe(200);
  });

  it("queues a pending withdrawal to an address-book entry and starts the executor", async () => {
    const w = await keyedWallet();
    await toBook(COLD);
    // A withdrawal takes only the free balance (ADR 0006): the wallet holds it, no strategy claims it.
    app.chains.mock.injectDeposit(w.address, mUSD, 10_000_000n);
    const res = await call<Execution>("POST", "/api/withdraw", withdraw(w.id, COLD, { asset: mUSD, amount: "5000000" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({
      kind: "withdraw",
      status: "pending",
      mode: "paper",
      walletId: w.id,
      assetIn: mUSD,
      assetOut: null,
      amountIn: "5000000",
      toAddress: COLD,
    });
    expect(tick).toHaveBeenCalledTimes(1);
    // Queuing a withdrawal is a normal financial event, not a warning.
    expect(app.store.listEvents({ type: "withdraw", limit: 1 })[0]).toMatchObject({
      level: "info",
      category: "financial",
      message: `Withdrawal queued from Deposits to ${COLD}`,
    });
  });

  it("the same idempotency key (a second click, a retried request) returns the first withdrawal, never a second one", async () => {
    const w = await keyedWallet();
    await toBook(COLD);
    app.chains.mock.injectDeposit(w.address, mUSD, 10_000_000n);
    const body = withdraw(w.id, COLD, { asset: mUSD, amount: "5000000", idempotencyKey: "send-123:usdt", groupId: "send-123" });
    const [a, b] = await Promise.all([call<Execution>("POST", "/api/withdraw", body), call<Execution>("POST", "/api/withdraw", body)]);
    expect(a.body.id).toBe(b.body.id);
    expect(executionCount()).toBe(1);
    expect(a.body).toMatchObject({ groupId: "send-123", phase: "CREATED", transactionSubmitted: false, fundsStatus: "NOT_SENT" });
  });

  it("the GOOGLx incident: RPC rate limits before signing don't spend attempts; the withdrawal waits for the network and then goes", async () => {
    const { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } = await import("@solana/kit");
    const w = await keyedWallet();
    await toBook(COLD);
    app.chains.mock.injectDeposit(w.address, mUSD, 10_000_000n);
    await app.monitor.tick("mock");
    const queued = (await call<Execution>("POST", "/api/withdraw", withdraw(w.id, COLD, { asset: mUSD, amount: "855400" }))).body;
    const limited = () => new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { headers: new Headers(), message: "Too Many Requests", statusCode: 429 });
    const balance = vi.spyOn(app.chains.mock, "getBalance");
    for (let i = 0; i < 6; i++) balance.mockRejectedValueOnce(limited());
    let firstWait = 0;
    for (let i = 0; i < 6; i++) {
      app.store.updateExecution(queued.id, { nextAttemptAt: 0 });
      await app.executor.drive(queued.id, 1);
      if (i === 0) firstWait = app.store.getExecution(queued.id)!.nextAttemptAt - Date.now();
    }
    // The provider named no wait: about 15 s, not the 30 s the message guesses.
    expect(firstWait).toBeGreaterThan(5_000);
    expect(firstWait).toBeLessThan(20_000);
    const waiting = publicExecutionOf(queued.id);
    expect(waiting).toMatchObject({
      status: "pending",
      attempts: 0,
      phase: "WAITING_FOR_RPC",
      errorCode: "RPC_RATE_LIMITED",
      fundsStatus: "NOT_SENT",
      txHash: null,
    });
    expect(waiting.error).toMatch(/^Waiting for the network: The RPC provider is rate limiting requests/);
    expect(waiting.error).not.toMatch(/npx|8100002/);
    // The network answers again: it goes through, once.
    app.store.updateExecution(queued.id, { nextAttemptAt: 0 });
    const done = await app.executor.drive(queued.id);
    expect(done.status).toBe("confirmed");
    expect(publicExecutionOf(queued.id)).toMatchObject({ phase: "CONFIRMED", fundsStatus: "TRANSFERRED", transactionSubmitted: true, errorCode: null });
  });

  it("reports a group of withdrawals as one operation; only a failed one can be retried, by the owner, within a day", async () => {
    const w = await keyedWallet();
    await toBook(COLD);
    app.chains.mock.injectDeposit(w.address, mUSD, 10_000n);
    const ids: string[] = [];
    for (const asset of [mUSD, NATIVE]) {
      const res = await call<Execution>(
        "POST",
        "/api/withdraw",
        withdraw(w.id, COLD, { asset, amount: "1000", idempotencyKey: `g-1:${asset}`, groupId: "group-01" }),
      );
      ids.push(res.body.id);
    }
    app.store.updateExecution(ids[0]!, { status: "confirmed", txHash: "0xabc" });
    app.store.updateExecution(ids[1]!, { status: "failed", error: "The RPC provider is rate limiting requests" });
    const group = (await call<{ total: number; transferred: number; failed: number; items: Execution[] }>("GET", "/api/withdrawals/group-01")).body;
    expect(group).toMatchObject({ total: 2, transferred: 1, failed: 1 });
    expect(group.items.map((e) => [e.phase, e.fundsStatus])).toEqual([
      ["CONFIRMED", "TRANSFERRED"],
      ["FAILED", "NOT_SENT"], // nothing was ever signed: the funds can't have moved
    ]);
    // The confirmed one can't be sent again; an agent key can't retry a withdrawal; the owner can, within a day.
    expect((await call<Err>("POST", `/api/executions/${ids[0]}/retry`)).status).toBe(409);
    expect((await call<Err>("POST", `/api/executions/${ids[1]}/retry`, undefined, await apiKey("admin"))).status).toBe(403);
    expect((await call<Execution>("POST", `/api/executions/${ids[1]}/retry`)).body).toMatchObject({ status: "pending" });
    // One that signed a transaction can't be retried before its outcome is settled: it might be on chain.
    app.store.updateExecution(ids[1]!, { status: "failed", txs: [{ label: "transfer", hash: "0xdef", signed: "0x01", state: "unknown" } as never] });
    expect((await call<Err>("POST", `/api/executions/${ids[1]}/retry`)).body).toMatchObject({ error: "signed_before" });
    app.store.updateExecution(ids[1]!, { status: "failed", txs: [] });
    app.store.db.prepare("UPDATE executions SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 25 * 3_600_000).toISOString(), ids[1]!);
    expect((await call<Err>("POST", `/api/executions/${ids[1]}/retry`)).body).toMatchObject({ error: "retry_expired" });
  });

  it("goes to another wallet of this server only when it is enabled and its key is held here", async () => {
    const w = await keyedWallet();
    const spare = await keyedWallet("Spare", 0n);
    const watched = await watchWallet(STRANGER);
    expect((await call("POST", "/api/withdraw", withdraw(w.id, spare.address))).status).toBe(200);

    // A watch-only wallet can be added without the master password: it is not "own", or a stolen session could route funds out.
    const toWatched = await call<Err>("POST", "/api/withdraw", withdraw(w.id, watched.address));
    expect(toWatched.status).toBe(400);
    expect(toWatched.body.error).toBe("not_in_address_book");

    expect((await call("PATCH", `/api/wallets/${spare.id}`, { enabled: false })).status).toBe(200);
    expect((await call<Err>("POST", "/api/withdraw", withdraw(w.id, spare.address))).body.error).toBe("not_in_address_book");
    expect(executionCount()).toBe(1);
  });

  it("refuses the wallet itself in any letter case, a stranger's address, a bad address, a bad token and an unknown wallet", async () => {
    const w = await keyedWallet();
    await toBook(COLD);
    const same = await call<Err>("POST", "/api/withdraw", withdraw(w.id, w.address.toUpperCase().replace("0X", "0x")));
    expect(same.status).toBe(400);
    expect(same.body.error).toBe("same_wallet");
    expect((await call<Err>("POST", "/api/withdraw", withdraw(w.id, STRANGER))).body.error).toBe("not_in_address_book");
    expect((await call<Err>("POST", "/api/withdraw", withdraw(w.id, "not-an-address-at-all-1234"))).body.error).toBe("bad_address");
    expect((await call<Err>("POST", "/api/withdraw", withdraw(w.id, COLD, { asset: "0x12" }))).body.error).toBe("bad_asset");
    expect((await call<Err>("POST", "/api/withdraw", withdraw("nope", COLD))).status).toBe(404);
    expect((await call("POST", "/api/withdraw", withdraw(w.id, COLD, { confirm: false }))).status).toBe(400);
    expect(executionCount()).toBe(0);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe("GET /api/wallets/:id/withdraw-estimate", () => {
  const FEE = 21_000n * 3_000_000_000n; // the simulator's fee per transaction
  const estimate = (walletId: string, query: string, headers?: Record<string, string>) =>
    call<WithdrawEstimate & Err>("GET", `/api/wallets/${walletId}/withdraw-estimate?${query}`, undefined, headers);

  it("answers the fee and the most a withdrawal can send: the coin less its fee, a token in full", async () => {
    const w = await keyedWallet();
    app.chains.mock.injectDeposit(w.address, mUSD, 5_000_000n);
    const native = await estimate(w.id, "asset=native");
    expect(native.status, JSON.stringify(native.body)).toBe(200);
    expect(native.body).toEqual({
      asset: NATIVE,
      balance: E18.toString(),
      fee: FEE.toString(),
      feeUsd: expect.any(Number),
      max: (E18 - FEE).toString(),
      reserve: FEE.toString(),
    });
    expect(native.body.feeUsd).toBeCloseTo((Number(FEE) / 1e18) * MOCK_NATIVE_PRICE_USD, 9);
    const token = await estimate(w.id, `asset=${mUSD}&to=${COLD}`);
    expect(token.body).toMatchObject({ asset: mUSD, balance: "5000000", fee: FEE.toString(), max: "5000000" });
  });

  it("answers 0 as the most when the fee takes the whole balance", async () => {
    const w = await keyedWallet("Dust", FEE);
    expect((await estimate(w.id, "asset=native")).body).toMatchObject({ balance: FEE.toString(), max: "0" });
  });

  it("is owner-only: no API key gets it, whatever its scope", async () => {
    const w = await keyedWallet();
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await estimate(w.id, "asset=native", await apiKey(scope));
      expect(res.status, scope).toBe(403);
      expect(res.body.error, scope).toBe("forbidden");
    }
  });

  it("refuses an unknown wallet, a bad token and a bad address", async () => {
    const w = await keyedWallet();
    expect((await estimate("nope", "asset=native")).status).toBe(404);
    expect((await estimate(w.id, "asset=0x12")).body.error).toBe("bad_asset");
    expect((await estimate(w.id, "asset=native&to=not-an-address-at-all-1234")).body.error).toBe("bad_address");
    expect((await estimate(w.id, "")).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------------------------------------------------

/** Signs in the first owner wallet with the setup code and returns its session cookie. */
async function ownerSession(): Promise<Record<string, string>> {
  const account = privateKeyToAccount(generatePrivateKey());
  const code = app.auth.issueSetupCode()!;
  const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: account.address });
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/verify",
    payload: {
      kind: "evm",
      address: account.address,
      message: ch.body.message,
      signature: await account.signMessage({ message: ch.body.message }),
      setupCode: code,
    },
  });
  expect(res.statusCode).toBe(200);
  return { cookie: `diversify_session=${res.cookies.find((c) => c.name === "diversify_session")!.value}` };
}

// ---------------------------------------------------------------------------------------------------------------------

describe("addresses an API key cannot bring in", () => {
  // A strategy's deposit address is where the owner sends money. An agent's key may derive or generate wallets (the vault
  // holds their keys) but must not register an address it controls: a watch-only address, an imported key it knows, or a
  // non-custodial vault with an owner of its choice.
  it("refuses watch-only and imported wallets from an admin key, and lets it derive and generate", async () => {
    await call("POST", "/api/vault/init", { password: PASSWORD });
    const agent = await apiKey("admin");
    const watch = await call<{ error: string }>("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Agent's", address: COLD }, agent);
    expect(watch.status).toBe(403);
    expect(watch.body.error).toBe("owner_required");
    const imported = await call<{ error: string }>(
      "POST",
      "/api/wallets",
      { mode: "import", chain: "mock", label: "Agent's", privateKey: `0x${"11".repeat(32)}` },
      agent,
    );
    expect(imported.status).toBe(403);
    expect(imported.body.error).toBe("owner_required");
    expect(app.store.listWallets()).toHaveLength(0);

    // Keys the vault makes stay open to the agent: a generated wallet is created, a derived one is refused only for the
    // missing recovery phrase in this test, never for the key.
    const generated = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Agent generated" }, agent);
    expect(generated.status, JSON.stringify(generated.body)).toBe(200);
    const derived = await call<{ error: string }>("POST", "/api/wallets", { mode: "derive", chain: "mock", label: "Agent derived" }, agent);
    expect(derived.body.error).toBe("no_seed");
  });

  it("still lets the owner add watch-only and imported wallets", async () => {
    await call("POST", "/api/vault/init", { password: PASSWORD });
    expect((await call("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Cold", address: COLD })).status).toBe(200);
    const imported = await call("POST", "/api/wallets", { mode: "import", chain: "mock", label: "Imported", privateKey: `0x${"11".repeat(32)}` });
    expect(imported.status, JSON.stringify(imported.body)).toBe(200);
  });

  it("keeps every non-custodial vault route owner-only, for every key scope", async () => {
    await call("POST", "/api/vault/init", { password: PASSWORD });
    for (const scope of ["read", "control", "admin"] as const) {
      const key = await apiKey(scope);
      for (const [method, url] of [
        ["POST", "/api/vaults/prepare"],
        ["GET", "/api/vaults/some-id"],
        ["POST", "/api/vaults/some-id/owner-tx"],
      ] as const) {
        const res = await call(method, url, method === "POST" ? {} : undefined, key);
        expect(res.status, `${scope} ${method} ${url}`).toBe(403);
      }
    }
    // The owner's own session reaches the routes (and gets their own answers, not the scope refusal).
    expect((await call("POST", "/api/vaults/prepare", {})).status).not.toBe(403);
  });
});

function publicExecutionOf(id: string): Execution {
  return publicExecution(app.store.getExecution(id)!);
}

describe("the event log: repeats grouped, categories", () => {
  it("twenty identical scan errors are one entry with a count and the wallets they hit; money events are never merged", async () => {
    for (let i = 0; i < 20; i++) {
      app.bus.log("warn", "monitor.scan", "Solana deposit scan: The RPC provider is rate limiting requests; checking again in 30 s.", {
        walletId: `w${i % 3}`,
        groupKey: "monitor.scan|solana|RPC_RATE_LIMITED",
      });
    }
    for (let i = 0; i < 2; i++) app.bus.log("info", "withdraw", "Withdrawal queued from Deposits to X", { executionId: `e${i}` });
    const system = (await call<{ count: number; data: { wallets: string[] }; category: string; lastTs: string | null }[]>("GET", "/api/events?category=system"))
      .body;
    const scans = system.filter((e) => e.category === "system");
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({ count: 20, lastTs: expect.any(String) });
    expect(scans[0]!.data.wallets.sort()).toEqual(["w0", "w1", "w2"]);
    const money = (await call<{ type: string }[]>("GET", "/api/events?category=financial")).body.filter((e) => e.type === "withdraw");
    expect(money).toHaveLength(2);
  });
});

describe("execution venues", () => {
  type Caps = { chains: { chain: string; venues: { id: string; executable: boolean; note: string }[] }[] };
  type Setting = { enabled: boolean; minAdvantageBps: number };
  type Venues = { venues: { jupiterOrder: Setting; uniswapApi: Setting; kyberswap: Setting } };
  const on = {
    venues: {
      jupiterOrder: { enabled: true, minAdvantageBps: 120 },
      uniswapApi: { enabled: true, minAdvantageBps: 50 },
      kyberswap: { enabled: true, minAdvantageBps: 30 },
    },
  };
  const allOff = {
    venues: {
      jupiterOrder: { enabled: false, minAdvantageBps: 50 },
      uniswapApi: { enabled: false, minAdvantageBps: 50 },
      kyberswap: { enabled: false, minAdvantageBps: 50 },
    },
  };
  const venue = (caps: Caps, chain: string, id: string) => caps.chains.find((c) => c.chain === chain)!.venues.find((v) => v.id === id)!;

  it("are off until the owner turns them on, which no API key can do", async () => {
    const before = (await call<Caps>("GET", "/api/capabilities")).body;
    expect(venue(before, "solana", "jupiter-order")).toMatchObject({ executable: false, note: expect.stringMatching(/quotes only/) });
    expect(venue(before, "ethereum", "uniswap-api")).toMatchObject({ executable: false, note: expect.stringMatching(/not connected/) });
    expect(venue(before, "bsc", "kyberswap")).toMatchObject({ executable: false, note: expect.stringMatching(/quotes only/) });
    expect(before.chains.find((c) => c.chain === "sepolia")!.venues.map((v) => v.id)).not.toContain("uniswap-api");
    expect(before.chains.find((c) => c.chain === "sepolia")!.venues.map((v) => v.id)).not.toContain("kyberswap");

    expect((await call<Err>("PATCH", "/api/settings", on, await apiKey("admin"))).body).toMatchObject({ error: "forbidden" });
    expect((await call<Venues>("GET", "/api/settings")).body.venues.jupiterOrder.enabled).toBe(false);
    expect((await call<Venues>("GET", "/api/settings")).body.venues.kyberswap.enabled).toBe(false);

    const saved = await call<Venues>("PATCH", "/api/settings", on);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.venues).toEqual(on.venues);
    const after = (await call<Caps>("GET", "/api/capabilities")).body;
    expect(venue(after, "solana", "jupiter-order")).toMatchObject({ executable: true, note: expect.stringMatching(/at least 1\.2% more than Metis/) });
    // The Uniswap route also needs its key; KyberSwap needs none.
    expect(venue(after, "ethereum", "uniswap-api")).toMatchObject({ executable: false, note: expect.stringMatching(/not connected/) });
    expect(venue(after, "ethereum", "kyberswap")).toMatchObject({
      executable: true,
      note: expect.stringMatching(/at least 0.3% more than the on-chain routes/),
    });
    await call("PATCH", "/api/settings", allOff);
  });

  it("show the Uniswap route as executable only with its key and the setting", async () => {
    (app.config as { uniswapApiKey?: string }).uniswapApiKey = "k";
    try {
      expect(venue((await call<Caps>("GET", "/api/capabilities")).body, "bsc", "uniswap-api")).toMatchObject({
        executable: false,
        note: expect.stringMatching(/quotes only/),
      });
      await call("PATCH", "/api/settings", on);
      expect(venue((await call<Caps>("GET", "/api/capabilities")).body, "bsc", "uniswap-api")).toMatchObject({
        executable: true,
        note: expect.stringMatching(/at least 0\.5% more than the on-chain routes.*UniswapX is quoted only/),
      });
    } finally {
      (app.config as { uniswapApiKey?: string }).uniswapApiKey = undefined;
      await call("PATCH", "/api/settings", allOff);
    }
  });
});

describe("transfers between the owner's wallets an agent asks for", () => {
  type Req = { id: string; status: string; groupId: string | null; toAddress: string; assets: { asset: string; amount: string }[] };
  const withdrawalsOf = (walletId: string) =>
    app.store.listExecutions({ limit: 500, offset: 0 }).items.filter((e) => e.kind === "withdraw" && e.walletId === walletId);

  it("an admin key asks, nothing moves; only the owner approves, and then it runs as one withdrawal group to that wallet", async () => {
    const from = await keyedWallet("Transit", 2n * E18);
    const to = await keyedWallet("Hold", 0n);
    const admin = await apiKey("admin");
    const asked = await call<Req>(
      "POST",
      "/api/transfer-requests",
      { fromWalletId: from.id, toWalletId: to.id, assets: [{ asset: "native", amount: (E18 / 2n).toString() }], note: "consolidate" },
      admin,
    );
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body).toMatchObject({ status: "pending", groupId: null, toAddress: to.address });
    expect(withdrawalsOf(from.id)).toHaveLength(0);

    expect((await call("POST", `/api/transfer-requests/${asked.body.id}/approve`, {}, admin)).status).toBe(403);
    expect((await call("POST", `/api/transfer-requests/${asked.body.id}/reject`, {}, admin)).status).toBe(403);

    const approved = await call<Req>("POST", `/api/transfer-requests/${asked.body.id}/approve`, {});
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body).toMatchObject({ status: "approved", groupId: `transfer-${asked.body.id}` });
    const sent = withdrawalsOf(from.id);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ toAddress: to.address, amountIn: (E18 / 2n).toString() });
    expect((await call("POST", `/api/transfer-requests/${asked.body.id}/approve`, {})).status).toBe(409);
  });

  it("refuses what isn't free, another chain's or the same wallet, and a read key may only look", async () => {
    const from = await keyedWallet("Transit", E18);
    const to = await keyedWallet("Hold", 0n);
    const admin = await apiKey("admin");
    const ask = (body: unknown, headers = admin) => call<{ error: string }>("POST", "/api/transfer-requests", body, headers);
    expect((await ask({ fromWalletId: from.id, toWalletId: to.id, assets: [{ asset: "native", amount: (2n * E18).toString() }] })).body.error).toBe("not_free");
    expect((await ask({ fromWalletId: from.id, toWalletId: from.id, assets: [{ asset: "native", amount: "1" }] })).body.error).toBe("same_wallet");
    expect((await ask({ fromWalletId: from.id, toWalletId: to.id, assets: [{ asset: "native", amount: "1" }] }, await apiKey("read"))).status).toBe(403);
    expect((await call("GET", "/api/transfer-requests", undefined, await apiKey("read"))).status).toBe(200);
  });

  it("never sends to a watch-only wallet an admin key could have added, unless its address is in the owner's address book", async () => {
    const from = await keyedWallet("Transit", E18);
    const planted = await watchWallet(`0x${"ee".repeat(20)}`, "Main (planted)");
    const res = await call<{ error: string }>(
      "POST",
      "/api/transfer-requests",
      { fromWalletId: from.id, toWalletId: planted.id, assets: [{ asset: "native", amount: "1000" }] },
      await apiKey("admin"),
    );
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_owned");
  });

  it("lapses after 30 minutes: listed as expired and no longer approvable", async () => {
    const from = await keyedWallet("Transit", E18);
    const to = await keyedWallet("Hold", 0n);
    const asked = await call<Req>("POST", "/api/transfer-requests", {
      fromWalletId: from.id,
      toWalletId: to.id,
      assets: [{ asset: "native", amount: "1000" }],
    });
    const stored = app.store.getKv<Record<string, unknown>>(`transferreq:${asked.body.id}`)!;
    app.store.setKv(`transferreq:${asked.body.id}`, { ...stored, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect((await call<Req>("GET", `/api/transfer-requests/${asked.body.id}`)).body.status).toBe("expired");
    expect((await call("POST", `/api/transfer-requests/${asked.body.id}/approve`, {})).status).toBe(409);
    expect(withdrawalsOf(from.id)).toHaveLength(0);
  });
});

describe("what a connection may do (/api/whoami)", () => {
  it("the owner may move funds; an API key of any scope never may, and a read key only reads", async () => {
    const owner = await call<{ kind: string; permissions: Record<string, boolean> }>("GET", "/api/whoami");
    expect(owner.status).toBe(200);
    expect(owner.body).toMatchObject({ kind: "owner", permissions: { transfer: true, withdraw: true, trade: true } });
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await call<{ kind: string; scope: string; permissions: Record<string, boolean> }>("GET", "/api/whoami", undefined, await apiKey(scope));
      expect(res.body).toMatchObject({ kind: "apikey", scope, permissions: { read: true, transfer: false, withdraw: false } });
      expect(res.body.permissions.control).toBe(scope !== "read");
      expect(res.body.permissions.trade).toBe(scope === "admin");
    }
  });
});

describe("provider settings entered in the panel", () => {
  type View = { items: { id: string; source: string; values: string[] }[]; restartRequired: boolean };
  it("are owner-only, shown masked, take effect at the next start; a bad URL is refused", async () => {
    expect((await call("GET", "/api/providers", undefined, await apiKey("admin"))).status).toBe(403);
    const before = (await call<View>("GET", "/api/providers")).body;
    expect(before.restartRequired).toBe(false);
    const saved = await call<View>("PUT", "/api/providers", { jupiterApiKey: "jup-secret-key-12345678" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const jup = saved.body.items.find((i) => i.id === "jupiter")!;
    expect(jup).toMatchObject({ source: "panel", values: ["••••5678"] });
    expect(JSON.stringify(saved.body)).not.toContain("jup-secret-key");
    expect(saved.body.restartRequired).toBe(false); // the Jupiter key applies at once
    expect(app.config.jupiterApiKey).toBe("jup-secret-key-12345678");
    expect((await call<View>("PUT", "/api/providers", { pythApiKey: "pyth-secret-key-87654321" })).body.restartRequired).toBe(true);
    // RPC endpoints go to the owner's data sources and apply at once.
    const rpc = await call<View>("PUT", "/api/providers", { rpc: { mock: ["https://rpc.example/key-in-path"] } });
    expect(rpc.status).toBe(400); // the simulator chain takes no RPC
    expect((await call<Err>("PUT", "/api/providers", { rpc: { solana: ["ftp://nope.example"] } })).body).toMatchObject({ error: "bad_url" });
    expect(JSON.stringify(app.store.listEvents({ limit: 20 }))).not.toContain("jup-secret-key");
  });

  it("include the Uniswap Trading API key: masked, and checked with one small quote", async () => {
    const saved = await call<View>("PUT", "/api/providers", { uniswapApiKey: "uni-secret-key-87654321" });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.items.find((i) => i.id === "uniswap")).toMatchObject({ source: "panel", values: ["••••4321"] });
    expect(JSON.stringify(saved.body)).not.toContain("uni-secret-key");
    const seen: { url: string; key: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, key: new Headers(init.headers).get("x-api-key") });
      return new Response("{}", { status: 401 });
    });
    const tested = await call<{ ok: boolean; results: { message: string }[] }>("POST", "/api/providers/test", { id: "uniswap" });
    vi.unstubAllGlobals();
    expect(seen).toEqual([{ url: "https://trade-api.gateway.uniswap.org/v1/quote", key: "uni-secret-key-87654321" }]);
    expect(tested.body).toMatchObject({ ok: false, results: [{ message: "HTTP 401 (the key is refused)" }] });
    await call("PUT", "/api/providers", { uniswapApiKey: null });
    expect((await call<Err>("POST", "/api/providers/test", { id: "uniswap" })).body).toMatchObject({ error: "not_set" });
  });

  type Item = { id: string; source: string; values: string[]; applies: string; unlocks?: { role: string; chains: string[] }; venue?: string };
  it("take any key by its provider id, and say how each applies and what it serves", async () => {
    const keys = (await call<{ items: Item[] }>("GET", "/api/providers")).body.items.filter((i) => !i.id.startsWith("rpc:"));
    expect(keys.map((i) => i.id)).toEqual(["jupiter", "uniswap", "kyber", "relay", "pyth", "coingecko"]);
    const byId = Object.fromEntries(keys.map((i) => [i.id, i]));
    expect(byId.pyth).toMatchObject({ applies: "restart" });
    // Kyber answers without a key, so its venue does not wait for one; the shared client reads a new key at the next start.
    expect(byId.kyber).toMatchObject({ applies: "restart", unlocks: { role: "swaps", chains: ["ethereum", "bsc"] } });
    expect(byId.kyber).not.toHaveProperty("venue");
    expect(byId.relay).toMatchObject({ source: "none", applies: "now", unlocks: { role: "transfers", chains: ["ethereum", "bsc", "solana"] } });
    expect(byId.jupiter).toMatchObject({ applies: "now", unlocks: { role: "swaps", chains: ["solana"] } });
    expect(byId.uniswap).toMatchObject({ applies: "now", venue: "uniswapApi" });
    expect(byId.jupiter).not.toHaveProperty("venue");

    const saved = await call<{ items: Item[]; restartRequired: boolean }>("PUT", "/api/providers", { keys: { relay: "relay-secret-key-0042" } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.items.find((i) => i.id === "relay")).toMatchObject({ source: "panel", values: ["••••0042"] });
    expect(JSON.stringify(saved.body)).not.toContain("relay-secret-key");
    expect(saved.body.restartRequired).toBe(false); // the Relay client takes the key at once
    expect(app.config.relayApiKey).toBe("relay-secret-key-0042");
    expect(providerSettings(app.store)).toMatchObject({ relayApiKey: "relay-secret-key-0042" });
    expect(JSON.stringify(app.store.listEvents({ limit: 20 }))).not.toContain("relay-secret-key");

    // The running client sends it: no rebuild of the adapters or the funder is needed.
    const seen: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get("x-api-key"));
      return new Response(JSON.stringify({ status: "waiting" }), { status: 200 });
    });
    await app.relay.status(`0x${"ab".repeat(32)}`);
    expect(seen).toEqual(["relay-secret-key-0042"]);

    // Removing it takes it back at once; the old field names still work beside `keys`.
    await call("PUT", "/api/providers", { keys: { relay: null } });
    await app.relay.status(`0x${"cd".repeat(32)}`);
    vi.unstubAllGlobals();
    expect(seen[1]).toBeNull();
    expect(app.config.relayApiKey).toBeUndefined();
    const both = await call<{ items: Item[] }>("PUT", "/api/providers", { keys: { jupiter: "jup-by-id-key-9999" }, uniswapApiKey: "uni-by-field-key-1111" });
    expect(both.body.items.find((i) => i.id === "jupiter")).toMatchObject({ source: "panel", values: ["••••9999"] });
    expect(both.body.items.find((i) => i.id === "uniswap")).toMatchObject({ source: "panel", values: ["••••1111"] });
    await call("PUT", "/api/providers", { keys: { jupiter: null, uniswap: null } });
  });

  it("refuse a provider id it does not know, before anything is saved", async () => {
    const before = JSON.stringify(providerSettings(app.store));
    const res = await call<Err>("PUT", "/api/providers", { keys: { relay: "relay-secret-key-0042", bing: "k" } });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "bad_provider" });
    expect(JSON.stringify(providerSettings(app.store))).toBe(before);
    expect((await call<Err>("POST", "/api/providers/test", { id: "bing", value: "k" })).body).toMatchObject({ error: "bad_provider" });
  });

  it("check the Relay key with one small /quote/v3 request, and never echo it", async () => {
    const key = "relay-secret-key-7777";
    const seen: { url: string; method: string | undefined; key: string | null; body: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      seen.push({ url, method: init.method, key: new Headers(init.headers).get("x-api-key"), body: String(init.body) });
      return new Response(JSON.stringify({ message: "Unauthorized", errorCode: "UNAUTHORIZED_QUOTE" }), { status: 401 });
    });
    const tested = await call<{ ok: boolean; results: { target: string; message: string }[] }>("POST", "/api/providers/test", { id: "relay", value: key });
    vi.unstubAllGlobals();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ url: "https://api.relay.link/quote/v3", method: "POST", key });
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ tradeType: "EXACT_INPUT", originChainId: 1, destinationChainId: 792703809, amount: "10000000" });
    expect(seen[0]!.body).not.toContain(key);
    expect(tested.body).toMatchObject({ ok: false, results: [{ target: "api.relay.link", message: "HTTP 401 (the key is refused)" }] });
    expect(JSON.stringify(tested.body)).not.toContain(key);
    expect((await call<Err>("POST", "/api/providers/test", { id: "relay" })).body).toMatchObject({ error: "not_set" });
  });

  it("call a Relay key working only when the engine can read the quote it gets", async () => {
    const answer = v3Fixture("ethereum-usdc-to-solana-usdc-10").response as object;
    const test = async (json: unknown) => {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify(json), { status: 200 }));
      const res = await call<{ ok: boolean; results: { message: string }[] }>("POST", "/api/providers/test", { id: "relay", value: "k-1234567890" });
      vi.unstubAllGlobals();
      return res.body;
    };
    expect(await test(answer)).toMatchObject({ ok: true, results: [{ message: "OK" }] });
    for (const odd of [{ ...answer, steps: undefined }, {}, null])
      expect(await test(odd)).toMatchObject({ ok: false, results: [{ message: expect.stringMatching(/can't read Relay's answer/) }] });
  });
});
