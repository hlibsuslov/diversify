import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiKeyCreated, CLOSE_CONFIRMATION, type ConvertPreview, NATIVE, type SendPreview, type Wallet } from "@diversify/shared";
import type { z } from "zod";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { insertBridgeOp } from "../src/db/bridge-store.ts";

// Every route here reads the chain between the request and the row it queues. A wallet removed in between (ADR 0029) has no key any more:
// nothing is queued on it, and nothing is sent to it.

const [mUSD, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const amount = "50000000";

let dir: string;
let app: App;
let server: FastifyInstance;
let w: Wallet;
let savings: Wallet;
let remove: Wallet | null;
let clockSetBack: boolean;
const queued = () => app.store.listExecutions({ limit: 10, offset: 0 }).total;

const request = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
  server.inject({ method: method as "POST", url, payload: body as object, headers });
async function call<T = unknown>(method: string, url: string, body?: unknown, headers?: Record<string, string>) {
  const res = await request(method, url, body, headers);
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(200);
  return res.json() as T;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-wallet-removed-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  await call("POST", "/api/vault/init", { password: PASSWORD });
  [w, savings] = [await generate("Deposits"), await generate("Savings")];
  app.chains.mock.injectDeposit(w.address, NATIVE, 10n ** 18n);
  app.chains.mock.injectDeposit(w.address, mUSD, 1_000_000_000n);
  await call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD });
  remove = null;
  clockSetBack = false;
  const { mock } = app.chains;
  for (const method of ["getBalance", "estimateTransferFee", "getHead"] as const) {
    const real = mock[method].bind(mock) as (...args: unknown[]) => Promise<never>;
    vi.spyOn(mock, method).mockImplementation(async (...args: unknown[]) => {
      const answer = await real(...args);
      if (remove) {
        const { id } = remove;
        remove = null;
        if (clockSetBack) vi.setSystemTime(Date.now() - 3_600_000);
        await call("DELETE", `/api/wallets/${id}`);
      }
      return answer;
    });
  }
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const generate = (label: string) => call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label });

async function refused(url: string, body: unknown, opts: { gone?: Wallet | undefined; method?: "PUT"; headers?: Record<string, string> } = {}) {
  // Undefined when given: it is gone already.
  const gone = "gone" in opts ? opts.gone : w;
  const headers = opts.headers ?? {};
  remove = gone ?? null;
  const before = queued();
  const res = await request(opts.method ?? "POST", url, body, headers);
  if (gone) expect(app.store.getWallet(gone.id)).toBeNull();
  expect([res.statusCode, res.json()]).toEqual([409, { error: "wallet_removed", message: "This wallet was removed; nothing was changed" }]);
  expect(queued()).toBe(before);
}

it("a withdrawal", () => refused("/api/withdraw", { walletId: w.id, asset: mUSD, amount, to: COLD, confirm: true }));

it("a manual trade", () => refused("/api/trade/execute", { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: amount, confirm: true }));

it("a conversion", async () => {
  const inputs = [{ asset: mUSD, amount }];
  const p = await call<ConvertPreview>("POST", "/api/convert/preview", { walletId: w.id, asset: mBTC, to: { kind: "self" }, inputs });
  await refused("/api/convert/execute", { ...p.confirmation!, groupId: "group-abcdefgh", confirm: true, acknowledgeLive: true });
});

it("a send by an API key", async () => {
  const { secret } = await call<z.infer<typeof ApiKeyCreated>>("POST", "/api/api-keys", { name: "agent", scope: "full", password: PASSWORD });
  const headers = { authorization: `Bearer ${secret}` };
  const to = { kind: "address", address: COLD };
  const p = await call<SendPreview>("POST", "/api/send/preview", { walletId: w.id, asset: mUSD, amount, to }, headers);
  await refused("/api/send/execute", { ...p.confirmation!, idempotencyKey: "intent-abcdefgh", confirm: true }, { headers });
});

it.each(["from", "to"] as const)("an approved transfer, when the wallet it goes %s is removed: it stays pending", async (end) => {
  await bookSavings();
  const assets = [{ asset: mUSD, amount }];
  const { id } = await call<{ id: string }>("POST", "/api/transfer-requests", { fromWalletId: w.id, toWalletId: savings.id, assets });
  await refused(`/api/transfer-requests/${id}/approve`, { confirm: true }, { gone: end === "from" ? w : savings });
  expect(await call("GET", `/api/transfer-requests/${id}`)).toMatchObject({ status: "pending" });
});

/** In the address book too: then nothing later would stop a transfer to the address whose key is gone. */
const bookSavings = () => call("POST", "/api/address-book", { chain: "mock", address: savings.address, label: "Savings", password: PASSWORD });

it("a withdrawal to it", async () => {
  await bookSavings();
  const body = { walletId: w.id, asset: mUSD, amount, to: savings.address, confirm: true };
  await refused("/api/withdraw", body, { gone: savings });
  // Asked for afterwards, it is a payment to an address of the book like any other.
  await call("POST", "/api/withdraw", body);
});

it("a manual trade paid to it", async () => {
  await bookSavings();
  const body = { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: amount, to: savings.address, delivery: "direct_or_forward", confirm: true };
  await refused("/api/trade/execute", body, { gone: savings });
});

it.each(["/api/withdraw", "/api/trade/execute"])("%s to it, when the clock was set back in between", async (url) => {
  await bookSavings();
  clockSetBack = true;
  const trade = { assetIn: mUSD, assetOut: mBTC, amountIn: amount, delivery: "direct_or_forward" };
  const body = url === "/api/withdraw" ? { asset: mUSD, amount } : trade;
  await refused(url, { ...body, walletId: w.id, to: savings.address, confirm: true }, { gone: savings });
});

describe.each(["a conversion", "a conversion by an API key", "a send by an API key"])("%s paid to it", (what) => {
  it.each(["while it is checked", "while it is checked, and the clock set back", "since its preview"])("removed %s", async (when) => {
    clockSetBack = when.endsWith("back");
    await bookSavings();
    const { secret } = await call<z.infer<typeof ApiKeyCreated>>("POST", "/api/api-keys", { name: "agent", scope: "full", password: PASSWORD });
    const headers: Record<string, string> = what === "a conversion" ? {} : { authorization: `Bearer ${secret}` };
    const to = { kind: "address", address: savings.address };
    const sends = what === "a send by an API key";
    const plan = sends
      ? await call<SendPreview>("POST", "/api/send/preview", { walletId: w.id, asset: mUSD, amount, to }, headers)
      : await call<ConvertPreview>("POST", "/api/convert/preview", { walletId: w.id, asset: mUSD, to, inputs: [{ asset: mUSD, amount }] }, headers);
    const id = sends ? { idempotencyKey: "intent-abcdefgh" } : { groupId: "group-abcdefgh" };
    const gone = when === "since its preview" ? undefined : savings;
    if (!gone) await call("DELETE", `/api/wallets/${savings.id}`);
    await refused(`/api/${sends ? "send" : "convert"}/execute`, { ...plan.confirmation!, ...id, confirm: true, acknowledgeLive: true }, { gone, headers });
  });
});

async function strategyBody() {
  const basket = await call<{ id: string }>("POST", "/api/baskets", { name: "B", chain: "mock", items: [{ token: mBTC, weightBps: 10_000 }] });
  const allocation = { mode: "basket", basketId: basket.id };
  return { name: "S", enabled: false, walletId: w.id, percentBps: 10_000, triggerAssets: [mUSD], allocation };
}

it.each(["POST", "PUT"] as const)("a strategy that sends what it buys to it, %s", async (method) => {
  await bookSavings();
  await app.monitor.tick("mock");
  const body = await strategyBody();
  const old = method === "PUT" ? await call<{ id: string }>("POST", "/api/strategies", body) : null;
  // An edit asks the network only about another wallet or chain.
  const other = await generate("Other");
  const sends = { ...body, ...(old ? { walletId: other.id } : {}), destination: { mode: "forward", address: savings.address } };
  if (old) await refused(`/api/strategies/${old.id}`, sends, { gone: savings, method: "PUT" });
  else await refused("/api/strategies", sends, { gone: savings });
  expect(app.store.listStrategies().map((s) => s.destination.mode)).toEqual(old ? ["hold"] : []);
});

it("a close that sends the pot to it: the strategy stays open", async () => {
  await bookSavings();
  const s = await call<{ id: string }>("POST", "/api/strategies", await strategyBody());
  app.store.addCredit({ strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount, note: null });
  await refused(`/api/strategies/${s.id}/close`, { pot: { action: "send", to: savings.address }, confirm: CLOSE_CONFIRMATION }, { gone: savings });
  expect(app.store.getStrategy(s.id)!.lifecycle).toBe("paused");
});

it("a retry of a transfer to it, asked for while it was here", async () => {
  await bookSavings();
  await call("POST", "/api/withdraw", { walletId: w.id, asset: mUSD, amount, to: savings.address, confirm: true });
  const { id } = app.store.listExecutions({ limit: 1, offset: 0 }).items[0]!;
  app.store.updateExecution(id, { status: "failed", error: "RPC error" });
  await refused(`/api/executions/${id}/retry`, undefined, { gone: savings });
  expect(app.store.getExecution(id)!.status).toBe("failed");
});

it("a retry, while it is checked and once the wallet is gone", async () => {
  await call("POST", "/api/withdraw", { walletId: w.id, asset: mUSD, amount, to: COLD, confirm: true });
  const { id } = app.store.listExecutions({ limit: 1, offset: 0 }).items[0]!;
  app.store.updateExecution(id, { status: "failed", error: "RPC error" });
  await refused(`/api/executions/${id}/retry`, undefined);
  await refused(`/api/executions/${id}/retry`, undefined);
  expect(app.store.getExecution(id)!.status).toBe("failed");
});

it.each(["source", "destination"] as const)("a move between chains whose %s wallet is gone", (end) => {
  app.store.removeWallet(end === "source" ? w.id : savings.id);
  const move = { sourceWalletId: w.id, destWalletId: savings.id, recipient: savings.address };
  expect(() => insertBridgeOp(app.store, { ...move, adapter: "relay", sourceChain: "mock", destChain: "mock", amount: "1" } as never)).toThrow(
    "This wallet was removed",
  );
});
