import "./cheap-kdf.ts";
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
import { isOwnersSend } from "../src/engine/wallet-work.ts";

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

const addKeyHeaders = (name: string): Headers => ({ authorization: `Bearer test-${name}` });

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
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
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
    ["POST", "/api/withdraw/group"],
    ["POST", "/api/withdraw/group/estimate"],
    ["GET", "/api/withdraw/group/x"],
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
    expect(events("auth.refused")[0]!.message).toMatch(/^Refused to .*: wrong master password$/);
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
    expect(events("auth.refused")[0]!.message).toMatch(/^Refused to .*: wrong master password$/);
    const made = await create({ scope: "full", password: PASSWORD });
    expect(made.status).toBe(200);
    expect(events("settings.audit")[0]!.data).toMatchObject({ keyId: made.body.id, scope: "full" });
    expect(JSON.stringify(app.store.listEvents({ limit: 100 }))).not.toContain(PASSWORD);
    expect((await create({ scope: "admin" })).status).toBe(200);
  });

  it("wrong passwords are counted together, on the key and on the limit; lowering the limit and narrower keys go on", async () => {
    const guess = async (method: string, url: string, body: object) => {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await call(method, url, { ...body, password: `guess ${i}` })).status);
      return codes;
    };
    expect(await guess("POST", "/api/api-keys", { name: "agent", scope: "full" })).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await guess("PATCH", "/api/settings/key-sends", { dailyUsd: 501 })).toEqual([429, 429, 429, 429, 429, 429]);
    expect((await call("PATCH", "/api/settings/key-sends", { dailyUsd: 1 })).status).toBe(200);
    expect((await call("POST", "/api/api-keys", { name: "agent", scope: "read" })).status).toBe(200);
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
    // Chosen as the primary wallet it is still a vault.
    expect((await call("PUT", "/api/primary-wallets/mock", { walletId: vault.id })).status).toBe(200);
    expect((await preview(request(1, { to: { kind: "primary" } }))).body.error).toBe("not_in_address_book");
    await call("POST", "/api/address-book", { chain: "mock", address, label: "My vault", password: PASSWORD });
    expect((await preview(request(1, { to: { kind: "primary" } }))).body.ready).toBe(true);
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
    vi.spyOn(app.prices, "limitValueUsd").mockResolvedValue(null);
    expect((await preview(request(1))).body.blockers.map((b) => b.code)).toEqual(["price_unknown"]);
    vi.mocked(app.prices.limitValueUsd).mockRestore();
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
    // Only what the owner sends may share the wallet (ADR 0035).
    expect(isOwnersSend(app.store.getExecution(res.body.execution.id)!)).toBe(false);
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
    app.store.transitionExecution(first.body.execution.id, ["failed"], { status: "confirmed" });
    expect(keySendLimit(app.store, "paper").usedUsd).toBeGreaterThan(399);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect(keySendLimit(app.store, "paper").usedUsd).toBe(0);
  });

  it("a send that still waits counts whatever its age, and for 24 hours after it went out", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const waiting = await execute(await planned(400));
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect((await preview(request(150))).body.blockers.map((b) => b.code)).toEqual(["send_limit"]);
    await app.executor.drive(waiting.body.execution.id);
    expect(app.store.getExecution(waiting.body.execution.id)!.status).toBe("confirmed");
    expect((await preview(request(150))).body.blockers.map((b) => b.code)).toEqual(["send_limit"]);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect((await preview(request(150))).body.ready).toBe(true);
  });

  it("an idempotency key used for a conversion is refused for a send", async () => {
    const p = await call<ConvertPreview>(
      "POST",
      "/api/convert/preview",
      { walletId: w.id, asset: mBTC, to: toCold, inputs: [{ asset: mUSD, amount: USD(50).toString() }] },
      full,
    );
    const same = "shared-key-abcdefgh";
    expect((await call("POST", "/api/convert/execute", { ...p.body.confirmation!, groupId: same, confirm: true }, full)).status).toBe(200);
    expect(await execute({ ...(await planned(10)), idempotencyKey: same })).toMatchObject({ status: 409, body: { error: "idempotency_conflict" } });
    expect(withdrawals()).toEqual([]);
  });

  it("without a price above zero, read lately, a key sends nothing", async () => {
    vi.spyOn(app.prices, "priceUsd").mockImplementation(async (_chain, asset) => (asset === mUSD ? 0 : 1));
    expect((await preview(request(1))).body.blockers.map((b) => b.code)).toEqual(["price_unknown"]);
    vi.restoreAllMocks();
    vi.spyOn(app.prices, "priceUsd").mockImplementation(async (_chain, asset) => (asset === NATIVE ? 0 : 1));
    expect((await preview(request(1))).body.blockers.map((b) => b.code)).toEqual(["price_unknown"]);
    vi.restoreAllMocks();
    const token = "0x00000000000000000000000000000000000000aa";
    app.store.updateSettings({ marketData: { ...app.store.getSettings().marketData, dexscreener: false } });
    const seen = (minutes: number) =>
      vi
        .spyOn(app.store, "getToken")
        .mockReturnValue({ decimals: 18, market: { priceUsd: 2, updatedAt: new Date(Date.now() - minutes * 60_000).toISOString() } } as never);
    seen(16);
    expect(await app.prices.priceUsd("ethereum", token)).toBe(2);
    expect(await app.prices.limitValueUsd("ethereum", token, E18)).toBeNull();
    seen(4);
    expect(await app.prices.limitValueUsd("ethereum", token, E18)).toBe(2);
  });

  it("revoking a key cancels what it queued and has not signed, with an audit row", async () => {
    const sent = await execute(await planned(100));
    const other = await execute(await planned(50, {}, addKey("full", "other")), addKeyHeaders("other"));
    expect((await call("DELETE", `/api/api-keys/${encodeURIComponent("k-full agent")}`)).status).toBe(200);
    expect(app.store.getExecution(sent.body.execution.id)!.status).toBe("cancelled");
    expect(app.store.getExecution(other.body.execution.id)!.status).toBe("pending");
    expect(events("settings.audit")[0]).toMatchObject({ data: { keyId: "k-full agent", cancelled: [sent.body.execution.id] } });
    await app.executor.drive(sent.body.execution.id);
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(0n);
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

  it("the transfer after a conversion is part of the send: only the owner retries it, and only from free money", async () => {
    app.chains.mock.directUnsupported.add(mBTC.toLowerCase());
    const buy = (await run(await plannedConvert(50))).body.legs[0]!.execution.id;
    await app.executor.drive(buy);
    const [forward] = app.store.childExecutions([buy]);
    expect(forward).toMatchObject({ kind: "forward", status: "pending" });
    app.store.transitionExecution(forward!.id, ["pending"], { status: "skipped", error: "Wallet is disabled" });
    const retry = (headers?: Headers) => call("POST", `/api/executions/${forward!.id}/retry`, undefined, headers);
    for (const headers of [full, addKey("admin")]) expect(await retry(headers)).toMatchObject({ status: 403, body: { error: "owner_required" } });
    const held = await app.chains.mock.getBalance(w.address, mBTC);
    app.store.addCredit({ id: "c-btc", strategyId: s.id, walletId: w.id, depositId: null, asset: mBTC, amount: held.toString() });
    expect(await retry()).toMatchObject({ status: 409, body: { error: "committed_funds" } });
    app.store.db.prepare("DELETE FROM credits WHERE id = 'c-btc'").run();
    expect((await retry()).status).toBe(200);
  });

  it("the waiting transfer after a conversion still counts, and is cancelled when the key is revoked", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    app.chains.mock.directUnsupported.add(mBTC.toLowerCase());
    const buy = (await run(await plannedConvert(400))).body.legs[0]!.execution.id;
    await app.executor.drive(buy);
    const [forward] = app.store.childExecutions([buy]);
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect(keySendLimit(app.store, "paper").usedUsd).toBeGreaterThan(399);
    await call("DELETE", `/api/api-keys/${encodeURIComponent("k-full agent")}`);
    expect(app.store.getExecution(forward!.id)!.status).toBe("cancelled");
  });

  /** Steps the buy until it has a transaction with this label. */
  async function until(id: string, label: string): Promise<void> {
    for (let i = 0; i < 20 && !app.store.getExecution(id)!.txs.some((t) => t.label === label); i++) await app.executor.drive(id, 1);
    expect(app.store.getExecution(id)!.txs.map((t) => t.label)).toContain(label);
  }
  const revoke = () => call("DELETE", `/api/api-keys/${encodeURIComponent("k-full agent")}`);

  it("revoked while its approval is out: the swap is never signed, the money stays", async () => {
    const id = (await run(await plannedConvert(100))).body.legs[0]!.execution.id;
    await until(id, "approve");
    const sign = vi.spyOn(app.chains.mock, "sign");
    expect((await revoke()).status).toBe(200);
    const done = await app.executor.drive(id);
    expect(done).toMatchObject({ status: "cancelled", error: "Its API key was revoked" });
    expect(done.txs.map((t) => t.label)).toEqual(["approve"]);
    expect(sign).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(COLD, mBTC)).toBe(0n);
    expect(await app.chains.mock.getBalance(w.address, mUSD)).toBe(USD(1_000));
  });

  it("revoked while its swap is out: the swap finishes, the transfer after it is never signed", async () => {
    app.chains.mock.directUnsupported.add(mBTC.toLowerCase());
    const id = (await run(await plannedConvert(100))).body.legs[0]!.execution.id;
    await until(id, "swap");
    await revoke();
    expect((await app.executor.drive(id)).status).toBe("confirmed");
    const sign = vi.spyOn(app.chains.mock, "sign");
    for (const c of app.store.childExecutions([id])) expect(await app.executor.drive(c.id)).toMatchObject({ status: "cancelled", txs: [] });
    expect(sign).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(COLD, mBTC)).toBe(0n);
    expect(await app.chains.mock.getBalance(w.address, mBTC)).toBeGreaterThan(0n);
  });

  it.each(["goes through", "fails for now"])("revoked while its send is simulated, and the simulation %s: nothing is signed, then or later", async (how) => {
    const id = (await execute(await planned(100))).body.execution.id;
    const real = app.chains.mock.simulate.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "simulate").mockImplementationOnce(async (tx, from) => {
      expect(app.store.getExecution(id)!.status).toBe("simulated");
      await revoke();
      if (how === "fails for now") throw new Error("fetch failed");
      return real(tx, from);
    });
    const sign = vi.spyOn(app.chains.mock, "sign");
    await app.executor.drive(id, 1);
    app.store.db.prepare("UPDATE executions SET next_attempt_at = 0 WHERE id = ?").run(id);
    expect(await app.executor.drive(id)).toMatchObject({ status: "cancelled", txs: [] });
    expect(sign).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(0n);
  });

  it("revoked while the signature waits for the node: nothing is signed, then or later", async () => {
    const id = (await execute(await planned(100))).body.execution.id;
    const real = app.chains.mock.sign.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "sign").mockImplementationOnce(async (...args) => {
      await revoke();
      return real(...args);
    });
    expect(await app.executor.drive(id)).toMatchObject({ status: "cancelled", txs: [] });
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(0n);
  });

  it("a key that no longer has the full scope signs nothing more either", async () => {
    const id = (await execute(await planned(100))).body.execution.id;
    app.store.db.prepare("UPDATE api_keys SET scope = 'read' WHERE id = 'k-full agent'").run();
    expect(await app.executor.drive(id)).toMatchObject({ status: "cancelled", txs: [] });
  });

  it("a preview without a usable price says so instead of handing out a confirmation", async () => {
    vi.spyOn(app.prices, "limitValueUsd").mockResolvedValue(null);
    const p = await call<ConvertPreview>("POST", "/api/convert/preview", body(50), full);
    expect(p.body).toMatchObject({ ready: false, confirmation: null });
    expect(p.body.blockers.map((b) => b.code)).toContain("price_unknown");
  });
});

describe("free money put into a strategy by a key", () => {
  beforeEach(async () => {
    const res = await call("PUT", `/api/strategies/${s.id}`, { ...s, enabled: true, destination: { mode: "forward", address: COLD } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });
  const fund = (headers?: Headers) => call(`POST`, `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: USD(50).toString() }, headers);

  it("is outside the daily limit, so it leaves its own audit row: who, how much and where the buys go", async () => {
    app.store.updateSettings({ keySends: { dailyUsd: 0 } });
    for (const headers of [full, addKey("admin")]) expect((await fund(headers)).status).toBe(200);
    expect(events("fund.apikey")).toHaveLength(2);
    expect(events("fund.apikey")[1]).toMatchObject({
      level: "warn",
      data: { keyId: "k-full agent", keyName: "full agent", strategyId: s.id, walletId: w.id, asset: mUSD, amount: USD(50).toString(), to: [COLD] },
    });
  });

  it("the owner's own funding leaves none", async () => {
    expect((await fund()).status).toBe(200);
    expect(events("fund.apikey")).toEqual([]);
  });

  it("a one-time run paid from the wallet is told the same way", async () => {
    const plan = (await call<{ id: string; planHash: string } & Err>("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: USD(50).toString() }, full))
      .body;
    expect((await call("POST", `/api/runs/${plan.id}/confirm`, { planHash: plan.planHash }, full)).status, JSON.stringify(plan)).toBe(200);
    expect((await call("POST", `/api/runs/${plan.id}/execute`, undefined, full)).status).toBe(200);
    expect(events("fund.apikey")).toHaveLength(1);
    expect(events("fund.apikey")[0]).toMatchObject({ data: { strategyId: s.id, amount: USD(50).toString(), runId: plan.id } });
  });
});

it("a key below admin sees neither what other keys moved nor the owner's settings changes; its own rows it does", async () => {
  await execute(await planned(10));
  app.bus.log("warn", "settings.audit", "API key 'x' created (full)", { keyId: "k-x", by: "0xowner", ip: "10.0.0.1" });
  app.bus.log("warn", "fund.apikey", "API key adds", { keyId: "k-x" });
  const read = addKey("read");
  app.bus.log("warn", "withdraw.apikey", "own", { keyId: "k-read agent" });
  const seen = async (headers: Headers) =>
    (await call<{ type: string; message: string }[]>("GET", "/api/events?limit=100", undefined, headers)).body
      .filter((e) => ["withdraw.apikey", "fund.apikey", "settings.audit"].includes(e.type))
      .map((e) => e.message);
  expect(await seen(read)).toEqual(["own"]);
  expect((await seen(full)).length).toBeGreaterThanOrEqual(4);
  expect((await seen({})).length).toBeGreaterThanOrEqual(4);
});

describe("a primary wallet changed after the preview", () => {
  it("refuses the send: the recipient no longer resolves to the previewed address", async () => {
    const [first, second] = await Promise.all(
      ["First", "Second"].map(async (label) => (await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label })).body),
    );
    const primary = (walletId: string) => call("PUT", "/api/primary-wallets/mock", { walletId });
    expect((await primary(first!.id)).status).toBe(200);
    const plan = await planned(10, { to: { kind: "primary" } });
    expect(plan.recipient.toLowerCase()).toBe(first!.address.toLowerCase());
    expect((await primary(second!.id)).status).toBe(200);
    const res = await execute(plan);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("plan_changed");
    expect(withdrawals()).toHaveLength(0);
    // How the recipient was named is part of what was previewed.
    expect((await execute({ ...plan, to: { kind: "address", address: plan.recipient } })).body.error).toBe("plan_mismatch");
    expect((await primary(first!.id)).status).toBe(200);
    expect((await execute(plan)).status).toBe(200);
  });
});
