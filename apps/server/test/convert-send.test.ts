import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLOSE_CONFIRMATION, NATIVE, type ConvertPreview, type ConvertResult, type Strategy, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_ACCOUNT_RENT, MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { queueConvert } from "../src/engine/convert.ts";

/**
 * Convert and send on the simulator chain: the preview (quotes, the executor's checks, the recipient), the confirmation with its
 * bounds and hash, the group of buys the engine then runs (direct delivery or forward), idempotency, who may, and closing a strategy
 * with the pot action convert_send. The simulator signs and confirms like a real chain, so these run the whole engine.
 */

const E18 = 10n ** 18n;
const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const usd = (n: number) => BigInt(n) * 10n ** 6n;
const NEW = "0x00000000000000000000000000000000000c0de1";
const BURN = "0x000000000000000000000000000000000000dEaD";
/** Weekly on a weekday hours away: a strategy's pot waits instead of being spent at once. */
const weekly = { schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 3 } };

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function setupWallet(label = "Deposits"): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });
  expect(res.status).toBe(200);
  app.chains.mock.injectDeposit(res.body.address, NATIVE, 1n * E18);
  await app.monitor.tick("mock");
  return res.body;
}

async function fund(w: Wallet, asset: string, amount: bigint): Promise<void> {
  app.chains.mock.injectDeposit(w.address, asset, amount);
  await app.monitor.tick("mock");
}

const balance = (who: string, asset: string) => app.chains.mock.getBalance(who, asset);
const addApiKey = (scope: "read" | "control" | "admin", secret: string) => {
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`k-${secret}`, "agent", scope, createHash("sha256").update(secret).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer ${secret}` };
};

type Request = { walletId: string; asset: string; to: unknown; inputs: { asset: string; amount: string }[] } & Record<string, unknown>;
const preview = (body: Request, headers: Record<string, string> = {}) => call<ConvertPreview>("POST", "/api/convert/preview", body, headers);
const execute = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  call<ConvertResult & { error?: string }>("POST", "/api/convert/execute", body, headers);

/** Previews, requires the plan to be ready, and returns what execute takes. */
async function confirmed(body: Request, extra: Record<string, unknown> = {}) {
  const p = await preview(body);
  expect(p.status, JSON.stringify(p.body)).toBe(200);
  expect(p.body.ready, JSON.stringify(p.body.legs.map((l) => l.check).concat(p.body.blockers as never[]))).toBe(true);
  return { ...p.body.confirmation!, groupId: `op-${Math.random().toString(36).slice(2, 10)}`, confirm: true, ...extra };
}

async function strategy(walletId: string, name: string, patch: Record<string, unknown> = {}): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: `${name} basket`, chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  const res = await call<Strategy>("POST", "/api/strategies", {
    name,
    enabled: true,
    walletId,
    percentBps: 10_000,
    triggerAssets: [mUSD],
    allocation: { mode: "basket", basketId: basket.body.id },
    ...patch,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

async function deposit(walletId: string, amount: bigint): Promise<void> {
  expect((await call("POST", "/api/deposits/simulate", { walletId, asset: mUSD, amount: amount.toString() })).status).toBe(200);
  await app.scheduler.tick();
}

const driveAll = async (result: ConvertResult) => {
  for (const l of result.legs) {
    const done = await app.executor.drive(l.execution.id);
    // A bought asset that was bought to the wallet and is sent on: its forward is a step of its own.
    for (const row of app.store.listExecutions({ kind: "forward", limit: 50, offset: 0 }).items.filter((f) => f.parentId === done.id))
      await app.executor.drive(row.id);
  }
};
const status = async (groupId: string) => (await call<ConvertResult>("GET", `/api/convert/${encodeURIComponent(groupId)}`)).body;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date("2026-12-14T12:00:00Z"));
  dir = mkdtempSync(join(tmpdir(), "diversify-convert-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined); // each step is driven here, not by a background pass
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("the preview", () => {
  it("quotes each selected input with its checks, fees and recipient, and hands back bounds and a hash", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    await fund(w, mETH, 2n * E18);
    const res = await preview({
      walletId: w.id,
      asset: mBTC,
      to: { kind: "self" },
      inputs: [
        { asset: mUSD, amount: usd(100).toString() },
        { asset: mETH, amount: "max" },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const p = res.body;
    expect(p).toMatchObject({ ready: true, signs: true, blockers: [], target: { asset: mBTC, symbol: "mBTC", decimals: 8 } });
    expect(p.recipient).toMatchObject({ kind: "self", delivery: "none", needsPassword: false, canReceive: { ok: true } });
    const [usdLeg, ethLeg] = p.legs;
    expect(usdLeg).toMatchObject({ asset: mUSD, action: "convert", amount: usd(100).toString(), usdValue: 100, check: { ok: true } });
    expect(BigInt(usdLeg!.quote!.expectedOut)).toBeGreaterThan(0n);
    expect(BigInt(usdLeg!.quote!.minOut)).toBeLessThan(BigInt(usdLeg!.quote!.expectedOut));
    expect(usdLeg!.quote!.priceImpactBps).not.toBeNull();
    expect(usdLeg!.feeUsd).toBeGreaterThan(0);
    expect(ethLeg).toMatchObject({ asset: mETH, amount: (2n * E18).toString() }); // "max" is resolved to everything free
    // The confirmation is the plan with exact amounts, the least each input may yield, the fee ceiling, the recipient, the mode and an expiry.
    expect(p.confirmation).toMatchObject({
      walletId: w.id,
      asset: mBTC,
      planHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      bounds: { recipient: w.address.toLowerCase(), mode: "paper", maxFeesUsd: expect.any(Number) },
    });
    expect(p.confirmation!.bounds.minOut.map((m) => m.asset).sort()).toEqual([mETH, mUSD].sort());
    expect(app.store.listExecutions({ limit: 10, offset: 0 }).items).toEqual([]); // nothing was queued
  });

  it("refuses an input that fails the executor's checks until the owner leaves it out", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(20_000));
    await fund(w, mETH, 2n * E18);
    const body = (inputs: Request["inputs"]) => ({ walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs, maxImpactBps: 10 });
    const res = await preview(
      body([
        { asset: mUSD, amount: usd(10_000).toString() },
        { asset: mETH, amount: (E18 / 100n).toString() },
      ]),
    );
    expect(res.body.ready).toBe(false);
    expect(res.body.confirmation).toBeNull();
    expect(res.body.legs[0]!.check).toMatchObject({ ok: false, code: "price_impact" });
    expect(res.body.legs[1]!.check.ok).toBe(true);
    // Left out, the rest goes ahead.
    const rest = await preview(body([{ asset: mETH, amount: (E18 / 100n).toString() }]));
    expect(rest.body).toMatchObject({ ready: true, confirmation: { planHash: expect.any(String) } });
  });

  it("refuses what isn't free, what has no price, a duplicate input, a burn address and a missing primary wallet", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(100));
    const base = { walletId: w.id, asset: mBTC, to: { kind: "self" } };
    expect((await preview({ ...base, inputs: [{ asset: mUSD, amount: usd(500).toString() }] })).body.legs[0]!.check).toMatchObject({
      ok: false,
      code: "exceeds_free",
    });
    expect((await preview({ ...base, inputs: [{ asset: mETH, amount: "max" }] })).body.legs[0]!.check).toMatchObject({ ok: false, code: "nothing_free" });
    expect(
      (
        await preview({
          ...base,
          inputs: [
            { asset: mUSD, amount: "1" },
            { asset: mUSD, amount: "2" },
          ],
        })
      ).body,
    ).toMatchObject({ error: "duplicate_input" });
    expect((await preview({ ...base, to: { kind: "address", address: BURN }, inputs: [{ asset: mUSD, amount: "1" }] })).body).toMatchObject({
      error: "blocked_address",
    });
    expect((await preview({ ...base, to: { kind: "primary" }, inputs: [{ asset: mUSD, amount: "1" }] })).body).toMatchObject({ error: "no_primary_wallet" });
    // The chain's coin keeps its gas reserve: "max" leaves it on the wallet.
    const coin = (await preview({ ...base, inputs: [{ asset: NATIVE, amount: "max" }] })).body.legs[0]!;
    expect(BigInt(coin.amount)).toBeLessThan(E18);
  });

  it("an input that already is the target is sent as it is, not swapped; to the wallet itself there is nothing to do", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(200));
    const base = { walletId: w.id, asset: mUSD };
    const sent = await preview({ ...base, to: { kind: "wallet", walletId: home.id }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] });
    expect(sent.body.legs[0]).toMatchObject({ action: "send", quote: null, receives: usd(100).toString(), check: { ok: true } });
    const stay = await preview({ ...base, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] });
    expect(stay.body).toMatchObject({ ready: false, legs: [{ check: { ok: false, code: "already_target" } }] });
  });

  it("says whether the recipient can receive: its account rent against the wallet's coin", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(500));
    app.chains.mock.accountRent = MOCK_ACCOUNT_RENT;
    const body = { walletId: w.id, asset: mBTC, to: { kind: "wallet", walletId: home.id }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const ok = await preview(body);
    expect(ok.body.recipient).toMatchObject({ accountRentNative: MOCK_ACCOUNT_RENT.toString(), canReceive: { ok: true } });
    // The wallet's coin is spent away: the account and the fees can't be paid.
    const gas = await balance(w.address, NATIVE);
    const sink = await setupWallet("Sink");
    const out = await call("POST", "/api/withdraw", {
      walletId: w.id,
      asset: NATIVE,
      amount: (gas - 1_000_000_000_000_000n).toString(),
      to: sink.address,
      confirm: true,
    });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    await app.executor.drive((out.body as { id: string }).id);
    const poor = await preview(body);
    expect(poor.body).toMatchObject({ ready: false, recipient: { canReceive: { ok: false, code: "needs_coin" } } });
  });
});

describe("the network fees come out of free coin, as a plain send's do (ADR 0006)", () => {
  const FEE = 21_000n * 3_000_000_000n;
  /** All of the wallet's coin but `free` is credited to a strategy. */
  async function coinCredited(free: bigint) {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(500));
    const s = await strategy(w.id, "Coin", { enabled: false });
    app.store.addCredit({ id: "c-gas", strategyId: s.id, walletId: w.id, depositId: null, asset: NATIVE, amount: (E18 - free).toString() });
    return { w, home, to: { kind: "wallet", walletId: home.id } };
  }
  const canReceive = async (body: Request) => (await preview(body)).body.recipient.canReceive;

  it.each([
    ["a transfer", mUSD],
    ["a swap", mBTC],
  ])("%s is refused when only strategies' coin could pay for it", async (_name, asset) => {
    const { w, to } = await coinCredited(0n);
    expect(await canReceive({ walletId: w.id, asset, to, inputs: [{ asset: mUSD, amount: usd(100).toString() }] })).toMatchObject({
      ok: false,
      code: "needs_coin",
    });
  });

  it("a transfer passes and fails at the same free coin as the plain send", async () => {
    const { w, home, to } = await coinCredited(FEE);
    const body = { walletId: w.id, asset: mUSD, to, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const send = { walletId: w.id, asset: mUSD, amount: usd(100).toString(), to: home.address, confirm: true };
    expect(await canReceive(body)).toMatchObject({ ok: true });
    app.store.addCredit({ id: "c-dust", strategyId: app.store.listStrategies()[0]!.id, walletId: w.id, depositId: null, asset: NATIVE, amount: "1" });
    expect(await canReceive(body)).toMatchObject({ ok: false, code: "needs_coin" });
    expect((await call<{ error: string }>("POST", "/api/withdraw", send)).body.error).toBe("fee_not_free");
    app.store.db.prepare("DELETE FROM credits WHERE id = 'c-dust'").run();
    expect((await call("POST", "/api/withdraw", send)).status).toBe(200);
  });

  it("a queued conversion keeps its fees, so the next one can't count on them", async () => {
    const { w, to } = await coinCredited(FEE);
    const body = { walletId: w.id, asset: mUSD, to, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    expect((await execute(await confirmed(body))).status).toBe(200);
    expect(await canReceive(body)).toMatchObject({ ok: false, code: "needs_coin" });
  });
});

describe("executing a confirmed plan", () => {
  it("converts each input into the asset and keeps it on the wallet; the group reports each input", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    await fund(w, mETH, 2n * E18);
    const confirmation = await confirmed({
      walletId: w.id,
      asset: mBTC,
      to: { kind: "self" },
      inputs: [
        { asset: mUSD, amount: usd(100).toString() },
        { asset: mETH, amount: (E18 / 2n).toString() },
      ],
    });
    const res = await execute(confirmation);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ groupId: confirmation.groupId, repeated: false, total: 2, waiting: 2, done: 0 });
    for (const leg of res.body.legs) {
      expect(leg.execution).toMatchObject({ kind: "manual_buy", assetOut: mBTC, toAddress: null, groupId: confirmation.groupId });
    }
    await driveAll(res.body);
    const after = await status(confirmation.groupId);
    expect(after).toMatchObject({ done: 2, failed: 0, waiting: 0 });
    expect(after.legs.every((l) => l.received !== null && BigInt(l.received) > 0n)).toBe(true);
    expect(await balance(w.address, mBTC)).toBeGreaterThan(0n);
    expect(await balance(w.address, mUSD)).toBe(usd(400));
  });

  it("pays another of the owner's wallets directly, and the primary wallet; neither needs the address book", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(500));
    expect((await call("PUT", "/api/primary-wallets/mock", { walletId: home.id })).status).toBe(200);
    for (const to of [{ kind: "wallet", walletId: home.id }, { kind: "primary" }]) {
      const before = await balance(home.address, mBTC);
      const confirmation = await confirmed({ walletId: w.id, asset: mBTC, to, inputs: [{ asset: mUSD, amount: usd(100).toString() }] });
      expect(confirmation.bounds.recipient).toBe(home.address.toLowerCase());
      const res = await execute(confirmation);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.legs[0]!.execution).toMatchObject({ toAddress: home.address.toLowerCase(), deliveryPolicy: "direct_or_forward" });
      await driveAll(res.body);
      expect((await status(confirmation.groupId)).legs[0]).toMatchObject({ status: "done", execution: { delivery: "direct" } });
      expect(await balance(home.address, mBTC)).toBeGreaterThan(before);
    }
    expect(await balance(w.address, mBTC)).toBe(0n); // the swap paid the recipient, nothing was bought to the wallet
  });

  it("buys to the wallet and sends on when the route can't pay the recipient directly; the forward belongs to the group", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(500));
    app.chains.mock.directUnsupported.add(mBTC.toLowerCase());
    const confirmation = await confirmed({
      walletId: w.id,
      asset: mBTC,
      to: { kind: "wallet", walletId: home.id },
      inputs: [{ asset: mUSD, amount: usd(100).toString() }],
    });
    const res = await execute(confirmation);
    await driveAll(res.body);
    const leg = (await status(confirmation.groupId)).legs[0]!;
    expect(leg).toMatchObject({
      status: "done",
      execution: { delivery: "forward" },
      forward: { kind: "forward", status: "confirmed", groupId: confirmation.groupId },
    });
    expect(await balance(home.address, mBTC)).toBeGreaterThan(0n);
    expect(await balance(w.address, mBTC)).toBe(0n);
  });

  it("sends an input that already is the target as a transfer, in the same group", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    await fund(w, mUSD, usd(300));
    await fund(w, mETH, 1n * E18);
    const confirmation = await confirmed({
      walletId: w.id,
      asset: mUSD,
      to: { kind: "wallet", walletId: home.id },
      inputs: [
        { asset: mUSD, amount: usd(100).toString() },
        { asset: mETH, amount: (E18 / 2n).toString() },
      ],
    });
    const res = await execute(confirmation);
    expect(res.body.legs.map((l) => [l.action, l.execution.kind])).toEqual([
      ["send", "withdraw"],
      ["convert", "manual_buy"],
    ]);
    await driveAll(res.body);
    expect(await status(confirmation.groupId)).toMatchObject({ total: 2, done: 2 });
    expect(await balance(home.address, mUSD)).toBeGreaterThan(usd(100)); // the sent 100 and the converted ETH
  });

  it("a request sent twice starts nothing twice, whatever the plan became in between", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const confirmation = await confirmed({
      walletId: w.id,
      asset: mBTC,
      to: { kind: "self" },
      inputs: [
        { asset: mUSD, amount: usd(100).toString() },
        { asset: mETH, amount: "max" },
      ].slice(0, 1),
    });
    const first = await execute(confirmation);
    app.chains.mock.feeMultiplier = 50n; // would break the bounds, but this is the same operation
    const second = await execute(confirmation);
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ repeated: true, total: 1 });
    expect(second.body.legs[0]!.execution.id).toBe(first.body.legs[0]!.execution.id);
    expect(app.store.listExecutions({ kind: "manual_buy", limit: 10, offset: 0 }).total).toBe(1);
  });

  it("a plan that moved outside its bounds, or was altered, or expired, is refused with nothing queued", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const body: Request = { walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const queued = () => app.store.listExecutions({ kind: "manual_buy", limit: 10, offset: 0 }).total;

    // Altered: a looser bound, or a bigger amount, is not what the preview vouched for.
    const loose = await confirmed(body);
    loose.bounds = { ...loose.bounds, maxFeesUsd: 1_000_000 };
    expect((await execute(loose)).body).toMatchObject({ error: "plan_mismatch" });
    const bigger = await confirmed(body);
    bigger.inputs = [{ asset: mUSD, amount: usd(400).toString() }];
    expect((await execute(bigger)).body).toMatchObject({ error: "plan_mismatch" });

    // Fees rose past the ceiling the owner confirmed.
    const spiked = await confirmed(body);
    app.chains.mock.feeMultiplier = 20n;
    expect((await execute(spiked)).body).toMatchObject({ error: "plan_changed" });
    app.chains.mock.feeMultiplier = 1n;

    // What was free is gone: another operation took it.
    const taken = await confirmed(body);
    const first = await execute(await confirmed({ ...body, inputs: [{ asset: mUSD, amount: usd(450).toString() }] }));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await execute(taken)).body).toMatchObject({ error: "plan_changed" });
    expect(queued()).toBe(1);

    // Quotes move: a plan is good for minutes.
    const old = await confirmed({ ...body, inputs: [{ asset: mUSD, amount: usd(10).toString() }] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect((await execute(old)).body).toMatchObject({ error: "plan_expired" });
    expect(queued()).toBe(1);
  });

  it("is the owner's alone: an API key of any scope can read the preview and nothing more", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const body: Request = { walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const confirmation = await confirmed(body);
    for (const scope of ["read", "control", "admin"] as const) {
      const key = addApiKey(scope, `key-${scope}-secret`);
      expect((await preview(body, key)).status).toBe(200);
      const refused = await execute(confirmation, key);
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ error: "forbidden" });
    }
    expect(app.store.listExecutions({ kind: "manual_buy", limit: 10, offset: 0 }).total).toBe(0);
    expect((await execute(confirmation)).status).toBe(200);
  });

  it("a new address needs the master password and a name; it is then saved to the address book", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const body: Request = { walletId: w.id, asset: mBTC, to: { kind: "address", address: NEW }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const p = await preview(body);
    expect(p.body).toMatchObject({ ready: true, recipient: { kind: "new_address", needsPassword: true, delivery: "direct" } });
    const confirmation = { ...p.body.confirmation!, groupId: "new-address-op", confirm: true };
    expect((await execute(confirmation)).body).toMatchObject({ error: "not_in_address_book" });
    expect((await execute({ ...confirmation, confirmNewAddress: { password: "wrong", saveAs: "Cold" } })).status).toBe(403);
    expect((await call("GET", "/api/address-book")).body).toEqual([]);
    const ok = await execute({ ...confirmation, confirmNewAddress: { password: PASSWORD, saveAs: "Cold" } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await call<{ label: string; address: string }[]>("GET", "/api/address-book")).body).toEqual([
      expect.objectContaining({ label: "Cold", address: NEW }),
    ]);
    await driveAll(ok.body);
    expect(await balance(NEW, mBTC)).toBeGreaterThan(0n);
    // Once saved, it is an address-book address: no password.
    expect((await preview(body)).body.recipient).toMatchObject({ kind: "address_book", needsPassword: false, label: "Cold" });
  });

  it("paper mode on a real chain and the kill switch: the plan is blocked, not half run", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const body: Request = { walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] };
    const confirmation = await confirmed(body);
    expect((await call("POST", "/api/settings/kill-switch", { on: true, reason: "test" })).status).toBe(200);
    expect((await preview(body)).body).toMatchObject({ ready: false, blockers: [{ code: "kill_switch" }] });
    expect((await execute(confirmation)).body).toMatchObject({ error: "kill_switch" });
  });
});

describe("what the engine holds a conversion to", () => {
  it("a leg bought below the confirmed price is skipped, not bought; the money stays on the wallet", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const q = await preview({ walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(100).toString() }] });
    const expected = BigInt(q.body.legs[0]!.quote!.expectedOut);
    const queue = (floor: bigint, groupId: string) =>
      queueConvert(
        app.store,
        app.bus,
        app.store.getWallet(w.id)!,
        {
          groupId,
          target: mBTC,
          to: null,
          legs: [{ asset: mUSD, amount: usd(100), action: "convert", minOut: floor }],
          slippageBps: 100,
          maxImpactBps: 500,
          maxFeePct: 2,
        },
        "paper",
      ).executions[0]!;
    const refused = await app.executor.drive(queue(expected * 2n, "floor-too-high").id);
    expect(refused.status).toBe("skipped");
    expect(refused.error).toMatch(/price moved below/);
    expect(await balance(w.address, mUSD)).toBe(usd(500));
    // A floor the quote's expectation clears but its guaranteed minimum does not: the signed transaction could fill below it.
    const guaranteed = BigInt(q.body.legs[0]!.quote!.minOut);
    const hopeOnly = await app.executor.drive(queue(guaranteed + 1n, "floor-above-minimum").id);
    expect(hopeOnly.status).toBe("skipped");
    // The minimum the preview showed (what bounds.minOut carries) holds.
    const fine = await app.executor.drive(queue(guaranteed, "floor-holds").id);
    expect(fine.status).toBe("confirmed");
  });

  it("a leg whose fees are over the confirmed share of its value is skipped", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const e = queueConvert(
      app.store,
      app.bus,
      app.store.getWallet(w.id)!,
      {
        groupId: "fee-share-op",
        target: mBTC,
        to: null,
        legs: [{ asset: mUSD, amount: usd(5), action: "convert", minOut: null }],
        slippageBps: 100,
        maxImpactBps: 500,
        maxFeePct: 2,
      },
      "paper",
    ).executions[0]!;
    const done = await app.executor.drive(e.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toMatch(/fee/);
    expect(await balance(w.address, mUSD)).toBe(usd(500));
  });

  it("a plain manual buy is what it was: none of these limits apply to it", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(500));
    const res = await call<{ id: string }>("POST", "/api/trade/execute", {
      walletId: w.id,
      assetIn: mUSD,
      assetOut: mBTC,
      amountIn: usd(5).toString(),
      confirm: true,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await app.executor.drive(res.body.id)).status).toBe("confirmed");
  });
});

describe("a tokenized stock as the asset", () => {
  const asStock = async () => {
    await app.catalog.ensure("mock", mETH);
    app.store.setTokenStock("mock", mETH, {
      provider: "xstocks",
      ticker: "METH",
      isin: null,
      halted: false,
      multiplier: null,
      referencePriceUsd: 3_600,
      referenceAt: new Date().toISOString(),
    });
  };
  const queueStock = (w: Wallet, groupId: string) =>
    queueConvert(
      app.store,
      app.bus,
      app.store.getWallet(w.id)!,
      {
        groupId,
        target: mETH,
        to: null,
        legs: [{ asset: mUSD, amount: usd(500), action: "convert", minOut: null }],
        slippageBps: 100,
        maxImpactBps: 500,
        maxFeePct: 2,
      },
      "paper",
    ).executions[0]!;

  it("is held to its share price like a strategy's buy: a premium above the limit refuses the input, and the engine refuses it again when it buys", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(1_000));
    await asStock();
    const body: Request = { walletId: w.id, asset: mETH, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(500).toString() }] };

    // The share is worth less than the pool charges: about 20% above it.
    const reference = vi.spyOn(app.catalog, "stockReference").mockResolvedValue({ priceUsd: 3_000, unitsPerToken: 1 });
    const dear = (await preview(body)).body;
    expect(dear.ready).toBe(false);
    expect(dear.legs[0]!.check).toMatchObject({ ok: false, code: "premium", reason: expect.stringMatching(/above the share price/) });
    expect(dear.legs[0]!.referenceDeviationPct).toBeGreaterThan(2);
    const bought = await app.executor.drive(queueStock(w, "stock-dear").id);
    expect(bought).toMatchObject({ status: "skipped", error: expect.stringMatching(/above the share price \(\$3000\.00\), limit 2%/) });
    expect(await balance(w.address, mUSD)).toBe(usd(1_000));

    // At its share price it goes through, and the preview shows how far above it is.
    reference.mockResolvedValue({ priceUsd: 3_600, unitsPerToken: 1 });
    const fair = (await preview(body)).body;
    expect(fair.ready).toBe(true);
    expect(fair.legs[0]!.referenceDeviationPct).toBeLessThan(2);
    expect((await app.executor.drive(queueStock(w, "stock-fair").id)).status).toBe("confirmed");
  });

  it("without a reference share price it can't be judged: refused, never passed on what wasn't checked", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(1_000));
    await asStock();
    vi.spyOn(app.catalog, "stockReference").mockResolvedValue(null);
    const p = (await preview({ walletId: w.id, asset: mETH, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(500).toString() }] })).body;
    expect(p).toMatchObject({ ready: false, confirmation: null, legs: [{ check: { ok: false, code: "no_reference_price" } }] });
    expect((await app.executor.drive(queueStock(w, "stock-no-ref").id)).status).toBe("skipped");
  });

  it("a halted stock is refused", async () => {
    const w = await setupWallet();
    await fund(w, mUSD, usd(1_000));
    await asStock();
    app.store.setTokenStock("mock", mETH, {
      provider: "xstocks",
      ticker: "METH",
      isin: null,
      halted: true,
      multiplier: null,
      referencePriceUsd: 3_600,
      referenceAt: new Date().toISOString(),
    });
    const p = (await preview({ walletId: w.id, asset: mETH, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(500).toString() }] })).body;
    expect(p.legs[0]!.check).toMatchObject({ ok: false, code: "halted" });
  });
});

describe("closing a strategy with convert_send", () => {
  const close = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    call<{ error?: string; strategy: Strategy; conversion: { groupId: string; executionIds: string[] } | null }>(
      "POST",
      `/api/strategies/${id}/close`,
      body,
      headers,
    );

  it("converts exactly the pot the close released and sends it on; another strategy's money on the wallet stays", async () => {
    const w = await setupWallet("Shared");
    const home = await setupWallet("Home");
    const a = await strategy(w.id, "A", { ...weekly, percentBps: 5000 });
    const b = await strategy(w.id, "B", { ...weekly, percentBps: 5000 });
    await deposit(w.id, usd(2_000)); // 1000 for A, 1000 for B
    const res = await close(a.id, { pot: { action: "convert_send", asset: mETH, to: { kind: "wallet", walletId: home.id } }, confirm: CLOSE_CONFIRMATION });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.conversion!.executionIds).toHaveLength(1);
    const buy = app.store.getExecution(res.body.conversion!.executionIds[0]!)!;
    expect(buy).toMatchObject({ kind: "manual_buy", assetIn: mUSD, assetOut: mETH, amountIn: usd(1_000).toString(), toAddress: home.address.toLowerCase() });
    expect(app.store.openCredits(b.id).reduce((s, c) => s + BigInt(c.amount), 0n)).toBe(usd(1_000)); // B's money stays B's
    await app.executor.drive(buy.id);
    expect(await balance(w.address, mUSD)).toBe(usd(1_000));
    expect(await balance(home.address, mETH)).toBeGreaterThan(0n);
    // The operation reads like any other, under the close's group id.
    expect(await status(res.body.conversion!.groupId)).toMatchObject({ total: 1, done: 1 });
    // The same close again can't convert twice.
    expect((await close(a.id, { pot: { action: "convert_send", asset: mETH, to: { kind: "self" } }, confirm: CLOSE_CONFIRMATION })).status).toBe(409);
  });

  it("what of the pot already is the target is sent like any withdrawal: its fee is set apart, or nothing is closed", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    const s = await strategy(w.id, "S", weekly);
    const credit = (asset: string, amount: bigint) =>
      app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset, amount: amount.toString() });
    app.chains.mock.injectDeposit(w.address, mUSD, usd(100));
    credit(mUSD, usd(100));
    credit(NATIVE, await balance(w.address, NATIVE)); // all of the coin is the pot's: none is free for a fee
    const pot = { pot: { action: "convert_send", asset: mUSD, to: { kind: "wallet", walletId: home.id } }, confirm: CLOSE_CONFIRMATION };
    expect(await close(s.id, pot)).toMatchObject({ status: 409, body: { error: "fee_not_free" } });
    expect(app.store.getStrategy(s.id)!.lifecycle).not.toBe("archived");
    expect(app.store.openCredits(s.id)).toHaveLength(2);

    app.chains.mock.injectDeposit(w.address, NATIVE, E18);
    const res = await close(s.id, pot);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const legs = res.body.conversion!.executionIds.map((id) => app.store.getExecution(id)!);
    expect(legs.map((e) => [e.kind, e.assetIn]).sort()).toEqual([
      ["manual_buy", NATIVE],
      ["withdraw", mUSD],
    ]);
    const sent = legs.find((e) => e.kind === "withdraw")!;
    expect(sent.amountIn).toBe(usd(100).toString());
    expect(BigInt(sent.params.feeReserve as string)).toBeGreaterThan(0n);
  });

  it("is the owner's alone, and refuses a new address, a burn address and a bad asset before anything is closed", async () => {
    const w = await setupWallet();
    const s = await strategy(w.id, "S", weekly);
    await deposit(w.id, usd(100));
    const pot = (to: unknown, asset = mETH) => ({ pot: { action: "convert_send", asset, to }, confirm: CLOSE_CONFIRMATION });
    expect((await close(s.id, pot({ kind: "self" }), addApiKey("admin", "close-admin-secret"))).body).toMatchObject({ error: "owner_required" });
    expect((await close(s.id, pot({ kind: "address", address: NEW }))).body).toMatchObject({ error: "not_in_address_book" });
    expect((await close(s.id, pot({ kind: "address", address: BURN }))).body).toMatchObject({ error: "blocked_address" });
    expect((await close(s.id, pot({ kind: "primary" }))).body).toMatchObject({ error: "no_primary_wallet" });
    expect((await close(s.id, pot({ kind: "self" }, "not-an-address"))).body).toMatchObject({ error: "bad_asset" });
    const still = (await call<Strategy>("GET", `/api/strategies/${s.id}`)).body;
    expect(still.lifecycle).not.toBe("archived");
    expect(app.store.openCredits(s.id).reduce((sum, c) => sum + BigInt(c.amount), 0n)).toBe(usd(100));
    expect(app.store.listExecutions({ kind: "manual_buy", limit: 10, offset: 0 }).total).toBe(0);
  });

  it("previews the pot's conversion before closing (never executable from there)", async () => {
    const w = await setupWallet();
    const home = await setupWallet("Home");
    const s = await strategy(w.id, "S", weekly);
    await deposit(w.id, usd(1_000));
    const p = await preview({
      walletId: w.id,
      strategyId: s.id,
      asset: mETH,
      to: { kind: "wallet", walletId: home.id },
      inputs: [{ asset: mUSD, amount: "max" }],
    });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    expect(p.body.legs[0]).toMatchObject({ amount: usd(1_000).toString(), free: usd(1_000).toString(), check: { ok: true } });
    expect(p.body).toMatchObject({ ready: true, confirmation: null });
    // Only what the pot holds can be asked for.
    expect(
      (await preview({ walletId: w.id, strategyId: s.id, asset: mETH, to: { kind: "self" }, inputs: [{ asset: mUSD, amount: usd(2_000).toString() }] })).body
        .legs[0]!.check,
    ).toMatchObject({ code: "exceeds_free" });
  });
});
