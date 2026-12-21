import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NATIVE,
  type ApiKeyScope,
  type ConvertPreview,
  type ConvertResult,
  type SendPreview,
  type SendResult,
  type Settings,
  type Strategy,
  type Wallet,
  type Whoami,
} from "@diversify/shared";
import { apiKeyAllowed, buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { keySendLimit, keySendOf } from "../src/engine/key-sends.ts";

// ADR 0009: a `full` API key sends a wallet's free balance to the owner's wallets or the address book, previewed first, within the
// owner's daily cap; everything else that decides where money goes stays the owner's.

const E18 = 10n ** 18n;
const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const STRANGER = "0x2222222222222222222222222222222222222222";
const BURN = "0x000000000000000000000000000000000000dEaD";
const USD = (n: number) => BigInt(Math.round(n * 1_000_000));
type Err = { error: string; message: string; nextAction?: string };
type Headers = Record<string, string>;

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;
let s: Strategy;
let full: Headers;

async function call<T = Err>(method: string, url: string, body?: unknown, headers: Headers = {}) {
  const res = await server.inject({ method: method as "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: (res.body ? res.json() : null) as T };
}

function addKey(scope: ApiKeyScope, name = `${scope} agent`): Headers {
  const secret = `test-${name}`;
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`k-${name}`, name, scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
}

const toCold = { kind: "address", address: COLD };
const request = (usd: number | "max", extra: Record<string, unknown> = {}) => ({
  walletId: w.id,
  asset: mUSD,
  amount: usd === "max" ? "max" : USD(usd).toString(),
  to: toCold,
  ...extra,
});
const preview = (body: unknown, headers = full) => call<SendPreview & Err>("POST", "/api/send/preview", body, headers);
const execute = (body: unknown, headers = full) => call<SendResult & Err>("POST", "/api/send/execute", body, headers);
let n = 0;
async function planned(usd: number | "max", extra: Record<string, unknown> = {}, headers = full) {
  const p = await preview(request(usd, extra), headers);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  expect(p.body.ready, JSON.stringify(p.body.blockers)).toBe(true);
  return { ...p.body.confirmation!, idempotencyKey: `intent-${++n}-abcdefgh`, confirm: true };
}
const withdrawals = () => app.store.listExecutions({ kind: "withdraw", limit: 100, offset: 0 }).items;
const events = (type: string) => app.store.listEvents({ type, limit: 100 });

/** A wallet with 1,000 mUSD, 400 of it credited to a strategy: 600 are free. */
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-key-sends-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  w = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Deposits" })).body;
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "Basket", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  s = (
    await call<Strategy>("POST", "/api/strategies", {
      name: "Stack",
      enabled: false,
      walletId: w.id,
      percentBps: 10_000,
      triggerAssets: [mUSD],
      allocation: { mode: "basket", basketId: basket.body.id },
    })
  ).body;
  app.chains.mock.injectDeposit(w.address, mUSD, USD(1_000));
  app.store.addCredit({ id: "c-1", strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(400).toString() });
  await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD });
  full = addKey("full");
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const SCOPES: ApiKeyScope[] = ["read", "control", "admin", "full"];

describe("who may do what", () => {
  /** Every route that decides where money goes or who gets in: no key, whatever its scope. */
  const OWNER_ONLY: [string, string][] = [
    ["POST", "/api/withdraw"],
    ["POST", "/api/wallets/x/withdraw-estimate"],
    ["POST", "/api/wallets/x/close-token-accounts"],
    ["DELETE", "/api/wallets/x"],
    ["POST", "/api/address-book"],
    ["DELETE", "/api/address-book/x"],
    ["GET", "/api/api-keys"],
    ["POST", "/api/api-keys"],
    ["DELETE", "/api/api-keys/x"],
    ["POST", "/api/vault/init"],
    ["POST", "/api/vault/unlock"],
    ["POST", "/api/vaults"],
    ["PUT", "/api/primary-wallets/mock"],
    ["POST", "/api/transfer-requests/x/approve"],
    ["GET", "/api/providers"],
    ["PATCH", "/api/providers"],
    ["POST", "/api/auth/link/challenge"],
    ["DELETE", "/api/auth/admins/x"],
    ["POST", "/api/settings/trading-mode"],
    ["PATCH", "/api/settings/key-sends"],
    ["PATCH", "/api/settings/cross-chain"],
    ["PATCH", "/api/settings/sources"],
    ["POST", "/api/crosschain/bridges"],
    ["POST", "/api/crosschain/bridges/x/approve"],
    ["POST", "/api/diagnostics/reconciliation/repair"],
  ];
  const FULL_ONLY: [string, string][] = [
    ["POST", "/api/send/preview"],
    ["POST", "/api/send/execute"],
    ["POST", "/api/convert/execute"],
  ];

  it("refuses every owner-only route to every scope, and the sending routes to all but full", () => {
    for (const scope of SCOPES) {
      for (const [method, url] of OWNER_ONLY) expect(apiKeyAllowed(scope, method, url), `${scope} ${method} ${url}`).toBe(false);
      for (const [method, url] of FULL_ONLY) expect(apiKeyAllowed(scope, method, url), `${scope} ${method} ${url}`).toBe(scope === "full");
    }
    for (const [method, url] of [
      ["PATCH", "/api/settings"],
      ["POST", "/api/strategies"],
      ["POST", "/api/trade/execute"],
    ] as const) {
      expect(SCOPES.filter((scope) => apiKeyAllowed(scope, method, url))).toEqual(["admin", "full"]);
    }
  });

  it("answers 403 on the wire, however the path is written", async () => {
    const keys = Object.fromEntries(SCOPES.map((scope) => [scope, scope === "full" ? full : addKey(scope)])) as Record<ApiKeyScope, Headers>;
    const tricks = (url: string) => [
      url,
      `${url}?a=/api/overview`,
      url.replace("/api/", "/%61pi/"),
      url.replace(/[a-z](?=[^/]*$)/, (c) => `%${c.charCodeAt(0).toString(16)}`),
    ];
    for (const scope of SCOPES) {
      for (const [method, url] of OWNER_ONLY) {
        for (const variant of tricks(url)) {
          expect((await call(method, variant, {}, keys[scope])).status, `${scope} ${method} ${variant}`).toBe(403);
        }
      }
      if (scope === "full") continue;
      for (const [method, url] of FULL_ONLY) {
        for (const variant of tricks(url)) expect((await call(method, variant, {}, keys[scope])).status, `${scope} ${variant}`).toBe(403);
      }
    }
    // Written in ways the router doesn't know: never answered with success.
    for (const url of ["/api//withdraw", "/api/send/../withdraw", "/api/withdraw/", "/API/withdraw", "/api/send/execute/../../withdraw", "/api/withdraw;x"]) {
      expect((await call("POST", url, {}, full)).status, url).toBeGreaterThanOrEqual(400);
    }
    expect(withdrawals()).toEqual([]);
  });

  it("leaves the general settings patch, the kill switch and a paid-out buy's recipient as they were", async () => {
    await call("PATCH", "/api/settings", { keySends: { dailyUsd: 1_000_000 }, maxDepositAgeSec: 600 }, full);
    expect(app.store.getSettings()).toMatchObject({ keySends: { dailyUsd: 500 }, maxDepositAgeSec: 600 });
    await call("POST", "/api/settings/kill-switch", { on: true, reason: "test" }, full);
    expect((await call("POST", "/api/settings/kill-switch", { on: false, reason: "test" }, full)).status).toBe(403);
    expect(app.store.getSettings().killSwitch).toBe(true);
    await call("POST", "/api/settings/kill-switch", { on: false, reason: "test" });
    const buy = { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: USD(1).toString(), slippageBps: 100, dex: "auto", confirm: true, to: COLD };
    expect((await call("POST", "/api/trade/execute", buy, full)).status).toBe(403);
  });

  it("the send dialog of the owner is not this route: a session is refused here", async () => {
    expect((await call("POST", "/api/send/preview", request(1))).status).toBe(403);
  });

  it("tells a key what it may do, and only a full one that it may send", async () => {
    for (const scope of SCOPES) {
      const me = (await call<Whoami>("GET", "/api/whoami", undefined, scope === "full" ? full : addKey(scope))).body;
      expect(me.scope).toBe(scope);
      expect(me.permissions).toMatchObject({
        manageStrategies: scope === "admin" || scope === "full",
        trade: scope === "admin" || scope === "full",
        transfer: false,
        withdraw: false,
        send: scope === "full",
      });
      expect(me.sendLimit).toEqual(scope === "full" ? { dailyUsd: 500, usedUsd: 0, remainingUsd: 500 } : null);
    }
  });

  it("the owner sets the daily limit, with an audit row", async () => {
    const res = await call<Settings>("PATCH", "/api/settings/key-sends", { dailyUsd: 50 });
    expect(res.status).toBe(200);
    expect(res.body.keySends).toEqual({ dailyUsd: 50 });
    expect(events("settings.audit")[0]!.data).toMatchObject({ before: { dailyUsd: 500 }, after: { dailyUsd: 50 } });
    expect((await call("PATCH", "/api/settings/key-sends", { dailyUsd: -1 })).status).toBe(400);
  });

  it("raising the limit needs the master password; lowering it doesn't", async () => {
    const set = (body: object) => call<Settings & Err>("PATCH", "/api/settings/key-sends", body);
    const limit = () => app.store.getSettings().keySends;
    expect(await set({ dailyUsd: 501 })).toMatchObject({ status: 400, body: { error: "password_required" } });
    expect(await set({ dailyUsd: 501, password: "not the password" })).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(limit()).toEqual({ dailyUsd: 500 });
    expect(events("settings.audit")[0]!.message).toMatch(/refused: wrong master password/);
    expect((await set({ dailyUsd: 0 })).status).toBe(200);
    const raised = await set({ dailyUsd: 900, password: PASSWORD });
    expect(raised.status).toBe(200);
    // The password is checked, never stored or answered.
    expect(limit()).toEqual({ dailyUsd: 900 });
    expect(JSON.stringify([raised.body, app.store.listEvents({ limit: 100 })])).not.toContain(PASSWORD);
  });

  it("creating a full key needs the master password and leaves an audit row; narrower ones don't", async () => {
    const create = (body: object) => call<{ id: string } & Err>("POST", "/api/api-keys", { name: "agent", ...body });
    const fullKeys = () => app.store.db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE scope = 'full' AND name = 'agent'").get();
    expect(await create({ scope: "full" })).toMatchObject({ status: 400, body: { error: "password_required" } });
    expect(await create({ scope: "full", password: "not the password" })).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(fullKeys()).toEqual({ n: 0 });
    expect(events("settings.audit")[0]!.message).toMatch(/refused: wrong master password/);
    const made = await create({ scope: "full", password: PASSWORD });
    expect(made.status).toBe(200);
    expect(events("settings.audit")[0]!.data).toMatchObject({ keyId: made.body.id, scope: "full" });
    expect(JSON.stringify(app.store.listEvents({ limit: 100 }))).not.toContain(PASSWORD);
    expect((await create({ scope: "admin" })).status).toBe(200);
  });

  it("password guesses are limited to five a minute, on the key and on the limit", async () => {
    const guess = async (method: string, url: string, body: object) => {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await call(method, url, { ...body, password: `guess ${i}` })).status);
      return codes;
    };
    expect(await guess("POST", "/api/api-keys", { name: "agent", scope: "full" })).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await guess("PATCH", "/api/settings/key-sends", { dailyUsd: 501 })).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("without a master password yet, a full key can't be created", async () => {
    const empty = mkdtempSync(join(tmpdir(), "diversify-key-sends-"));
    const other = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: empty, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
    const its = await buildServer(other);
    try {
      const res = await its.inject({ method: "POST", url: "/api/api-keys", payload: { name: "agent", scope: "full", password: PASSWORD } });
      expect([res.statusCode, res.json().error]).toEqual([409, "not_initialized"]);
    } finally {
      await its.close();
      other.stop();
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("the preview", () => {
  it("says what would be sent, to whom, the fee, what stays free and the limit, and moves nothing", async () => {
    const res = await preview(request(100));
    expect(res.body).toMatchObject({
      ready: true,
      blockers: [],
      symbol: "mUSD",
      decimals: 6,
      amount: USD(100).toString(),
      amountUsd: 100,
      recipient: { kind: "address_book", address: COLD, label: "Cold", walletId: null },
      free: USD(600).toString(),
      freeAfter: USD(500).toString(),
      limit: { dailyUsd: 500, usedUsd: 0, remainingUsd: 500 },
    });
    expect(BigInt(res.body.feeNative)).toBeGreaterThan(0n);
    expect(withdrawals()).toEqual([]);
  });

  it("refuses an address the owner has not allowed, a burn address and the wallet itself", async () => {
    for (const address of [STRANGER, BURN, w.address]) {
      const res = await preview(request(1, { to: { kind: "address", address } }));
      expect(res.status, address).toBe(address === STRANGER ? 403 : 400);
      expect(res.body.error).toBe(address === STRANGER ? "not_in_address_book" : address === BURN ? "blocked_address" : "same_wallet");
    }
  });

  it("moves nothing out of a non-custodial vault, and into one only when the owner put it in the address book", async () => {
    const address = "0x3333333333333333333333333333333333333333";
    const secret = app.store.getWallet(w.id)!.secret;
    const vault = app.store.insertWallet({ id: "vault-1", chain: "mock", address, label: "Vault", role: "deposit", secret, keySource: "contract" });
    expect((await preview(request(1, { walletId: vault.id }))).body.error).toBe("owner_required");
    expect((await preview(request(1, { to: { kind: "wallet", walletId: vault.id } }))).body.error).toBe("not_in_address_book");
    await call("POST", "/api/address-book", { chain: "mock", address, label: "My vault", password: PASSWORD });
    expect((await preview(request(1, { to: { kind: "address", address } }))).body).toMatchObject({ ready: true, recipient: { kind: "address_book" } });
  });

  it("blocks more than is free: a strategy's money is not a key's to send", async () => {
    app.store.updateSettings({ keySends: { dailyUsd: 10_000 } });
    const res = await preview(request(601));
    expect(res.body).toMatchObject({ ready: false, confirmation: null, blockers: [{ code: "committed_funds" }] });
    expect((await preview(request("max"))).body.amount).toBe(USD(600).toString());
  });

  it("blocks over the limit, without a price, and under the emergency stop", async () => {
    expect((await preview(request(501))).body.blockers.map((b) => b.code)).toEqual(["send_limit"]);
    vi.spyOn(app.prices, "valueUsd").mockResolvedValue(null);
    expect((await preview(request(1))).body.blockers.map((b) => b.code)).toEqual(["price_unknown"]);
    vi.mocked(app.prices.valueUsd).mockRestore();
    app.store.updateSettings({ killSwitch: true });
    expect((await preview(request(1))).body).toMatchObject({ ready: false, blockers: [{ code: "kill_switch" }] });
  });

  it("warns when a strategy on the recipient wallet would spend what arrives", async () => {
    const other = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Second" })).body;
    await call("PATCH", `/api/strategies/${s.id}`, { enabled: true });
    const from = await preview({ walletId: other.id, asset: NATIVE, amount: "0", to: { kind: "wallet", walletId: w.id } });
    expect(from.body.recipient).toMatchObject({ kind: "own_wallet", walletId: w.id });
    const back = await preview({ walletId: other.id, asset: mUSD, amount: "0", to: { kind: "wallet", walletId: w.id } });
    expect(back.body.warnings.join()).toContain("Stack");
  });
});

describe("execute", () => {
  it("queues one withdrawal within the cap, with an audit row, and the engine sends it", async () => {
    const res = await execute(await planned(100));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ repeated: false, execution: { kind: "withdraw", amountIn: USD(100).toString(), toAddress: COLD } });
    expect(res.body.limit.usedUsd).toBeGreaterThan(100);
    const [e] = events("withdraw.apikey");
    expect(e).toMatchObject({
      level: "warn",
      data: { keyId: "k-full agent", recipient: "Cold", executionIds: [res.body.execution.id], groupId: res.body.groupId },
    });
    await app.executor.drive(res.body.execution.id);
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(USD(100));
    expect((await call<{ transferred: number }>("GET", `/api/withdrawals/${res.body.groupId}`, undefined, full)).body.transferred).toBe(1);
    expect(app.store.openCredits(s.id).reduce((a, c) => a + BigInt(c.amount), 0n)).toBe(USD(400));
  });

  it("a changed amount, asset, recipient, wallet, fee ceiling or expiry is not what was previewed", async () => {
    const plan = await planned(10);
    const second = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Second" })).body;
    for (const change of [
      { amount: USD(11).toString() },
      { asset: NATIVE },
      { recipient: second.address },
      { recipient: STRANGER },
      { walletId: second.id },
      { maxFeeNative: "999999999999999999" },
      { mode: "live" },
      { expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
      { planHash: "0".repeat(64) },
    ]) {
      const res = await execute({ ...plan, ...change });
      expect(res.status, JSON.stringify(change)).toBe(409);
      expect(res.body.error).toBe("plan_mismatch");
    }
    expect(withdrawals()).toEqual([]);
  });

  it("another key can't execute this one's preview", async () => {
    const res = await execute(await planned(10), addKey("full", "second"));
    expect(res.body.error).toBe("plan_mismatch");
  });

  it("an expired preview is refused, unless it is a repeat of a send that was made", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const plan = await planned(10);
    const first = await execute(plan);
    const late = await planned(10);
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect((await execute(late)).body.error).toBe("plan_expired");
    expect((await execute(plan)).body).toMatchObject({ repeated: true, execution: { id: first.body.execution.id } });
    expect(withdrawals()).toHaveLength(1);
  });

  it("the same request again returns the first send, also side by side; the key can't be reused for another", async () => {
    const plan = await planned(10);
    const both = await Promise.all([execute(plan), execute(plan), execute(plan)]);
    expect(both.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(new Set(both.map((r) => r.body.execution.id)).size).toBe(1);
    expect(both.filter((r) => !r.body.repeated)).toHaveLength(1);
    const other = await planned(20);
    const reused = await execute({ ...other, idempotencyKey: plan.idempotencyKey });
    expect(reused).toMatchObject({ status: 409, body: { error: "idempotency_conflict" } });
    expect(withdrawals()).toHaveLength(1);
    expect(events("withdraw.apikey")).toHaveLength(1);
  });

  it("parallel sends from two wallets by two keys can't pass the cap together", async () => {
    const second = (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Second" })).body;
    app.chains.mock.injectDeposit(second.address, NATIVE, E18);
    app.chains.mock.injectDeposit(second.address, mUSD, USD(1_000));
    const other = addKey("full", "second");
    const plans = await Promise.all([planned(300), planned(300, { walletId: second.id }, other)]);
    const res = await Promise.all([execute(plans[0]), execute(plans[1], other)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.body.error).toBe("send_limit");
    expect(withdrawals()).toHaveLength(1);
    expect(keySendLimit(app.store, "paper").usedUsd).toBeLessThanOrEqual(500);
  });

  it("parallel sends from one wallet can't take more than is free", async () => {
    app.store.updateSettings({ keySends: { dailyUsd: 10_000 } });
    const plans = [await planned(400), await planned(400)];
    const res = await Promise.all(plans.map((p) => execute(p)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(res.find((r) => r.status === 409)!.body.error).toBe("committed_funds");
  });

  it("the cap rolls: a send counts for 24 hours, one that failed unsigned does not", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = await execute(await planned(400));
    expect((await preview(request(150))).body.blockers.map((b) => b.code)).toEqual(["send_limit"]);
    app.store.transitionExecution(first.body.execution.id, ["pending"], { status: "failed", error: "no gas" });
    expect((await preview(request(150))).body.ready).toBe(true);
    app.store.transitionExecution(first.body.execution.id, ["failed"], { status: "pending" });
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect(keySendLimit(app.store, "paper").usedUsd).toBe(0);
  });

  it("a limit of 0 stops keys from sending", async () => {
    app.store.updateSettings({ keySends: { dailyUsd: 0 } });
    expect((await preview(request(1))).body).toMatchObject({ ready: false, blockers: [{ code: "send_limit" }] });
  });

  it("a recipient taken out of the address book since the preview is refused", async () => {
    const plan = await planned(10);
    const [entry] = (await call<{ id: string }[]>("GET", "/api/address-book")).body;
    await call("DELETE", `/api/address-book/${entry!.id}`);
    expect(await execute(plan)).toMatchObject({ status: 403, body: { error: "not_in_address_book" } });
    expect(withdrawals()).toEqual([]);
  });

  it("the emergency stop holds a key's queued send, not the owner's", async () => {
    const plan = await planned(10);
    const sent = await execute(plan);
    const own = await call<{ id: string }>("POST", "/api/withdraw", { walletId: w.id, asset: mUSD, amount: USD(5).toString(), to: COLD, confirm: true });
    expect(own.status).toBe(200);
    app.store.updateSettings({ killSwitch: true });
    await app.executor.drive(sent.body.execution.id);
    await app.executor.drive(own.body.id);
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(USD(5));
    expect((await execute(plan)).body.repeated).toBe(true);
    app.store.updateSettings({ killSwitch: false });
    await app.executor.drive(sent.body.execution.id);
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(USD(15));
  });

  it("live needs an acknowledgement; one confirmed in paper stays paper when live is switched on", async () => {
    const paper = await execute(await planned(10));
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    expect(app.store.getExecution(paper.body.execution.id)!.params.runMode).toBe("paper");
    const plan = await planned(10);
    expect((await execute(plan)).body.error).toBe("live_not_acknowledged");
    expect((await execute({ ...plan, acknowledgeLive: true })).body.execution.mode).toBe("live");
  });

  it("only the owner retries a key's failed send", async () => {
    const res = await execute(await planned(10));
    app.store.transitionExecution(res.body.execution.id, ["pending"], { status: "failed", error: "x" });
    expect((await call("POST", `/api/executions/${res.body.execution.id}/retry`, undefined, full)).status).toBe(403);
  });
});

describe("converting and sending", () => {
  const body = (usd: number, to: unknown = toCold) => ({ walletId: w.id, asset: mBTC, to, inputs: [{ asset: mUSD, amount: USD(usd).toString() }] });
  async function plannedConvert(usd: number, to?: unknown) {
    const p = await call<ConvertPreview>("POST", "/api/convert/preview", body(usd, to), full);
    expect(p.body.ready, JSON.stringify(p.body)).toBe(true);
    return { ...p.body.confirmation!, groupId: `convert-${++n}-abcdef`, confirm: true };
  }
  const run = (b: unknown, headers = full) => call<ConvertResult & Err>("POST", "/api/convert/execute", b, headers);

  it("counts toward the cap, is audited, repeats safely and refuses another request under the same id", async () => {
    const plan = await plannedConvert(100);
    const res = await run(plan);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.repeated).toBe(false);
    expect((await run(plan)).body).toMatchObject({ repeated: true, groupId: res.body.groupId });
    expect(keySendLimit(app.store, "paper").usedUsd).toBeGreaterThan(100);
    expect(events("withdraw.apikey")).toHaveLength(1);
    expect(keySendOf(app.store.getExecution(res.body.legs[0]!.execution.id)!)?.keyId).toBe("k-full agent");
    const other = await plannedConvert(50);
    expect((await run({ ...other, groupId: plan.groupId })).body.error).toBe("idempotency_conflict");
    expect((await call("GET", `/api/convert/${res.body.groupId}`, undefined, full)).status).toBe(200);
  });

  it("refuses an unknown recipient at both steps, the owner's password path, and over the cap", async () => {
    const stranger = await call<ConvertPreview>("POST", "/api/convert/preview", body(50, { kind: "address", address: STRANGER }), full);
    expect(stranger.body).toMatchObject({ ready: false, confirmation: null });
    expect(stranger.body.blockers.map((b) => b.code)).toContain("not_in_address_book");
    // Previewed by the owner's session, so there is a valid hash: the key still can't use it.
    const own = await call<ConvertPreview>("POST", "/api/convert/preview", body(50, { kind: "address", address: STRANGER }));
    const plan = { ...own.body.confirmation!, groupId: "stolen-plan-1", confirm: true };
    expect((await run(plan)).body.error).toBe("not_in_address_book");
    expect((await run({ ...plan, confirmNewAddress: { password: PASSWORD, saveAs: "x" } })).status).toBe(403);
    const big = await call<ConvertPreview>("POST", "/api/convert/preview", body(550));
    expect((await run({ ...big.body.confirmation!, groupId: "over-the-cap-1", confirm: true })).body.error).toBe("send_limit");
    expect(app.store.listExecutions({ limit: 10, offset: 0 }).items).toEqual([]);
  });

  it("staying on the wallet is not a send: outside the cap", async () => {
    app.store.updateSettings({ keySends: { dailyUsd: 0 } });
    const res = await run(await plannedConvert(100, { kind: "self" }));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(events("withdraw.apikey")).toEqual([]);
  });

  it("only the owner retries a buy that pays another address", async () => {
    const res = await run(await plannedConvert(50));
    const id = res.body.legs[0]!.execution.id;
    app.store.transitionExecution(id, ["pending"], { status: "failed", error: "x" });
    for (const headers of [full, addKey("admin")]) expect((await call("POST", `/api/executions/${id}/retry`, undefined, headers)).status).toBe(403);
    expect((await call("POST", `/api/executions/${id}/retry`)).status).toBe(200);
  });
});
