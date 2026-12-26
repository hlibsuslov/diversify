import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type Settings, type Strategy, type TokenAccounts, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, MockDriver } from "../src/chains/mock/driver.ts";
import { ChainRegistry } from "../src/chains/registry.ts";
import type { PreparedTx, TokenAccountInfo } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";
import type { ExecutionRow } from "../src/db/store.ts";
import { reconcile } from "../src/engine/reconcile.ts";
import { walletResiduals } from "../src/engine/residuals.ts";
import { walletClaims, flyingOn, inMotion } from "../src/engine/wallet-claims.ts";
import { RECLAIM_EVERY_MS, RECLAIM_IDLE_MS, RECLAIM_MIN_RENT_TO_FEE, RentReclaimer, worthClosing } from "../src/engine/rent-reclaim.ts";

// ADR 0026: the engine closes the wallets' own empty token accounts by itself. The simulator chain stands in for Solana, as in
// close-token-accounts.test.ts (the owner's button); what the chain itself refuses is tested in test/solana.

const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
/** Rent of a 165-byte token account, measured 2026-12-24 (docs/design/solana-cheaper-buys.md). */
const RENT = 754_475n;
const FEE = 5_000n;
const DAY = 24 * 3600_000;
const hex = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
/** A token nothing in the engine knows: what a rotated-out basket leaves behind. */
const stray = (n: number) => hex(0xa000 + n);

let dir: string;
let app: App;
let server: FastifyInstance;
let chain: Map<string, TokenAccountInfo[]>;
let built: { wallet: string; accounts: string[] }[];
let testnet: MockDriver;
let fee: bigint;
let clock: number;
let reclaimer: RentReclaimer;

function account(wallet: string, n: number, mint: string, over: Partial<TokenAccountInfo> = {}): TokenAccountInfo {
  return {
    account: hex(n),
    mint,
    program: "token",
    owner: wallet,
    amount: 0n,
    isNative: false,
    closeAuthority: null,
    rentLamports: RENT,
    hasWithheldFees: false,
    block: null,
    ...over,
  };
}
const hold = (wallet: string, ...accounts: TokenAccountInfo[]) => chain.set(wallet, accounts);

function installTokenAccounts(mock: MockDriver): void {
  Object.assign(mock, {
    closeAccountsPerTx: 20,
    listTokenAccounts: async (wallet: string) => chain.get(wallet) ?? [],
    estimateCloseAccountsFee: async () => fee,
    buildCloseAccounts: async (wallet: string, accounts: string[]): Promise<PreparedTx[]> => {
      built.push({ wallet, accounts });
      const own = new Map((chain.get(wallet) ?? []).map((a) => [a.account, a]));
      for (const a of accounts) if (!own.has(a) || own.get(a)!.block || own.get(a)!.amount > 0n) throw new Error(`${a} can't be closed`);
      return [{ label: "close-accounts", payload: { type: "close", from: wallet, accounts } }];
    },
  });
}

async function call<T = unknown>(
  method: "GET" | "POST" | "PATCH",
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}
async function apiKey(scope: "read" | "control" | "admin" | "full"): Promise<Record<string, string>> {
  const res = await call<{ secret: string }>("POST", "/api/api-keys", { name: `${scope} agent`, scope, ...(scope === "full" ? { password: PASSWORD } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { authorization: `Bearer ${res.body.secret}` };
}
async function keyedWallet(label = "Deposits", network: "mock" | "sepolia" = "mock"): Promise<Wallet> {
  if (!app.vault.initialized) expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
  const res = await call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: network, label });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  (network === "mock" ? app.chains.mock : testnet).injectDeposit(res.body.address, NATIVE, 10n ** 18n);
  if (network === "mock") await app.monitor.tick("mock");
  return res.body;
}
async function strategyBuying(w: Wallet, ...tokens: string[]): Promise<Strategy> {
  const basket = await call<{ id: string }>("POST", "/api/baskets", {
    name: `Basket ${tokens.join()}`,
    chain: "mock",
    items: tokens.map((token) => ({ token, weightBps: 10_000 / tokens.length })),
  });
  expect(basket.status, JSON.stringify(basket.body)).toBe(200);
  const res = await call<Strategy>("POST", "/api/strategies", {
    name: "Stack",
    enabled: true,
    walletId: w.id,
    percentBps: 5000,
    triggerAssets: [NATIVE],
    allocation: { mode: "basket", basketId: basket.body.id },
    schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: 0 },
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const turn = (on: boolean, headers?: Record<string, string>) =>
  call<Settings & { error: string }>("PATCH", "/api/settings/reclaim-rent", { enabled: on }, headers);
const switchOn = async () => expect((await turn(true)).status).toBe(200);
const closes = () => app.store.listExecutions({ kind: "close_accounts", limit: 100, offset: 0 }).items.toReversed();
const newReclaimer = () =>
  new RentReclaimer({ store: app.store, chains: app.chains, vault: app.vault, bus: app.bus, config: app.config, feeLevel: "standard", now: () => clock });
/** One pass of the reclaimer; the single execution it queued, or undefined. */
async function pass(): Promise<ExecutionRow | undefined> {
  const queued = await reclaimer.tick();
  expect(queued.length).toBeLessThanOrEqual(1);
  return queued[0];
}
function trade(w: Wallet, token: string, over: Partial<Parameters<App["store"]["insertExecution"]>[0]> = {}): ExecutionRow {
  return app.store.insertExecution({
    kind: "manual_buy",
    mode: "paper",
    status: "confirmed",
    chain: "mock",
    walletId: w.id,
    depositId: null,
    strategyId: null,
    parentId: null,
    assetIn: NATIVE,
    assetOut: token,
    amountIn: "1000",
    toAddress: null,
    ...over,
  })!;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-rent-reclaim-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,sepolia", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  testnet = new MockDriver();
  vi.spyOn(app.chains, "get").mockImplementation((c) => (c === "sepolia" ? testnet : ChainRegistry.prototype.get.call(app.chains, c)));
  vi.stubGlobal("fetch", (input: unknown) => {
    throw new Error(`no network in this test: fetch ${String(input)}`);
  });
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  chain = new Map();
  built = [];
  fee = FEE;
  clock = Date.now();
  installTokenAccounts(app.chains.mock);
  installTokenAccounts(testnet);
  reclaimer = newReclaimer();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("the setting", () => {
  it("is off by default, and off it reads no chain and queues nothing", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    const list = vi.spyOn(app.chains.mock as unknown as { listTokenAccounts: () => unknown }, "listTokenAccounts");
    expect((await call<Settings>("GET", "/api/settings")).body.reclaimRent).toEqual({ enabled: false });
    expect(await reclaimer.tick()).toEqual([]);
    expect(list).not.toHaveBeenCalled();
    expect(closes()).toEqual([]);
  });

  it("is the owner's: an API key of any scope can't turn it on, by its own route or through the general settings", async () => {
    expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
    for (const scope of ["read", "control", "admin", "full"] as const) {
      const key = await apiKey(scope);
      const res = await turn(true, key);
      expect(res.status, scope).toBe(403);
      await call("PATCH", "/api/settings", { reclaimRent: { enabled: true } }, key);
      expect(app.store.getSettings().reclaimRent, scope).toEqual({ enabled: false });
    }
    // Not part of the general settings for the owner either: one route, one audit line.
    await call("PATCH", "/api/settings", { reclaimRent: { enabled: true } });
    expect(app.store.getSettings().reclaimRent).toEqual({ enabled: false });

    const on = await turn(true);
    expect(on.status).toBe(200);
    expect(on.body.reclaimRent).toEqual({ enabled: true });
    expect(app.store.listEvents({ type: "settings.audit", limit: 5 }).map((e) => e.message)).toContain("Automatic return of Solana token-account rent ON");
    expect((await turn(false)).body.reclaimRent).toEqual({ enabled: false });
    expect((await call("PATCH", "/api/settings/reclaim-rent", { enabled: true, to: "elsewhere" })).status).toBe(200); // unknown fields are dropped: there is nothing else to set
  });
});

describe("which accounts the engine closes by itself", () => {
  it("closes the empty accounts nothing needs, in one transaction, and history says so in short words", async () => {
    const w = await keyedWallet();
    // A strategy with money in its pot, so the books have something to disagree about.
    await strategyBuying(w, mBTC);
    app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 17n);
    await app.monitor.tick("mock");
    hold(w.address, account(w.address, 1, stray(1)), account(w.address, 2, stray(2)));
    await switchOn();
    const report = async () => JSON.stringify({ ...(await reconcile(app.store)), generatedAt: null });
    const books = await report();
    expect(books).toContain('"deposited":"50000000000000000"');
    const credits = JSON.stringify(app.store.db.prepare("SELECT * FROM credits ORDER BY id").all());
    const deposits = app.store.listDeposits({ limit: 100, offset: 0 }).total;

    const e = await pass();

    expect(e).toMatchObject({ kind: "close_accounts", status: "pending", walletId: w.id, strategyId: null, depositId: null, toAddress: null, assetIn: NATIVE });
    expect(e!.params).toMatchObject({ accounts: [hex(1), hex(2)], auto: true });
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e!.id);
    expect(done).toMatchObject({ status: "confirmed", route: "Rent back: close 2 empty token accounts", amountIn: (2n * RENT).toString(), error: null });
    expect(built).toEqual([{ wallet: w.address, accounts: [hex(1), hex(2)] }]);
    expect(sign).toHaveBeenCalledTimes(1);

    // Not a deposit, not a trade: the scan credits nothing, the daily caps see nothing, and the books read as before.
    await app.monitor.tick("mock");
    expect(app.store.listDeposits({ limit: 100, offset: 0 }).total).toBe(deposits);
    expect(app.store.spentTodayUsd()).toBe(0);
    expect(await report()).toBe(books);
    expect(JSON.stringify(app.store.db.prepare("SELECT * FROM credits ORDER BY id").all())).toBe(credits);
  });

  it("keeps what the chain or a strategy forbids: a balance, withheld fees, a foreign close authority, an unknown extension, a basket's token", async () => {
    const w = await keyedWallet();
    await strategyBuying(w, mBTC);
    hold(
      w.address,
      account(w.address, 1, stray(1), { amount: 1n, block: "balance" }),
      account(w.address, 2, stray(2), { hasWithheldFees: true, block: "withheld_fees" }),
      account(w.address, 3, stray(3), { closeAuthority: hex(99), block: "close_authority" }),
      account(w.address, 4, stray(4), { block: "extension" }),
      account(w.address, 5, mBTC),
      account(w.address, 6, stray(6)),
    );
    await switchOn();
    expect((await pass())!.params.accounts).toEqual([hex(6)]);
  });

  it("keeps what may be needed soon, though the owner's button would close it: a payment coin, wrapped coin, a delegate, a token once deposited, a token just traded", async () => {
    const w = await keyedWallet();
    app.chains.mock.injectDeposit(w.address, mETH, 5n);
    await app.monitor.tick("mock");
    trade(w, stray(5));
    trade(w, NATIVE, { assetIn: stray(6), assetOut: NATIVE, kind: "forward", toAddress: hex(77) });
    const other = await keyedWallet("Other");
    trade(other, stray(7), { toAddress: w.address });
    hold(
      w.address,
      account(w.address, 1, mUSD),
      account(w.address, 2, stray(2), { isNative: true }),
      account(w.address, 3, stray(3), { delegate: hex(98) }),
      account(w.address, 4, mETH),
      account(w.address, 5, stray(5)),
      account(w.address, 6, stray(6)),
      account(w.address, 7, stray(7)),
      account(w.address, 8, stray(8)),
    );
    await switchOn();

    // The owner may close all eight by hand.
    const listed = await call<TokenAccounts>("GET", `/api/wallets/${w.id}/token-accounts`);
    expect(listed.body.accounts.filter((a) => a.closable)).toHaveLength(8);
    expect((await pass())!.params.accounts).toEqual([hex(8)]);
  });

  it("keeps the account of a token an open buy moves", async () => {
    const w = await keyedWallet();
    clock += 2 * RECLAIM_IDLE_MS; // long idle by the clock: only the open buy holds it
    trade(w, stray(1), { status: "submitted" });
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    expect(await pass()).toBeUndefined();
  });

  it("lets a traded token go once it has been idle for a week", async () => {
    const w = await keyedWallet();
    trade(w, stray(1));
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    clock += RECLAIM_IDLE_MS - 60_000;
    expect(await pass()).toBeUndefined();
    clock += RECLAIM_EVERY_MS;
    expect((await pass())!.params.accounts).toEqual([hex(1)]);
  });

  it("leaves watch-only and paused wallets alone", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    expect((await call("PATCH", `/api/wallets/${w.id}`, { enabled: false })).status).toBe(200);
    expect(await pass()).toBeUndefined();
  });
});

describe("when it is worth the fee", () => {
  it("states the rule: the rent returned is at least 20 times the fee", () => {
    expect(RECLAIM_MIN_RENT_TO_FEE).toBe(20n);
    expect(worthClosing(100_000n, 5_000n)).toBe(true);
    expect(worthClosing(99_999n, 5_000n)).toBe(false);
    expect(worthClosing(0n, 0n)).toBe(false);
  });

  it("queues nothing while the fee is too high for the rent, and reads the wallet again only a day later", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    fee = RENT / 20n + 1n;
    const list = vi.spyOn(app.chains.mock as unknown as { listTokenAccounts: () => unknown }, "listTokenAccounts");
    expect(await pass()).toBeUndefined();
    fee = FEE;
    clock += DAY - 60_000;
    expect(await pass()).toBeUndefined();
    expect(list).toHaveBeenCalledTimes(1);
    clock += 60_000;
    expect(await pass()).toBeDefined();
  });

  it("closes at most once a day per wallet, a restart included, and 20 accounts at a time with the most rent first", async () => {
    const w = await keyedWallet();
    const other = await keyedWallet("Other");
    const old = 2_039_280n;
    hold(w.address, ...Array.from({ length: 25 }, (_, i) => account(w.address, i + 1, stray(i + 1), i >= 22 ? { rentLamports: old } : {})));
    hold(other.address, account(other.address, 101, stray(101)));
    await switchOn();

    const first = await reclaimer.tick();
    expect(first.map((e) => e.walletId).sort()).toEqual([w.id, other.id].sort());
    const mine = first.find((e) => e.walletId === w.id)!;
    expect(mine.params.accounts as string[]).toHaveLength(20);
    expect((mine.params.accounts as string[]).slice(0, 3)).toEqual([hex(23), hex(24), hex(25)]);
    expect(mine.amountIn).toBe((3n * old + 17n * RENT).toString());
    expect((await app.executor.drive(mine.id)).status).toBe("confirmed");

    // Five are left. Nothing more today, from this reclaimer or from one started afresh.
    clock += DAY - 60_000;
    expect(await reclaimer.tick()).toEqual([]);
    reclaimer = newReclaimer();
    expect(await reclaimer.tick()).toEqual([]);
    expect(closes()).toHaveLength(2);
  });

  it("is not signed when, at signing, what is left no longer pays the fee", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    const e = (await pass())!;
    fee = RENT;
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e.id);
    expect(done.status).toBe("skipped");
    expect(done.error).toBe(`Not closed: the rent returned (${RENT}) is less than 20 times the network fee (${RENT})`);
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("a live transaction: the switches are asked again before the signature", () => {
  async function queued(): Promise<{ w: Wallet; e: ExecutionRow }> {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)), account(w.address, 2, stray(2)));
    await switchOn();
    return { w, e: (await pass())! };
  }

  it("is not queued during the emergency stop or while the vault is locked", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    app.store.updateSettings({ killSwitch: true });
    expect(await pass()).toBeUndefined();
    app.store.updateSettings({ killSwitch: false });
    app.vault.lock();
    expect(await pass()).toBeUndefined();
  });

  it("is not signed once the setting was switched off", async () => {
    const { e } = await queued();
    await turn(false);
    const sign = vi.spyOn(app.chains.mock, "sign");
    const done = await app.executor.drive(e.id);
    expect(done).toMatchObject({ status: "failed", error: "The automatic return of rent was switched off: not signed" });
    expect(sign).not.toHaveBeenCalled();
  });

  it("is not signed when the setting goes off after every earlier check: the last look inside the signing refuses", async () => {
    const { e } = await queued();
    const real = app.chains.mock.sign.bind(app.chains.mock);
    // The key is already open here; the driver asks beforeSign() once more before it uses it.
    const sign = vi.spyOn(app.chains.mock, "sign").mockImplementation(async (tx, key, opts) => {
      app.store.updateSettings({ reclaimRent: { enabled: false } });
      return real(tx, key, opts);
    });
    const done = await app.executor.drive(e.id);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(done).toMatchObject({ status: "failed", error: "The automatic return of rent was switched off: not signed", txs: [] });
  });

  it("waits out the emergency stop, unlike the owner's own close", async () => {
    const { e } = await queued();
    app.store.updateSettings({ killSwitch: true });
    const sign = vi.spyOn(app.chains.mock, "sign");
    const waiting = await app.executor.drive(e.id, 3);
    expect(waiting.status).toBe("pending");
    expect(sign).not.toHaveBeenCalled();
    app.store.updateSettings({ killSwitch: false });
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
  });

  it("waits for the vault", async () => {
    const { e } = await queued();
    app.vault.lock();
    const sign = vi.spyOn(app.chains.mock, "sign");
    expect((await app.executor.drive(e.id, 3)).status).toBe("pending");
    expect(sign).not.toHaveBeenCalled();
  });

  it("on a real network is queued only in live mode, and is not signed when live trading went off meanwhile", async () => {
    const w = await keyedWallet("Testnet", "sepolia");
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    // Paper mode: nothing to reclaim for real, so nothing is queued (no simulated close either).
    expect(await pass()).toBeUndefined();
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    reclaimer = newReclaimer();
    const e = (await pass())!;
    expect(e).toMatchObject({ mode: "live", chain: "sepolia" });
    expect(e.params.runMode).toBe("live");

    app.store.updateSettings({ tradingMode: "paper" });
    const sign = vi.spyOn(testnet, "sign");
    const done = await app.executor.drive(e.id);
    expect(done).toMatchObject({ status: "skipped", error: "Not closed: live trading is off", txs: [] });
    expect(sign).not.toHaveBeenCalled();
  });

  it("on a real network in live mode signs once, with the signed transaction stored before it is sent", async () => {
    const w = await keyedWallet("Testnet", "sepolia");
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    const e = (await pass())!;
    const sign = vi.spyOn(testnet, "sign");
    let storedAtSend: unknown;
    const send = testnet.broadcast.bind(testnet);
    const broadcast = vi.spyOn(testnet, "broadcast").mockImplementation(async (signed) => {
      storedAtSend ??= app.store.getExecution(e.id)!.txs.map((t) => [t.signed.hash, t.state]);
      // The first send is lost: the stored transaction is sent again, never signed again.
      if (broadcast.mock.calls.length === 1) throw new Error("fetch failed");
      return send(signed);
    });

    const done = await app.executor.drive(e.id, 20);

    expect(done.status).toBe("confirmed");
    expect(sign).toHaveBeenCalledTimes(1);
    expect(broadcast.mock.calls.length).toBeGreaterThan(1);
    expect(storedAtSend).toEqual([[done.txs[0]!.signed.hash, "signed"]]);
    expect(new Set(broadcast.mock.calls.map(([s]) => s.hash))).toEqual(new Set([done.txs[0]!.signed.hash]));
  });
});

describe("what happened since it was queued", () => {
  it("leaves out an account that received tokens, and one whose token arrived as a deposit, and says so", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)), account(w.address, 2, mETH), account(w.address, 3, stray(3)));
    await switchOn();
    const e = (await pass())!;
    expect(e.params.accounts).toEqual([hex(1), hex(2), hex(3)]);
    // Meanwhile tokens land in the first, and a deposit of the second's token was credited and already bought with.
    hold(w.address, account(w.address, 1, stray(1), { amount: 7n, block: "balance" }), account(w.address, 2, mETH), account(w.address, 3, stray(3)));
    app.chains.mock.injectDeposit(w.address, mETH, 5n);
    await app.monitor.tick("mock");

    const done = await app.executor.drive(e.id);

    expect(done.status).toBe("confirmed");
    expect(built).toEqual([{ wallet: w.address, accounts: [hex(3)] }]);
    expect(app.store.getExecution(e.id)!.params.note).toBe(
      "Left out 2 of 3 account(s): it still holds tokens; the wallet has received this token as a deposit",
    );
  });

  it("when the chain refuses the close (tokens landed after the signature), it fails once, is not signed again and nothing is credited", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    const e = (await pass())!;
    const credits = app.store.db.prepare("SELECT COUNT(*) n FROM credits").get() as { n: number };
    app.chains.mock.failNextTxs = 1;
    const sign = vi.spyOn(app.chains.mock, "sign");

    const done = await app.executor.drive(e.id, 10);

    expect(done.status).toBe("failed");
    expect(sign).toHaveBeenCalledTimes(1);
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM credits").get()).toEqual(credits);
    // The day's one try is used: the next look is tomorrow.
    expect(await pass()).toBeUndefined();
  });
});

describe("a close that waits claims nothing of the wallet (review A1)", () => {
  const free = async (w: Wallet) => BigInt((await walletResiduals(app, app.store.getWallet(w.id)!, [NATIVE])).assets.find((a) => a.asset === NATIVE)!.free);
  const untouched = (w: Wallet) => {
    expect(flyingOn(app.store, w.id).get(NATIVE) ?? 0n).toBe(0n);
    expect(walletClaims(app.store, w.id).get(NATIVE) ?? 0n).toBe(0n);
    expect(inMotion(app.store, w.id)).toBe(false);
  };

  it("the engine's own, held by the emergency stop: the rent it will return is not money in flight, and the wallet is not in motion", async () => {
    const w = await keyedWallet();
    const before = await free(w);
    hold(w.address, ...Array.from({ length: 20 }, (_, i) => account(w.address, i + 1, stray(i + 1), { rentLamports: 2_039_280n })));
    await switchOn();
    const e = (await pass())!;
    expect(e.amountIn).toBe((20n * 2_039_280n).toString());
    app.store.updateSettings({ killSwitch: true });
    expect((await app.executor.drive(e.id, 3)).status).toBe("pending");
    untouched(w);
    expect(await free(w)).toBe(before);
  });

  it("the owner's own, waiting for the vault: the same", async () => {
    const w = await keyedWallet();
    const before = await free(w);
    hold(w.address, account(w.address, 1, stray(1)));
    const res = await call<{ executions: { id: string }[] }>("POST", `/api/wallets/${w.id}/close-token-accounts`, { idempotencyKey: "review-a1-button" });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    app.vault.lock();
    expect((await app.executor.drive(res.body.executions[0]!.id, 3)).status).toBe("pending");
    untouched(w);
    expect(await free(w)).toBe(before);
  });

  it("once its transaction is signed the wallet is in motion, so a balance read then is not compared: the rent on its way is no lost deposit", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    const e = (await pass())!;
    let duringSend: boolean | undefined;
    const send = app.chains.mock.broadcast.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "broadcast").mockImplementation(async (signed) => {
      duringSend = inMotion(app.store, w.id);
      return send(signed);
    });
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
    expect(duringSend).toBe(true);
    expect(flyingOn(app.store, w.id).get(NATIVE) ?? 0n).toBe(0n);
  });

  it("the engine's own does not wait for days: held for more than a day it ends, and the next look decides afresh", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, stray(1)));
    await switchOn();
    const e = (await pass())!;
    app.store.updateSettings({ killSwitch: true });
    expect((await app.executor.drive(e.id, 3)).status).toBe("pending");
    app.store.db.prepare("UPDATE executions SET created_at = ? WHERE id = ?").run(new Date(Date.now() - RECLAIM_EVERY_MS - 60_000).toISOString(), e.id);
    app.store.updateSettings({ killSwitch: false });
    const sign = vi.spyOn(app.chains.mock, "sign");
    expect(await app.executor.drive(e.id)).toMatchObject({
      status: "skipped",
      error: "Not closed: it waited more than a day; the accounts are looked at again",
    });
    expect(sign).not.toHaveBeenCalled();
    reclaimer = newReclaimer();
    expect((await pass())!.params.accounts).toEqual([hex(1)]);
  });
});
