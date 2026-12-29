import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE, type CloseTokenAccountsResult, type Execution, type Strategy, type TokenAccounts, type Wallet } from "@diversify/shared";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS, MockDriver } from "../src/chains/mock/driver.ts";
import { ChainRegistry } from "../src/chains/registry.ts";
import type { PreparedTx, TokenAccountInfo } from "../src/chains/types.ts";
import { loadConfig } from "../src/config.ts";

// Reclaiming the rent of empty token accounts, through the API and the executor. The simulator chain stands in for Solana: it is
// given the token-account methods here (the driver's own are tested against a fake RPC in test/solana/close-accounts.test.ts).

const [mUSD, mBTC, mETH] = MOCK_TOKENS.map((t) => t.address) as [string, string, string];
const PASSWORD = "correct horse battery staple";
const RENT = 2_039_280n;
const FEE = 5_000n;
const hex = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;

type Err = { error: string; message: string };
let dir: string;
let app: App;
let server: FastifyInstance;
/** The accounts the fake chain reports, per wallet address. */
let chain: Map<string, TokenAccountInfo[]>;
let built: { wallet: string; accounts: string[] }[];
/** Sepolia's code path (paper mode, live switches) served by a second simulator, with no network. */
let testnet: MockDriver;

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

/** Gives a simulator Solana's token-account surface over `chain`: two accounts to a transaction, so the chunking shows. */
function installTokenAccounts(mock: MockDriver): void {
  Object.assign(mock, {
    closeAccountsPerTx: 2,
    listTokenAccounts: async (wallet: string) => chain.get(wallet) ?? [],
    estimateCloseAccountsFee: async () => FEE,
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
async function apiKey(scope: "read" | "control" | "admin"): Promise<Record<string, string>> {
  const res = await call<{ secret: string }>("POST", "/api/api-keys", { name: `${scope} agent`, scope });
  expect(res.status).toBe(200);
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
const list = (id: string, headers?: Record<string, string>) => call<TokenAccounts & Err>("GET", `/api/wallets/${id}/token-accounts`, undefined, headers);
const close = (id: string, body: { accounts?: string[]; idempotencyKey?: string }, headers?: Record<string, string>) =>
  call<CloseTokenAccountsResult & Err>(
    "POST",
    `/api/wallets/${id}/close-token-accounts`,
    { idempotencyKey: `key-${Math.random().toString(36).slice(2)}`, ...body },
    headers,
  );
/** In the order they were queued (the list is newest first). */
const closeExecutions = () => app.store.listExecutions({ kind: "close_accounts", limit: 100, offset: 0 }).items.toReversed();

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-close-accounts-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,sepolia", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  testnet = new MockDriver();
  vi.spyOn(app.chains, "get").mockImplementation((c) => (c === "sepolia" ? testnet : ChainRegistry.prototype.get.call(app.chains, c)));
  vi.stubGlobal("fetch", (input: unknown) => {
    throw new Error(`no network in this test: fetch ${String(input)}`);
  });
  // The route starts an executor pass in the background; here each test decides what runs.
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  chain = new Map();
  built = [];
  installTokenAccounts(app.chains.mock);
  installTokenAccounts(testnet);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("GET /api/wallets/:id/token-accounts", () => {
  it("says which accounts can be closed and why the others can't, and what closing the rest returns", async () => {
    const w = await keyedWallet();
    await strategyBuying(w, mBTC);
    app.store.insertExecution({
      kind: "manual_buy",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: mETH,
      amountIn: "1000",
      toAddress: null,
    });
    hold(
      w.address,
      account(w.address, 1, "0x00000000000000000000000000000000000000f1"),
      account(w.address, 2, mUSD, { amount: 7n, block: "balance" }),
      account(w.address, 3, mBTC),
      account(w.address, 4, mETH),
      account(w.address, 5, "0x00000000000000000000000000000000000000f2", { block: "withheld_fees", hasWithheldFees: true }),
      account(w.address, 6, "0x00000000000000000000000000000000000000f3", { program: "token-2022", rentLamports: 2_500_000n }),
    );
    const res = await list(w.id);

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // Closable ones first, in the driver's order.
    expect(res.body.accounts.map((a) => [a.account, a.closable, a.reason, a.note])).toEqual([
      [hex(1), true, null, null],
      [hex(6), true, null, null],
      [hex(2), false, "balance", null],
      [hex(3), false, "strategy", "Stack"],
      [hex(4), false, "execution", expect.any(String)],
      [hex(5), false, "withheld_fees", null],
    ]);
    expect(res.body.accounts.find((a) => a.account === hex(6))).toMatchObject({ program: "token-2022", rentLamports: "2500000" });
    expect(res.body.accounts[0]).toMatchObject({ mint: "0x00000000000000000000000000000000000000f1", rentLamports: RENT.toString(), symbol: null });
    expect(res.body).toMatchObject({ walletId: w.id, chain: "mock", perTransaction: 2, feePerTransaction: "5000" });
    // Two closable accounts fit one transaction.
    expect(res.body.summary).toMatchObject({ accounts: 2, transactions: 1, rentLamports: (RENT + 2_500_000n).toString(), feeLamports: "5000" });
    expect(res.body.summary.rentSol).toBe("0.00000000000453928"); // the simulator's coin has 18 decimals
  });

  it("is open to a read key, and refuses a wallet on a chain without token accounts", async () => {
    const w = await keyedWallet();
    expect((await list(w.id, await apiKey("read"))).status).toBe(200);
    expect((await list("nope")).status).toBe(404);
    delete (app.chains.mock as { listTokenAccounts?: unknown }).listTokenAccounts;
    const res = await list(w.id);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("unsupported_chain");
  });

  it("answers 502 when the chain can't be read", async () => {
    const w = await keyedWallet();
    vi.spyOn(app.chains.mock as never as { listTokenAccounts: () => Promise<never> }, "listTokenAccounts").mockRejectedValue(new Error("rpc down"));
    const res = await list(w.id);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe("rpc_error");
  });

  it("counts a strategy that is switched off, a rotation's baskets, the stablecoin of a cash share, and the pay-with tokens", async () => {
    const w = await keyedWallet();
    const cash = await call<{ id: string }>("POST", "/api/baskets", {
      name: "Cash",
      chain: "mock",
      items: [
        { token: "cash", weightBps: 5000 },
        { token: mETH, weightBps: 5000 },
      ],
    });
    const paying = await call<Strategy>("POST", "/api/strategies", {
      name: "Pays in mBTC",
      enabled: false,
      walletId: w.id,
      percentBps: 5000,
      triggerAssets: [mBTC, "*"],
      allocation: { mode: "basket", basketId: cash.body.id },
    });
    expect(paying.status, JSON.stringify(paying.body)).toBe(200);
    hold(
      w.address,
      account(w.address, 1, mUSD),
      account(w.address, 2, mBTC),
      account(w.address, 3, mETH),
      account(w.address, 4, "0x00000000000000000000000000000000000000f1"),
    );
    const res = await list(w.id);
    expect(res.body.accounts.map((a) => [a.account, a.reason, a.note])).toEqual([
      [hex(4), null, null],
      [hex(1), "strategy", "Pays in mBTC"], // the cash share is kept in the chain's stablecoin
      [hex(2), "strategy", "Pays in mBTC"],
      [hex(3), "strategy", "Pays in mBTC"],
    ]);
  });

  it("stops protecting a token once the strategy that buys it is closed", async () => {
    const w = await keyedWallet();
    const s = await strategyBuying(w, mBTC);
    hold(w.address, account(w.address, 1, mBTC));
    expect((await list(w.id)).body.accounts[0]).toMatchObject({ closable: false, reason: "strategy", note: "Stack" });

    app.store.setStrategyLifecycle(s.id, "archived");

    expect((await list(w.id)).body.accounts[0]).toMatchObject({ closable: true, reason: null });
  });

  it("counts what another wallet's strategy delivers to this wallet, and leaves other wallets' strategies out", async () => {
    const mine = await keyedWallet("Mine");
    const other = await keyedWallet("Other");
    const book = await call("POST", "/api/address-book", { chain: "mock", address: mine.address, label: "Mine", password: PASSWORD });
    expect(book.status, JSON.stringify(book.body)).toBe(200);
    const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
    const sends = await call<Strategy>("POST", "/api/strategies", {
      name: "Sends to Mine",
      enabled: true,
      walletId: other.id,
      percentBps: 5000,
      triggerAssets: [NATIVE],
      allocation: { mode: "basket", basketId: basket.body.id },
      destination: { mode: "forward", address: mine.address, delivery: "forward" },
    });
    expect(sends.status, JSON.stringify(sends.body)).toBe(200);
    hold(mine.address, account(mine.address, 1, mBTC), account(mine.address, 2, mETH));
    hold(other.address, account(other.address, 3, mETH));

    expect((await list(mine.id)).body.accounts.map((a) => [a.account, a.reason, a.note])).toEqual([
      [hex(2), null, null],
      [hex(1), "strategy", "Sends to Mine"],
    ]);
    // The wallet that sends doesn't keep an account of the token it forwards: it buys to itself, then sends; that account is its own.
    expect((await list(other.id)).body.accounts.map((a) => [a.account, a.reason])).toEqual([[hex(3), null]]);
  });
});

describe("POST /api/wallets/:id/close-token-accounts", () => {
  it("is for the owner: every API key is refused, whatever its scope, and nothing is queued", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await close(w.id, {}, await apiKey(scope));
      expect(res.status, scope).toBe(403);
      expect(res.body.error, scope).toBe("forbidden");
    }
    expect(closeExecutions()).toHaveLength(0);
    expect((await close(w.id, {})).status).toBe(200);
  });

  it("queues the closable accounts of the wallet, as few transactions as fit, and starts the executor", async () => {
    const w = await keyedWallet();
    hold(
      w.address,
      ...[1, 2, 3, 4, 5].map((n) => account(w.address, n, `0x${n.toString(16).padStart(40, "f")}`)),
      account(w.address, 6, mUSD, { amount: 5n, block: "balance" }),
    );
    const res = await close(w.id, { idempotencyKey: "close-all-0001" });

    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.executions.map((e) => [e.kind, e.status, e.mode, e.walletId, e.chain, e.assetIn, e.amountIn, e.toAddress])).toEqual([
      ["close_accounts", "pending", "paper", w.id, "mock", NATIVE, (2n * RENT).toString(), null],
      ["close_accounts", "pending", "paper", w.id, "mock", NATIVE, (2n * RENT).toString(), null],
      ["close_accounts", "pending", "paper", w.id, "mock", NATIVE, RENT.toString(), null],
    ]);
    expect(closeExecutions().map((e) => e.params)).toEqual([
      { accounts: [hex(1), hex(2)], runMode: "paper", idempotencyKey: "close-all-0001", part: 1, parts: 3 },
      { accounts: [hex(3), hex(4)], runMode: "paper", idempotencyKey: "close-all-0001", part: 2, parts: 3 },
      { accounts: [hex(5)], runMode: "paper", idempotencyKey: "close-all-0001", part: 3, parts: 3 },
    ]);
    expect(res.body.summary).toMatchObject({ accounts: 5, transactions: 3, rentLamports: (5n * RENT).toString(), feeLamports: (3n * FEE).toString() });
    expect(app.executor.tick).toHaveBeenCalled();
    expect(app.store.listEvents({ type: "close_accounts", limit: 1 })[0]).toMatchObject({
      level: "warn",
      message: "Closing 5 token accounts on Deposits; the rent returns to the wallet",
    });
  });

  it("closes only the accounts that were named, in the order the wallet lists them", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD), account(w.address, 2, mBTC), account(w.address, 3, "0x00000000000000000000000000000000000000f1"));
    const res = await close(w.id, { accounts: [hex(3), hex(3)] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(closeExecutions().map((e) => e.params.accounts)).toEqual([[hex(3)]]);
  });

  it("refuses an address that isn't one of the wallet's own, one that can't be closed, and a request with nothing to close", async () => {
    const mine = await keyedWallet("Mine");
    const other = await keyedWallet("Other");
    await strategyBuying(mine, mBTC);
    hold(mine.address, account(mine.address, 1, mUSD), account(mine.address, 2, mUSD, { amount: 9n, block: "balance" }), account(mine.address, 3, mBTC));
    hold(other.address, account(other.address, 4, mUSD));

    const foreign = await close(mine.id, { accounts: [hex(1), hex(4)] });
    expect(foreign.status).toBe(400);
    expect(foreign.body.error).toBe("unknown_account");
    const held = await close(mine.id, { accounts: [hex(2)] });
    expect(held).toMatchObject({ status: 409, body: { error: "not_closable", message: `${hex(2)} can't be closed: it still holds tokens` } });
    const wanted = await close(mine.id, { accounts: [hex(3)] });
    expect(wanted).toMatchObject({ status: 409, body: { error: "not_closable" } });
    expect(wanted.body.message).toContain("a strategy still buys, pays with or delivers this token (Stack)");
    expect((await close("nope", {})).status).toBe(404);

    hold(mine.address, account(mine.address, 2, mUSD, { amount: 9n, block: "balance" }));
    expect(await close(mine.id, {})).toMatchObject({ status: 409, body: { error: "nothing_to_close" } });
    expect(closeExecutions()).toHaveLength(0);
  });

  it("has no way to name a destination: the body takes accounts and a key, and nothing else", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const res = await close(w.id, { destination: hex(99), to: hex(99) } as never);
    expect(res.status).toBe(200);
    expect(closeExecutions()[0]!.toAddress).toBeNull();
    expect(JSON.stringify(closeExecutions()[0]!.params)).not.toContain(hex(99));
  });

  it("queues nothing when the trading mode changed while the accounts were read", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mBTC));
    Object.assign(app.chains.mock, {
      listTokenAccounts: async (wallet: string) => {
        app.store.updateSettings({ tradingMode: "live" });
        return chain.get(wallet) ?? [];
      },
    });
    const res = await close(w.id, {});
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("mode_changed");
    expect(app.store.listExecutions({ limit: 10, offset: 0 }).total).toBe(0);
  });

  it("refuses a watch-only wallet, a paused one, and a malformed request", async () => {
    const w = await keyedWallet();
    const watch = await call<Wallet>("POST", "/api/wallets", { mode: "watch", chain: "mock", label: "Watched", address: hex(77) });
    hold(watch.body.address, account(watch.body.address, 1, mUSD));
    hold(w.address, account(w.address, 2, mUSD));
    expect(await close(watch.body.id, {})).toMatchObject({ status: 400, body: { error: "watch_only" } });
    expect((await call("PATCH", `/api/wallets/${w.id}`, { enabled: false })).status).toBe(200);
    expect(await close(w.id, {})).toMatchObject({ status: 409, body: { error: "wallet_disabled" } });
    expect((await call("POST", `/api/wallets/${w.id}/close-token-accounts`, {})).status).toBe(400);
    expect((await close(w.id, { idempotencyKey: "short" })).status).toBe(400);
    expect((await close(w.id, { accounts: [] })).status).toBe(400);
    expect(closeExecutions()).toHaveLength(0);
  });

  describe("idempotency", () => {
    it("queues the work once for a key, however often it is asked, and answers with what was queued", async () => {
      const w = await keyedWallet();
      hold(w.address, account(w.address, 1, mUSD), account(w.address, 2, mBTC), account(w.address, 3, mETH));
      const first = await close(w.id, { idempotencyKey: "same-key-0001" });
      // The chain moved on meanwhile: a repeat still returns the first answer instead of failing or queueing again.
      hold(w.address);
      const again = await close(w.id, { idempotencyKey: "same-key-0001" });
      const withSet = await close(w.id, { idempotencyKey: "same-key-0001", accounts: [hex(3), hex(1), hex(2)] });

      expect(first.status).toBe(200);
      expect(again.body).toEqual(first.body);
      expect(withSet.body).toEqual(first.body);
      expect(closeExecutions()).toHaveLength(2);
    });

    it("refuses a key that was used for other accounts, and keeps keys apart per wallet", async () => {
      const a = await keyedWallet("A");
      const b = await keyedWallet("B");
      hold(a.address, account(a.address, 1, mUSD), account(a.address, 2, mBTC));
      hold(b.address, account(b.address, 3, mUSD));
      expect((await close(a.id, { idempotencyKey: "shared-key-001", accounts: [hex(1)] })).status).toBe(200);
      expect(await close(a.id, { idempotencyKey: "shared-key-001", accounts: [hex(2)] })).toMatchObject({
        status: 409,
        body: { error: "idempotency_conflict" },
      });
      // The same key on another wallet is another request.
      expect((await close(b.id, { idempotencyKey: "shared-key-001" })).status).toBe(200);
      expect(closeExecutions()).toHaveLength(2);
    });

    it("also when two requests with one key are in flight together", async () => {
      const w = await keyedWallet();
      hold(w.address, account(w.address, 1, mUSD));
      const [x, y] = await Promise.all([close(w.id, { idempotencyKey: "racing-key-001" }), close(w.id, { idempotencyKey: "racing-key-001" })]);
      expect([x.status, y.status]).toEqual([200, 200]);
      expect(x.body.executions.map((e) => e.id)).toEqual(y.body.executions.map((e) => e.id));
      expect(closeExecutions()).toHaveLength(1);
    });
  });
});

describe("running a close execution", () => {
  const queue = async (w: Wallet, accounts: string[], over: Record<string, unknown> = {}): Promise<Execution> => {
    const res = await close(w.id, { accounts, ...over });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.executions[0]!;
  };

  it("builds, simulates, signs and sends one transaction, and confirms it with the rent as its result", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD), account(w.address, 2, mBTC));
    const e = await queue(w, [hex(1), hex(2)]);
    const sign = vi.spyOn(app.chains.mock, "sign");
    const status = vi.spyOn(app.chains.mock, "getTxStatus");

    const done = await app.executor.drive(e.id);

    expect(done).toMatchObject({ status: "confirmed", kind: "close_accounts", route: "Close 2 token accounts", amountIn: (2n * RENT).toString(), error: null });
    expect(built).toEqual([{ wallet: w.address, accounts: [hex(1), hex(2)] }]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(done.txs.map((t) => [t.label, t.state])).toEqual([["close-accounts", "confirmed"]]);
    // The rent that came back is read as the coin the wallet gained.
    expect(status).toHaveBeenCalledWith(expect.anything(), { owner: w.address, asset: NATIVE });
    // Not a buy: nothing is forwarded, and the daily caps don't see it.
    expect(app.store.childExecutions([e.id])).toEqual([]);
    expect(app.store.spentTodayUsd()).toBe(0);
  });

  it("goes on during the emergency stop: it spends nothing but the fee", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    app.store.updateSettings({ killSwitch: true });
    expect((await app.executor.drive(e.id)).status).toBe("confirmed");
  });

  it("leaves out what turned unclosable since it was queued, and says so", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD), account(w.address, 2, mBTC), account(w.address, 3, mETH));
    Object.assign(app.chains.mock, { closeAccountsPerTx: 3 });
    const e = await queue(w, [hex(1), hex(2), hex(3)]);
    // Meanwhile: tokens arrive in the first, and a strategy takes up the third.
    hold(w.address, account(w.address, 1, mUSD, { amount: 3n, block: "balance" }), account(w.address, 2, mBTC), account(w.address, 3, mETH));
    await strategyBuying(w, mETH);

    const done = await app.executor.drive(e.id);

    expect(done.status).toBe("confirmed");
    expect(built).toEqual([{ wallet: w.address, accounts: [hex(2)] }]);
    expect(done.amountIn).toBe(RENT.toString());
    expect(app.store.getExecution(e.id)!.params).toMatchObject({ accounts: [hex(2)] });
    expect(publicNote(done.id)).toBe("Left out 2 of 3 account(s): it still holds tokens; a strategy still buys, pays with or delivers this token");
  });

  it("is skipped, with nothing built, when nothing is left to close", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    hold(w.address, account(w.address, 1, mUSD, { amount: 1n, block: "balance" }));
    const sign = vi.spyOn(app.chains.mock, "sign");

    const done = await app.executor.drive(e.id);

    expect(done).toMatchObject({ status: "skipped", error: "Nothing left to close: it still holds tokens" });
    expect(built).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  it("never closes an account of another wallet, even when the execution names it", async () => {
    const mine = await keyedWallet("Mine");
    const other = await keyedWallet("Other");
    hold(mine.address, account(mine.address, 1, mUSD));
    hold(other.address, account(other.address, 9, mUSD));
    const forged = app.store.insertExecution({
      kind: "close_accounts",
      mode: "paper",
      status: "pending",
      chain: "mock",
      walletId: mine.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: null,
      amountIn: RENT.toString(),
      toAddress: null,
      params: { accounts: [hex(9)], idempotencyKey: "forged-key-001" },
    })!;
    const sign = vi.spyOn(app.chains.mock, "sign");

    const done = await app.executor.drive(forged.id);

    expect(done).toMatchObject({ status: "skipped" });
    expect(done.error).toContain("not one of this wallet's token accounts");
    expect(built).toEqual([]);
    expect(sign).not.toHaveBeenCalled();
  });

  it("keeps the account of a token an open buy moves, and closes the rest", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD), account(w.address, 2, mBTC));
    const e = await queue(w, [hex(1), hex(2)]);
    app.store.insertExecution({
      kind: "manual_buy",
      mode: "paper",
      status: "submitted",
      chain: "mock",
      walletId: w.id,
      depositId: null,
      strategyId: null,
      parentId: null,
      assetIn: NATIVE,
      assetOut: mBTC,
      amountIn: "1000",
      toAddress: null,
    });
    const done = await app.executor.drive(e.id);
    expect(done.status).toBe("confirmed");
    expect(built).toEqual([{ wallet: w.address, accounts: [hex(1)] }]);
  });

  it("signs nothing when the driver's own check refuses the transaction", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({
      ok: false,
      error: "Safety check failed: An account close sends the rent or takes its authority from someone else",
      fee: null,
      amountOut: null,
    });
    const sign = vi.spyOn(app.chains.mock, "sign");

    const done = await app.executor.drive(e.id);

    expect(done.status).toBe("failed");
    expect(done.error).toContain("Simulation failed (close-accounts): Safety check failed");
    expect(sign).not.toHaveBeenCalled();
  });

  it("is a failure, not a retry loop, on a chain without token accounts", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    delete (app.chains.mock as { buildCloseAccounts?: unknown }).buildCloseAccounts;
    expect(await app.executor.drive(e.id)).toMatchObject({ status: "failed", error: "This network has no token accounts to close" });
  });

  it("waits for the coin when the wallet has none for the fee", async () => {
    const w = await keyedWallet();
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    vi.spyOn(app.chains.mock, "simulate").mockResolvedValue({ ok: false, error: "insufficient funds for gas", fee: null, amountOut: null });
    const waiting = await app.executor.drive(e.id, 3);
    expect(waiting.status).toBe("pending");
    expect(waiting.error).toContain("Waiting for MOCK");
  });

  it("on a real network's paper mode, simulates and records the result without signing", async () => {
    const w = await keyedWallet("Testnet", "sepolia");
    hold(w.address, account(w.address, 1, mUSD));
    const e = await queue(w, [hex(1)]);
    const sign = vi.spyOn(testnet, "sign");
    const simulate = vi.spyOn(testnet, "simulate");

    const done = await app.executor.drive(e.id);

    expect(done).toMatchObject({ status: "confirmed", mode: "paper", actualOut: RENT.toString(), chain: "sepolia" });
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(sign).not.toHaveBeenCalled();
    expect(done.txs).toEqual([]);
  });

  it("one confirmed live is not recorded as done after live trading was switched off", async () => {
    const w = await keyedWallet("Testnet", "sepolia");
    hold(w.address, account(w.address, 1, mUSD));
    (app.config as { allowLive: boolean }).allowLive = true;
    app.store.updateSettings({ tradingMode: "live" });
    const e = await queue(w, [hex(1)]);
    expect(e.mode).toBe("live");
    app.store.updateSettings({ tradingMode: "paper" });
    const sign = vi.spyOn(testnet, "sign");

    expect(await app.executor.drive(e.id)).toMatchObject({
      status: "failed",
      error: "Live trading is off, so this was not signed; nothing was sent",
      actualOut: null,
      txs: [],
    });
    expect(sign).not.toHaveBeenCalled();
  });
});

function publicNote(id: string): string | null {
  const note = app.store.getExecution(id)?.params.note;
  return typeof note === "string" ? note : null;
}
