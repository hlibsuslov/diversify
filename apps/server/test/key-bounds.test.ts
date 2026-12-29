import "./cheap-kdf.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, RouteOptions } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ApiKey as ApiKeySchema,
  type ApiKeyCreated as ApiKeyCreatedSchema,
  type ApiKeyScope,
  CLOSE_CONFIRMATION,
  type ConvertPreview,
  type Execution,
  type KeyBoundsInput,
  NATIVE,
  NO_KEY_BOUNDS,
  type Run,
  type SendPreview,
  type SendResult,
  type Strategy,
  type Wallet,
  type Whoami,
} from "@diversify/shared";
import type { z } from "zod";
import { apiKeyAllowed, buildServer } from "../src/api/http.ts";
import { WRITES } from "../src/api/key-reach.ts";
import { createApp, type App } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { openLease, openLeases } from "../src/db/lease-store.ts";
import { openDb } from "../src/db/db.ts";
import { Store } from "../src/db/store.ts";
import { getKey, keyByHash, saveBounds } from "../src/engine/key-bounds.ts";
import { assertKeyBuyLimit } from "../src/engine/key-buys.ts";
import { assertKeySendLimit } from "../src/engine/key-sends.ts";

// ADR 0020: what one API key is held to, on top of its scope and of the limits all keys share.

const routes = vi.hoisted(() => [] as RouteOptions[]);
vi.mock("fastify", async (original) => {
  const real = await original<typeof import("fastify")>();
  const make = (options?: Parameters<typeof real.default>[0]) => {
    const made = real.default(options);
    made.addHook("onRoute", (route) => void routes.push(route));
    return made;
  };
  return { ...real, default: Object.assign(make, real.default), fastify: make };
});

type ApiKey = z.infer<typeof ApiKeySchema>;
type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>;

const E18 = 10n ** 18n;
const HOUR = 3_600_000;
const [mUSD, mBTC, mETH, mDOGE] = MOCK_TOKENS.map((t) => t.address) as [string, string, string, string];
const PASSWORD = "correct horse battery staple";
const COLD = "0x1111111111111111111111111111111111111111";
const USD = (n: number) => String(Math.round(n * 1_000_000));
type Headers = Record<string, string>;
type Err = { error: string; message: string; nextAction?: string };
type Res<T = Err> = { status: number; body: T & Err };

let dir: string;
let app: App;
let server: FastifyInstance;
/** Two agents' strategies, each with its own basket and wallet. */
let mine: Strategy;
let theirs: Strategy;
let myWallet: Wallet;
let theirWallet: Wallet;
let myBasket: string;
let theirBasket: string;
let sharedBasket: string;
let key: Headers;

async function call<T = Err>(method: string, url: string, body?: unknown, headers: Headers = {}): Promise<Res<T>> {
  const res = await server.inject({ method: method as "POST", url, payload: body as object, headers });
  return { status: res.statusCode, body: (res.body ? res.json() : null) as T & Err };
}
async function ok<T>(res: Promise<Res<T>>): Promise<T> {
  const { status, body } = await res;
  expect(status, JSON.stringify(body)).toBe(200);
  return body;
}
let keys = 0;
const keyIds = new Map<Headers, string>();
async function addKey(scope: ApiKeyScope, bounds?: KeyBoundsInput): Promise<Headers> {
  const made = await ok(call<ApiKeyCreated>("POST", "/api/api-keys", { name: `agent ${++keys}`, scope, bounds, password: PASSWORD }));
  const headers = { authorization: `Bearer ${made.secret}` };
  keyIds.set(headers, made.id);
  return headers;
}
const patchKey = (headers: Headers, bounds: KeyBoundsInput, password?: string, as: Headers = {}) =>
  call<ApiKey>("PATCH", `/api/api-keys/${keyIds.get(headers)}`, { bounds, ...(password ? { password } : {}) }, as);
const boundsOf = (headers: Headers) => getKey(app.store, keyIds.get(headers)!)!.bounds;

async function wallet(label: string): Promise<Wallet> {
  const w = await ok(call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label }));
  app.chains.mock.injectDeposit(w.address, NATIVE, E18);
  app.chains.mock.injectDeposit(w.address, mUSD, 5_000_000_000n);
  return w;
}
const basketBody = (name: string) => ({
  name,
  chain: "mock",
  items: [
    { token: mBTC, weightBps: 5_000 },
    { token: mETH, weightBps: 5_000 },
  ],
});
const basket = async (name: string, headers: Headers = {}) => (await ok(call<{ id: string }>("POST", "/api/baskets", basketBody(name), headers))).id;
const strategyBody = (name: string, basketId: string, walletId?: string) => ({
  name,
  enabled: true,
  ...(walletId ? { walletId } : {}),
  percentBps: 10_000,
  maxAssetsPerBuy: "all",
  triggerAssets: [mUSD],
  allocation: { mode: "basket", basketId },
  schedule: { mode: "interval", every: "week", atUtc: "00:00", weekday: new Date(Date.now() + 3 * 86_400_000).getUTCDay() },
});
const strategy = (name: string, basketId: string, walletId?: string, headers: Headers = {}) =>
  call<Strategy>("POST", "/api/strategies", strategyBody(name, basketId, walletId), headers);

/** Another agent's on a wallet that has one already; switched off, so their shares of the deposits don't clash. */
const guest = async (name: string, w: Wallet) => ok(call<Strategy>("POST", "/api/strategies", { ...strategyBody(name, theirBasket, w.id), enabled: false }));

let credits = 0;
const pot = (s: Strategy, w: Wallet, usd: number) =>
  app.store.addCredit({ id: `pot-${++credits}`, strategyId: s.id, walletId: w.id, depositId: null, asset: mUSD, amount: USD(usd) });
const trade = (w: Wallet, usd: number, headers: Headers = key) =>
  call<Execution>("POST", "/api/trade/execute", { walletId: w.id, assetIn: mUSD, assetOut: mBTC, amountIn: USD(usd), confirm: true }, headers);
const fund = (s: Strategy, usd: number, headers: Headers = key) => call("POST", `/api/strategies/${s.id}/fund`, { asset: mUSD, amount: USD(usd) }, headers);
const convertPreview = (w: Wallet, usd: number, headers: Headers = {}, to: unknown = { kind: "self" }) =>
  call<ConvertPreview>("POST", "/api/convert/preview", { walletId: w.id, asset: mBTC, to, inputs: [{ asset: mUSD, amount: USD(usd) }] }, headers);
const sendBody = (w: Wallet, usd: number, to: unknown = { kind: "address", address: COLD }) => ({ walletId: w.id, asset: mUSD, amount: USD(usd), to });
let intent = 0;
async function send(w: Wallet, usd: number, headers: Headers, to?: unknown): Promise<Res<SendResult>> {
  const p = await call<SendPreview>("POST", "/api/send/preview", sendBody(w, usd, to), headers);
  if (p.status !== 200 || !p.body.confirmation) return p as unknown as Res<SendResult>;
  return call<SendResult>("POST", "/api/send/execute", { ...p.body.confirmation, idempotencyKey: `intent-${++intent}-abcdefgh`, confirm: true }, headers);
}
const run = (s: Strategy, usd: number, headers: Headers = {}, walletId?: string) =>
  call<Run>("POST", "/api/runs", { strategyId: s.id, asset: mUSD, amount: USD(usd), ...(walletId ? { walletId } : {}) }, headers);
const held = (e: Execution) => app.store.transitionExecution(e.id, ["pending"], { status: "held" });

const outOfBounds = (res: Res<unknown>, why?: string | RegExp) => {
  expect(res.status, JSON.stringify(res.body)).toBe(403);
  expect(res.body.error).toBe("out_of_bounds");
  expect(res.body.nextAction).toContain("get_permissions");
  if (why) expect(res.body.message).toMatch(why);
};
/** The whole of what another agent has, to show that nothing of it moved. */
const others = () =>
  JSON.stringify(
    [
      app.store.getStrategy(theirs.id),
      app.store.getBasket(theirBasket),
      app.store.getBasket(sharedBasket),
      app.store.getWallet(theirWallet.id),
      app.store.listExecutions({ limit: 100, offset: 0 }).items,
      app.store.getSettings(),
      openLeases(app.store.db, theirWallet.id),
    ],
    (_, v) => (typeof v === "bigint" ? String(v) : v),
  );

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-key-bounds-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  await ok(call("POST", "/api/vault/init", { password: PASSWORD }));
  await ok(call("POST", "/api/vault/seed", { mode: "generate", words: 12 }));
  [myWallet, theirWallet] = [await wallet("Mine"), await wallet("Theirs")];
  [myBasket, theirBasket, sharedBasket] = [await basket("Mine"), await basket("Theirs"), await basket("Shared")];
  mine = await ok(strategy("Mine", myBasket, myWallet.id));
  theirs = await ok(strategy("Theirs", theirBasket, theirWallet.id));
  await ok(call("POST", "/api/address-book", { chain: "mock", address: COLD, label: "Cold", password: PASSWORD }));
  key = await addKey("full", { strategies: [mine.id] });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("every route is sorted", () => {
  it("a new one that a key may write to must be put into WRITES (api/key-reach.ts)", () => {
    const reachable = new Set(
      routes
        .flatMap((r) => [r.method].flat().map((method) => ({ method, url: r.url })))
        .filter(({ method, url }) => !["GET", "HEAD", "OPTIONS"].includes(method) && url.startsWith("/api/") && !url.startsWith("/api/auth/"))
        .filter(({ method, url }) => apiKeyAllowed("full", method, url))
        .map(({ method, url }) => `${method} ${url}`),
    );
    expect(reachable.size).toBeGreaterThan(40);
    expect([...reachable].sort()).toEqual(Object.keys(WRITES).sort());
  });

  it.each<[string, KeyBoundsInput]>([
    ["strategies", { strategies: [] }],
    ["a daily limit", { dailyBuyUsd: 100 }],
    ["an end", { expiresAt: new Date(Date.now() + HOUR).toISOString() }],
  ])("one that isn't is refused to a key with %s, not to one without bounds", async (_, bounds) => {
    const [bounded, free] = [await addKey("admin", bounds), await addKey("admin")];
    const rule = WRITES["POST /api/baskets"]!;
    delete WRITES["POST /api/baskets"];
    try {
      outOfBounds(await call("POST", "/api/baskets", basketBody("New"), bounded), "may not use this route");
      expect((await call("POST", "/api/baskets", basketBody("New"), free)).status).toBe(200);
    } finally {
      WRITES["POST /api/baskets"] = rule;
    }
  });
});

describe("when a key was last used", () => {
  it("is kept to the minute, without a write for each request", async () => {
    const a = await addKey("read");
    const used = () => app.store.db.prepare("SELECT last_used_at AS at FROM api_keys ORDER BY created_at DESC, rowid DESC LIMIT 1").get()!.at as string;
    await call("GET", "/api/whoami", undefined, a);
    const first = used();
    expect(first).toBeTruthy();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(first) + 59_000);
    await call("GET", "/api/whoami", undefined, a);
    expect(used()).toBe(first);
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(first) + 61_000);
    await call("GET", "/api/whoami", undefined, a);
    expect(Date.parse(used())).toBe(Date.parse(first) + 61_000);
  });
});

describe("a key held to its own strategies", () => {
  it("does with them what it could before", async () => {
    pot(mine, myWallet, 10);
    await ok(call("PATCH", `/api/strategies/${mine.id}`, { enabled: false }, key));
    await ok(call("PATCH", `/api/strategies/${mine.id}`, { enabled: true }, key));
    await ok(call("PUT", `/api/strategies/${mine.id}`, { ...strategyBody("Renamed", myBasket, myWallet.id) }, key));
    await ok(call("PUT", `/api/baskets/${myBasket}`, basketBody("Mine 2"), key));
    await ok(call("POST", `/api/strategies/${mine.id}/run-now`, {}, key));
    await ok(call("POST", `/api/strategies/${mine.id}/replan`, { dryRun: false }, key));
    await ok(fund(mine, 10));
    const e = await ok(trade(myWallet, 10));
    await ok(call("POST", `/api/executions/${e.id}/cancel`, {}, key));
    const r = await ok(run(mine, 10, key));
    await ok(call("POST", `/api/runs/${r.id}/confirm`, { planHash: r.planHash }, key));
    await ok(call("POST", `/api/runs/${r.id}/execute`, {}, key));
    await ok(send(myWallet, 5, key));
  });

  /** Each reaches for what another agent has. */
  const ESCAPES: Record<string, () => Promise<Res<unknown>>> = {
    "switching another's off": () => call("PATCH", `/api/strategies/${theirs.id}`, { enabled: false }, key),
    "editing another's": () => call("PUT", `/api/strategies/${theirs.id}`, strategyBody("x", theirBasket, theirWallet.id), key),
    "deleting another's": () => call("DELETE", `/api/strategies/${theirs.id}`, undefined, key),
    "archiving another's": () => call("POST", `/api/strategies/${theirs.id}/archive`, {}, key),
    "running another's": () => call("POST", `/api/strategies/${theirs.id}/run-now`, {}, key),
    "funding another's": () => fund(theirs, 10),
    "planning another's again": () => call("POST", `/api/strategies/${theirs.id}/replan`, { dryRun: false }, key),
    "closing another's": () => call("POST", `/api/strategies/${theirs.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }, key),
    "closing its own into another's pot": () =>
      call("POST", `/api/strategies/${mine.id}/close`, { pot: { action: "transfer", strategyId: theirs.id }, confirm: CLOSE_CONFIRMATION }, key),
    "a one-time run of another's": () => run(theirs, 10, key),
    "a one-time run of its own from another's wallet": () => run(mine, 10, key, theirWallet.id),
    "pricing of another's in a list": () =>
      call("POST", "/api/strategies/pricing-policy", { policy: "ADAPTIVE", strategyIds: [mine.id, theirs.id], dryRun: false }, key),
    "another's basket": () => call("PUT", `/api/baskets/${theirBasket}`, basketBody("x"), key),
    "deleting another's basket": () => call("DELETE", `/api/baskets/${theirBasket}`, undefined, key),
    "a strategy on another's wallet": () => strategy("x", myBasket, theirWallet.id, key),
    "moving its own to another's wallet": () => call("PUT", `/api/strategies/${mine.id}`, strategyBody("x", myBasket, theirWallet.id), key),
    "a strategy on another's basket": () => strategy("x", theirBasket, undefined, key),
    "moving its own to another's basket": () => call("PUT", `/api/strategies/${mine.id}`, strategyBody("x", theirBasket, myWallet.id), key),
    "a trade from another's wallet": () => trade(theirWallet, 10),
    "a conversion on another's wallet": () => convertPreview(theirWallet, 10, key),
    "a send from another's wallet": () => call("POST", "/api/send/preview", sendBody(theirWallet, 10), key),
    "a send into another's wallet": () => call("POST", "/api/send/preview", sendBody(myWallet, 10, { kind: "wallet", walletId: theirWallet.id }), key),
    "asking to move another's money": () =>
      call("POST", "/api/transfer-requests", { fromWalletId: theirWallet.id, toWalletId: myWallet.id, assets: [{ asset: mUSD, amount: USD(1) }] }, key),
    "another's wallet settings": () => call("PATCH", `/api/wallets/${theirWallet.id}`, { label: "x" }, key),
    "a simulated deposit on another's wallet": () => call("POST", "/api/deposits/simulate", { walletId: theirWallet.id, asset: mUSD, amount: USD(1) }, key),
    "the settings": () => call("PATCH", "/api/settings", { slippageBps: 500 }, key),
    "a token all use": () => call("PATCH", `/api/tokens/mock/${mBTC}`, { enabled: false }, key),
    "a new wallet": () => call("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "x" }, key),
    "an id that doesn't exist": () => call("POST", "/api/strategies/nope/run-now", {}, key),
    "another's in an encoded address": () => call("POST", `/api/strategies/%${theirs.id.charCodeAt(0).toString(16)}${theirs.id.slice(1)}/run-now`, {}, key),
    "an address with a slash at the end": () => call("POST", `/api//strategies/${theirs.id}/run-now/`, {}, key),
  };
  it.each(Object.keys(ESCAPES))("%s is refused and changes nothing", async (name) => {
    pot(theirs, theirWallet, 10);
    const before = others();
    const res = await ESCAPES[name]!();
    // An address the router doesn't know never gets as far as the bounds.
    if (name.includes("slash")) expect([403, 404]).toContain(res.status);
    else outOfBounds(res);
    expect(others()).toBe(before);
  });

  it("executing what the owner previewed or planned with another's money is refused too", async () => {
    const before = await ok(convertPreview(theirWallet, 10));
    outOfBounds(await call("POST", "/api/convert/execute", { ...before.confirmation!, groupId: "group-1-abcdefgh", confirm: true }, key));
    const p = await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(theirWallet, 10), await addKey("full")));
    outOfBounds(await call("POST", "/api/send/execute", { ...p.confirmation!, idempotencyKey: "intent-x-abcdefgh", confirm: true }, key));
    const r = await ok(run(theirs, 10));
    outOfBounds(await call("POST", `/api/runs/${r.id}/confirm`, { planHash: r.planHash }, key));
    await ok(call("POST", `/api/runs/${r.id}/confirm`, { planHash: r.planHash }));
    outOfBounds(await call("POST", `/api/runs/${r.id}/execute`, {}, key));
    // Planned by the owner on the strategy's own wallet, which another strategy has too since.
    const shared = await ok(run(mine, 10));
    await guest("Guest", myWallet);
    outOfBounds(await call("POST", `/api/runs/${shared.id}/confirm`, { planHash: shared.planHash }, key));
  });

  it("a basket another strategy uses too is out of reach, also when that one is closed", async () => {
    const both = await ok(strategy("Both", sharedBasket));
    await ok(call("PUT", `/api/strategies/${mine.id}`, strategyBody("Mine", sharedBasket, myWallet.id)));
    outOfBounds(await call("PUT", `/api/baskets/${sharedBasket}`, basketBody("x"), key), "no other strategy uses");
    // Its strategy may stay on the basket the owner gave it.
    await ok(call("PUT", `/api/strategies/${mine.id}`, strategyBody("Mine too", sharedBasket, myWallet.id), key));
    await ok(call("POST", `/api/strategies/${both.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }));
    outOfBounds(await call("PUT", `/api/baskets/${sharedBasket}`, basketBody("x"), key));
    await ok(patchKey(key, { strategies: [mine.id, both.id] }, PASSWORD));
    await ok(call("PUT", `/api/baskets/${sharedBasket}`, basketBody("x"), key));
  });

  it("a basket that another strategy takes while the edit waits is not edited", async () => {
    const free = await basket("Free");
    const refresh = app.store.listStrategies.bind(app.store);
    // The other agent's strategy gets it right after the check before the route.
    let looks = 0;
    vi.spyOn(app.store, "listStrategies").mockImplementation(() => {
      const all = refresh();
      return ++looks === 1 ? all : all.map((s) => (s.id === theirs.id ? { ...s, allocation: { mode: "basket" as const, basketId: free } } : s));
    });
    outOfBounds(await call("PUT", `/api/baskets/${free}`, basketBody("x"), key));
    expect(app.store.getBasket(free)!.name).toBe("Free");
  });

  it("the free money of a wallet that another strategy has or had is out of reach", async () => {
    // Shared by the owner: what the other strategy bought lies there as free money.
    const other = await guest("Guest", myWallet);
    for (const res of [await trade(myWallet, 1), await fund(mine, 1), await run(mine, 1, key), await send(myWallet, 1, key)])
      outOfBounds(res, "alone have or had");
    // Its pot is its own, on any wallet.
    pot(mine, myWallet, 10);
    await ok(call("POST", `/api/strategies/${mine.id}/run-now`, {}, key));
    await ok(call("POST", `/api/strategies/${other.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }));
    outOfBounds(await trade(myWallet, 1), "alone have or had");
    // One nobody leased is the owner's money.
    outOfBounds(await trade(await wallet("Spare"), 1), "alone have or had");
  });

  it("a wallet that another strategy takes while a trade waits for its price is not spent from", async () => {
    const free = app.prices.limitValueUsd.bind(app.prices);
    vi.spyOn(app.prices, "limitValueUsd").mockImplementationOnce(async (...args) => {
      await guest("Guest", myWallet);
      return free(...args);
    });
    outOfBounds(await trade(myWallet, 10));
    expect(app.store.listExecutions({ limit: 1, offset: 0 }).total).toBe(0);
  });

  it("a send may go to a wallet of its own strategies and to a free one, by address as well", async () => {
    const second = await wallet("Second");
    await ok(send(myWallet, 5, key, { kind: "wallet", walletId: second.id }));
    outOfBounds(await send(myWallet, 5, key, { kind: "address", address: theirWallet.address }), "become that strategy's deposit");
    outOfBounds(await send(myWallet, 5, key, { kind: "address", address: theirWallet.address.toUpperCase().replace("0X", "0x") }));
    outOfBounds(await convertPreview(myWallet, 5, key, { kind: "wallet", walletId: theirWallet.id }));
  });

  it("a strategy it creates is its own at once, on a wallet nobody had", async () => {
    // Wallets of the owner that no strategy has now: with money, and one that another strategy had.
    await wallet("Spare");
    const past = await wallet("Past");
    const gone = await ok(strategy("Gone", theirBasket, past.id));
    await ok(call("POST", `/api/strategies/${gone.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }));
    const known = app.store.listWallets().map((w) => w.id);
    const own = await basket("Own", key);
    const made = await ok(strategy("New", own, undefined, key));
    expect(known).not.toContain(made.walletId);
    expect(boundsOf(key).strategies).toEqual([mine.id, made.id]);
    await ok(call("PATCH", `/api/strategies/${made.id}`, { enabled: false }, key));
    expect((await ok(call<Whoami>("GET", "/api/whoami", undefined, key))).bounds!.strategies).toEqual([mine.id, made.id]);
    // One that fails to be created joins nothing.
    expect((await strategy("Bad", "nope", undefined, key)).status).toBeGreaterThanOrEqual(400);
    expect(boundsOf(key).strategies).toEqual([mine.id, made.id]);
    // The owner's, and a key's without this bound, join nobody's.
    await ok(strategy("Owner's", theirBasket));
    const free = await addKey("admin");
    await ok(strategy("Free", theirBasket, undefined, free));
    expect(boundsOf(key).strategies).toHaveLength(2);
    expect(boundsOf(free)).toEqual(NO_KEY_BOUNDS);
  });

  it("acts only on buys of its strategies and on its own, one by one and all at once", async () => {
    const [ownersThere, ownersHere, own] = [await ok(trade(theirWallet, 1, {})), await ok(trade(myWallet, 1, {})), await ok(trade(myWallet, 1))];
    pot(theirs, theirWallet, 20);
    await ok(call("POST", `/api/strategies/${theirs.id}/run-now`, {}));
    pot(mine, myWallet, 20);
    await ok(call("POST", `/api/strategies/${mine.id}/run-now`, {}, key));
    const all = app.store.executionsByStatus(["pending"]);
    const reached = all.filter((e) => e.strategyId === mine.id || e.id === own.id).map((e) => e.id);
    expect(all.length).toBeGreaterThan(reached.length + 2);
    for (const e of all) held(e);
    for (const id of [ownersThere.id, ownersHere.id, all.find((e) => e.strategyId === theirs.id)!.id])
      for (const what of ["cancel", "release", "retry"]) outOfBounds(await call("POST", `/api/executions/${id}/${what}`, {}, key), "own strategies");
    expect(await ok(call("POST", "/api/executions/release-all", {}, key))).toEqual({ count: reached.length });
    expect(
      app.store
        .executionsByStatus(["pending"])
        .map((e) => e.id)
        .sort(),
    ).toEqual([...reached].sort());
    for (const id of reached) held(app.store.getExecution(id) as Execution);
    expect(await ok(call("POST", "/api/executions/cancel-held", {}, key))).toEqual({ count: reached.length });
    expect(app.store.executionsByStatus(["held"])).toHaveLength(all.length - reached.length);
    // The owner's takes the rest.
    expect(await ok(call("POST", "/api/executions/cancel-held", {}))).toEqual({ count: all.length - reached.length });
  });

  it("a pricing policy for all strategies is one for its own", async () => {
    const res = await ok(call<{ strategies: { id: string }[] }>("POST", "/api/strategies/pricing-policy", { policy: "ADAPTIVE", dryRun: true }, key));
    expect(res.strategies.map((s) => s.id)).not.toContain(theirs.id);
  });

  it("may always stop everything, and never start it again", async () => {
    for (const scope of ["control", "admin", "full"] as const) {
      const bounded = await addKey(scope, { strategies: [], dailyBuyUsd: 0, dailySendUsd: 0 });
      app.store.updateSettings({ killSwitch: false });
      await ok(call("POST", "/api/settings/kill-switch", { on: true }, bounded));
      expect(app.store.getSettings().killSwitch).toBe(true);
      expect((await call("POST", "/api/settings/kill-switch", { on: false }, bounded)).status).toBe(403);
    }
  });

  it("bounds never add to a scope", async () => {
    const [reads, controls] = [await addKey("read", { strategies: [mine.id] }), await addKey("control", { strategies: [mine.id] })];
    for (const headers of [reads, controls]) expect((await trade(myWallet, 1, headers)).status).toBe(403);
    expect((await call("PATCH", `/api/strategies/${mine.id}`, { enabled: false }, reads)).status).toBe(403);
    await ok(call("PATCH", `/api/strategies/${mine.id}`, { enabled: false }, controls));
    outOfBounds(await call("PATCH", `/api/strategies/${theirs.id}`, { enabled: false }, controls));
  });

  it("a list that can't be read allows no strategy", async () => {
    app.store.db.prepare("UPDATE api_keys SET strategies = '{broken' WHERE id = ?").run(keyIds.get(key)!);
    outOfBounds(await call("PATCH", `/api/strategies/${mine.id}`, { enabled: false }, key));
  });
});

describe("a key's own daily limits", () => {
  const buyLimit = (res: Res<unknown>) => {
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error).toBe("buy_limit");
  };

  it("hold it back while the others go on, and the shared limit holds them all", async () => {
    const [a, b] = [await addKey("admin", { dailyBuyUsd: 100 }), await addKey("admin")];
    await ok(trade(myWallet, 60, a));
    buyLimit(await trade(myWallet, 60, a));
    await ok(trade(myWallet, 40, a));
    buyLimit(await trade(myWallet, 1, a));
    await ok(trade(myWallet, 390, b));
    buyLimit(await trade(myWallet, 20, b));
    const who = await ok(call<Whoami>("GET", "/api/whoami", undefined, a));
    expect(who.buyLimit).toMatchObject({ dailyUsd: 500, usedUsd: 490, remainingUsd: 10 });
    expect(who.bounds).toMatchObject({ dailyBuyUsd: 100, buyLimit: { dailyUsd: 100, usedUsd: 100, remainingUsd: 0 }, sendLimit: null });
    expect((await ok(call<Whoami>("GET", "/api/whoami", undefined, b))).bounds).toBeNull();
  });

  it.each<[string, KeyBoundsInput | undefined, number]>([
    ["the shared limit", undefined, 500],
    ["its own", { dailyBuyUsd: 100 }, 100],
  ])("held buys that are released all at once count once in %s", async (_, bounds, limit) => {
    const a = await addKey("admin", bounds);
    const of = (part: number) => Math.round(limit * part);
    const [first, second] = [await ok(trade(myWallet, of(0.6), a)), await ok(trade(myWallet, of(0.3), a))];
    for (const e of [first, second]) held(e);
    expect(await ok(call("POST", "/api/executions/release-all", {}, a))).toEqual({ count: 2 });
    const used = async () => (await ok(call<Whoami>("GET", "/api/whoami", undefined, a))).buyLimit!.usedUsd;
    expect(await used()).toBeCloseTo(of(0.9), 6);
    // Over the limit it is refused as a whole, and what the buys counted stays.
    for (const e of [first, second]) held(e);
    const lower = of(0.8);
    if (bounds) await ok(patchKey(a, { dailyBuyUsd: lower }));
    else app.store.updateSettings({ keyBuys: { dailyUsd: lower } });
    buyLimit(await call("POST", "/api/executions/release-all", {}, a));
    expect(app.store.executionsByStatus(["held"])).toHaveLength(2);
    expect(await used()).toBeCloseTo(of(0.9), 6);
  });

  it("one above the shared limit adds nothing to it", async () => {
    const a = await addKey("admin", { dailyBuyUsd: 5_000 });
    buyLimit(await trade(myWallet, 501, a));
  });

  it("two buys at once can't both take the last of it", async () => {
    const a = await addKey("admin", { dailyBuyUsd: 100 });
    const all = await Promise.all([trade(myWallet, 70, a), trade(theirWallet, 70, a), fund(mine, 70, a)]);
    expect(all.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of all.filter((x) => x.status !== 200)) buyLimit(r);
  });

  it("two sends at once can't both take the last of it", async () => {
    const a = await addKey("full", { dailySendUsd: 100 });
    const all = await Promise.all([send(myWallet, 70, a), send(theirWallet, 70, a)]);
    expect(all.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(all.find((r) => r.status === 409)!.body.error).toBe("send_limit");
    const p = await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(myWallet, 70), a));
    expect(p).toMatchObject({ ready: false, confirmation: null, blockers: [{ code: "send_limit" }] });
    expect((await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(myWallet, 70), await addKey("full")))).ready).toBe(true);
  });

  it("a conversion says at its preview that the key's own limit refuses it", async () => {
    const a = await addKey("full", { dailyBuyUsd: 10 });
    expect(await ok(convertPreview(myWallet, 20, a))).toMatchObject({ ready: false, confirmation: null, blockers: [{ code: "buy_limit" }] });
  });
});

describe("a key that has an end", () => {
  const until = (ms: number) => new Date(Date.now() + ms).toISOString();

  it("is refused from then on like a revoked one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const a = await addKey("admin", { expiresAt: until(HOUR) });
    await ok(trade(myWallet, 1, a));
    vi.setSystemTime(Date.now() + HOUR);
    for (const res of [
      await trade(myWallet, 1, a),
      await call("GET", "/api/whoami", undefined, a),
      await call("POST", "/api/settings/kill-switch", { on: true }, a),
    ])
      expect(res).toMatchObject({ status: 401 });
    // An open stream asks this before every message.
    const at = (headers: Headers) => app.auth.stillValid({ kind: "apikey", address: null, scope: "admin", keyId: keyIds.get(headers)! } as never);
    expect([at(a), at(await addKey("admin"))]).toEqual([false, true]);
  });

  it("that comes while the request waits for a price buys nothing", async () => {
    const a = await addKey("admin", { expiresAt: until(HOUR) });
    const real = app.prices.limitValueUsd.bind(app.prices);
    vi.spyOn(app.prices, "limitValueUsd").mockImplementationOnce(async (...args) => {
      saveBounds(app.store, keyIds.get(a)!, { ...boundsOf(a), expiresAt: new Date(Date.now() - 1).toISOString() });
      return real(...args);
    });
    expect((await trade(myWallet, 1, a)).status).toBe(401);
    expect(app.store.listExecutions({ limit: 1, offset: 0 }).total).toBe(0);
  });

  it("that comes between the queue and the signature: the send is never signed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const a = await addKey("full", { expiresAt: until(HOUR) });
    const { execution } = await ok(send(myWallet, 5, a));
    const sign = vi.spyOn(app.chains.mock, "sign");
    vi.setSystemTime(Date.now() + HOUR);
    expect(await app.executor.drive(execution.id)).toMatchObject({ status: "cancelled", error: "Its API key has expired", txs: [] });
    expect(sign).not.toHaveBeenCalled();
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(0n);
  });

  it("that comes while the signature waits for the node: nothing is signed", async () => {
    const a = await addKey("full", { expiresAt: until(HOUR) });
    const { execution } = await ok(send(myWallet, 5, a));
    const real = app.chains.mock.sign.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "sign").mockImplementationOnce(async (...args) => {
      saveBounds(app.store, keyIds.get(a)!, { ...boundsOf(a), expiresAt: new Date(Date.now() - 1).toISOString() });
      return real(...args);
    });
    expect(await app.executor.drive(execution.id)).toMatchObject({ status: "cancelled", txs: [] });
    expect(await app.chains.mock.getBalance(COLD, mUSD)).toBe(0n);
  });

  it("a queued send is not signed either once its wallet left the key's bounds", async () => {
    const { execution } = await ok(send(myWallet, 5, key));
    await ok(patchKey(key, { strategies: [] }));
    expect(await app.executor.drive(execution.id)).toMatchObject({ status: "cancelled", error: "Its API key may no longer send from this wallet", txs: [] });
  });
});

describe("setting the bounds", () => {
  const tight: KeyBoundsInput = { dailyBuyUsd: 50, dailySendUsd: 5, expiresAt: new Date(Date.now() + HOUR).toISOString() };

  it("narrowing takes the owner's session, widening a full key the master password too", async () => {
    await ok(patchKey(key, tight));
    expect(boundsOf(key)).toEqual({ ...tight, strategies: [mine.id] });
    const wider: KeyBoundsInput[] = [
      { dailyBuyUsd: 51 },
      { dailySendUsd: null },
      { strategies: null },
      { strategies: [mine.id, theirs.id] },
      { strategies: [theirs.id] },
      { expiresAt: null },
      { expiresAt: new Date(Date.now() + 2 * HOUR).toISOString() },
      { dailyBuyUsd: 1, dailySendUsd: 6 },
    ];
    for (const bounds of wider) {
      expect(await patchKey(key, bounds), JSON.stringify(bounds)).toMatchObject({ status: 400, body: { error: "password_required" } });
    }
    expect(await patchKey(key, wider[0]!, "nope")).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(boundsOf(key)).toEqual({ ...tight, strategies: [mine.id] });
    for (const bounds of wider) await ok(patchKey(key, bounds, PASSWORD));
    // One that can't send takes the session, as creating it does.
    const a = await addKey("admin", { strategies: [], dailyBuyUsd: 1 });
    await ok(patchKey(a, { strategies: null, dailyBuyUsd: null }));
    expect(boundsOf(a)).toEqual(NO_KEY_BOUNDS);
  });

  it("no key changes any key's bounds, its own included", async () => {
    const free = await addKey("full");
    for (const by of [free, key]) {
      expect((await patchKey(key, { strategies: null }, PASSWORD, by)).status).toBe(403);
      expect((await patchKey(key, { strategies: [] }, undefined, by)).status).toBe(403);
      expect((await call("GET", "/api/api-keys", undefined, by)).status).toBe(403);
    }
    expect(boundsOf(key)).toEqual({ ...NO_KEY_BOUNDS, strategies: [mine.id] });
  });

  it("a change that became a widening while the password was checked is refused", async () => {
    await ok(patchKey(key, { dailyBuyUsd: 50 }));
    const other = await addKey("admin", { dailyBuyUsd: 50 });
    // Narrowed by the owner's other window between the read and the write.
    const real = app.vault.verifyPassword.bind(app.vault);
    vi.spyOn(app.vault, "verifyPassword").mockImplementationOnce(async (p) => {
      await real(p);
      app.store.db.prepare("DELETE FROM api_keys WHERE id = ?").run(keyIds.get(key)!);
    });
    expect((await patchKey(key, { dailyBuyUsd: 60 }, PASSWORD)).status).toBe(404);
    expect(boundsOf(other).dailyBuyUsd).toBe(50);
  });

  it("refuses an end in the past, a strategy that doesn't exist and an unknown key", async () => {
    const past = new Date(Date.now() - 1_000).toISOString();
    expect(await patchKey(key, { expiresAt: past })).toMatchObject({ status: 400, body: { error: "bad_expiry" } });
    expect(await patchKey(key, { strategies: ["nope"] })).toMatchObject({ status: 400, body: { error: "unknown_strategy" } });
    const made = (bounds: unknown) => call("POST", "/api/api-keys", { name: "x", scope: "read", bounds });
    expect((await made({ expiresAt: past })).status).toBe(400);
    expect((await made({ strategies: ["nope"] })).status).toBe(400);
    expect((await made({ stratgies: [] })).status).toBe(400);
    expect((await call("PATCH", "/api/api-keys/nope", { bounds: {} })).status).toBe(404);
    expect((await ok(call<ApiKey[]>("GET", "/api/api-keys"))).map((k) => k.name)).not.toContain("x");
  });

  it("is written down with what was before, and shown in the list", async () => {
    await ok(patchKey(key, { dailyBuyUsd: 50 }));
    await ok(patchKey(key, { dailyBuyUsd: 60 }, PASSWORD));
    const [widened, narrowed] = app.store.listEvents({ type: "settings.audit", limit: 2 });
    expect(narrowed).toMatchObject({ data: { keyId: keyIds.get(key), before: { dailyBuyUsd: null }, after: { dailyBuyUsd: 50 }, widened: false } });
    expect(widened).toMatchObject({ level: "warn", data: { before: { dailyBuyUsd: 50 }, after: { dailyBuyUsd: 60 }, widened: true } });
    const list = await ok(call<ApiKey[]>("GET", "/api/api-keys"));
    expect(list.find((k) => k.id === keyIds.get(key))!.bounds).toEqual({ ...NO_KEY_BOUNDS, strategies: [mine.id], dailyBuyUsd: 60 });
  });

  it("a deleted strategy disappears from the list, and its bound stays", async () => {
    const made = await ok(strategy("Short", await basket("Short", key), undefined, key));
    await ok(call("DELETE", `/api/strategies/${made.id}`, undefined, key));
    await ok(patchKey(key, { strategies: [made.id].filter((id) => app.store.getStrategy(id)) }));
    expect((await ok(call<Whoami>("GET", "/api/whoami", undefined, key))).bounds!.strategies).toEqual([]);
    outOfBounds(await call("PATCH", `/api/strategies/${mine.id}`, { enabled: false }, key));
  });

  it("an edit keeps the deleted strategies it can't show: the wallet they had stays the key's, and no other id gets in", async () => {
    const former = await ok(strategy("Former", await basket("Former", key), undefined, key));
    const itsWallet = (await ok(call<Wallet[]>("GET", "/api/wallets"))).find((x) => x.id === former.walletId)!;
    app.chains.mock.injectDeposit(itsWallet.address, NATIVE, E18);
    app.chains.mock.injectDeposit(itsWallet.address, mUSD, 100_000_000n);
    pot(former, itsWallet, 1);
    await ok(call("POST", `/api/strategies/${former.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }));
    await ok(call("DELETE", `/api/strategies/${former.id}`));
    // As the panel sends it: the strategies it was shown. No widening, so no password.
    const edited = await ok(patchKey(key, { strategies: [mine.id] }));
    expect(edited.bounds.strategies).toEqual([mine.id]);
    expect(boundsOf(key).strategies).toEqual([mine.id, former.id]);
    await ok(trade(itsWallet, 1));
    // Named by a caller, a deleted strategy is no strategy, on this key or on another.
    for (const headers of [key, await addKey("admin", { strategies: [mine.id] })])
      expect(await patchKey(headers, { strategies: [mine.id, former.id] })).toMatchObject({ status: 400, body: { error: "unknown_strategy" } });
    // For all strategies there is nothing to keep, and a list made after that starts without it.
    await ok(patchKey(key, { strategies: null }, PASSWORD));
    await ok(patchKey(key, { strategies: [mine.id] }));
    expect(boundsOf(key).strategies).toEqual([mine.id]);
  });
});

/** Its strategy is off at half of the deposits, on a wallet the owner gave another agent's strategy too, and money came meanwhile. */
describe("free money of a shared wallet is not reached through the settings of its own strategy", () => {
  const ALONE = "its own strategies alone";
  let before = 0n;
  const potOf = (s: Strategy) => app.store.openCredits(s.id).reduce((n, c) => n + BigInt(c.amount), 0n);
  const taken = () => potOf(mine) - before;
  const body = (over: object = {}) => ({ ...strategyBody("Mine", myBasket, myWallet.id), enabled: false, percentBps: 5_000, ...over });
  const edit = (over: object, headers: Headers = key) => call("PUT", `/api/strategies/${mine.id}`, body(over), headers);
  const turnOn = (headers: Headers = key) => call("PATCH", `/api/strategies/${mine.id}`, { enabled: true }, headers);
  const missed = async () => {
    app.chains.mock.injectDeposit(myWallet.address, mUSD, 100_000_000n);
    await app.monitor.tick("mock");
  };
  beforeEach(async () => {
    await app.monitor.tick("mock");
    await ok(edit({}, {}));
    before = potOf(mine);
  });

  it("switching it on, by either route, is refused and takes nothing", async () => {
    await guest("Guest", myWallet);
    await missed();
    for (const res of [await edit({ percentBps: 10_000, enabled: true }), await edit({ enabled: true }), await turnOn()]) outOfBounds(res, ALONE);
    expect([app.store.getStrategy(mine.id)!.enabled, taken()]).toEqual([false, 0n]);
    expect(app.store.getKv("switch-on.pick-ups") ?? []).toEqual([]);
    // The owner's session and a key without this bound do it as before.
    await ok(turnOn(await addKey("admin")));
    expect(taken()).toBe(50_000_000n);
  });

  it("neither is a larger share or another coin, on or off; less of them is allowed", async () => {
    await ok(edit({ triggerAssets: [mUSD, mBTC] }, {}));
    await guest("Guest", myWallet);
    const other = await basket("Without mBTC");
    const [, eth] = basketBody("").items;
    await ok(call("PUT", `/api/baskets/${other}`, { ...basketBody("Without mBTC"), items: [{ ...eth, weightBps: 10_000 }] }));
    const both = [mUSD, mBTC];
    for (const enabled of [false, true]) {
      await ok(edit({ enabled, triggerAssets: both }, {}));
      const saved = app.store.getStrategy(mine.id);
      for (const wider of [
        { percentBps: 5_001 },
        { triggerAssets: [...both, mDOGE] },
        { triggerAssets: ["*"] },
        { triggerAssets: [...both, NATIVE] },
        { allocation: { mode: "basket", basketId: other } },
      ])
        outOfBounds(await edit({ enabled, triggerAssets: both, ...wider }), ALONE);
      // A token that leaves the basket is a coin the strategy takes from then on.
      outOfBounds(await call("PUT", `/api/baskets/${myBasket}`, { ...basketBody("Mine"), items: [{ ...eth, weightBps: 10_000 }] }, key), ALONE);
      expect(app.store.getStrategy(mine.id)).toEqual(saved);
      expect(app.store.getBasket(myBasket)!.items).toHaveLength(2);
      const narrower = { name: "Still mine", percentBps: 4_000, triggerAssets: [mUSD.toUpperCase().replace("0X", "0x")] };
      await ok(edit({ enabled, ...narrower }, key));
    }
    await ok(edit({ enabled: true, percentBps: 4_000, allocation: { mode: "basket", basketId: other } }, key));
    await ok(edit({ enabled: false, percentBps: 4_000 }, key));
    // What no trigger names is nothing it takes.
    await ok(call("PUT", `/api/baskets/${myBasket}`, { ...basketBody("Mine"), items: [{ ...eth, weightBps: 10_000 }] }, key));
  });

  it("the wallet of a lane counts like its first one", async () => {
    const lane = app.store.insertWallet({ id: "lane", chain: "bsc", address: COLD, label: "Lane", role: "deposit", secret: null });
    app.store.addLane(theirs.id, "bsc", lane.id);
    app.store.db.prepare("UPDATE wallet_leases SET released_at = leased_at WHERE wallet_id = 'lane'").run();
    app.store.db.prepare("DELETE FROM strategy_lanes WHERE wallet_id = 'lane'").run();
    app.store.addLane(mine.id, "bsc", lane.id);
    for (const res of [await turnOn(), await edit({ percentBps: 5_001 }), await edit({ triggerAssets: ["*"] })]) outOfBounds(res, ALONE);
  });

  it("on a wallet of its own strategies alone nothing of this is refused", async () => {
    await missed();
    await ok(edit({ percentBps: 10_000, triggerAssets: ["*"] }));
    await ok(turnOn());
    expect(taken()).toBe(100_000_000n);
  });

  it("another strategy that gets the wallet while an edit waits stops the edit", async () => {
    const real = app.store.listWallets.bind(app.store);
    vi.spyOn(app.store, "listWallets").mockImplementationOnce(() => {
      openLease(app.store.db, myWallet.id, theirs.id);
      return real();
    });
    outOfBounds(await edit({ percentBps: 10_000 }), ALONE);
    expect(app.store.getStrategy(mine.id)!.percentBps).toBe(5_000);
  });
});

describe("bounds that changed while the request waited", () => {
  const revoke = () => void app.store.db.prepare("DELETE FROM api_keys WHERE id = ?").run(keyIds.get(key)!);
  const narrow = () => saveBounds(app.store, keyIds.get(key)!, { ...boundsOf(key), strategies: [] });
  const during = (change: () => void) => {
    const real = app.scheduler.run.bind(app.scheduler);
    vi.spyOn(app.scheduler, "run").mockImplementationOnce(async (...args) => {
      change();
      return real(...args);
    });
  };
  const refusal = (res: Res<unknown>, change: () => void) => (change === revoke ? expect(res.status, JSON.stringify(res.body)).toBe(401) : outOfBounds(res));
  const queued = () => app.store.listExecutions({ limit: 1, offset: 0 }).total;

  describe.each([
    ["revoked", revoke],
    ["taken its strategy from", narrow],
  ])("a key %s", (_, change) => {
    it("runs nothing", async () => {
      pot(mine, myWallet, 10);
      during(change);
      refusal(await call("POST", `/api/strategies/${mine.id}/run-now`, {}, key), change);
      expect(queued()).toBe(0);
    });

    it("runs nothing after a funding either", async () => {
      during(change);
      refusal(await call("POST", `/api/strategies/${mine.id}/fund`, { asset: mUSD, amount: USD(10), runNow: true }, key), change);
      expect(queued()).toBe(0);
    });

    it.each([10, 0])("closes nothing with a last batch of $%d", async (usd) => {
      if (usd) pot(mine, myWallet, usd);
      during(change);
      const close = { pot: { action: "final_investment" }, confirm: CLOSE_CONFIRMATION };
      refusal(await call("POST", `/api/strategies/${mine.id}/close`, close, key), change);
      expect([queued(), app.store.getStrategy(mine.id)!.lifecycle]).toEqual([0, "active"]);
    });

    it("releases nothing", async () => {
      pot(mine, myWallet, 20);
      await ok(call("POST", `/api/strategies/${mine.id}/run-now`, {}, key));
      const all = app.store.executionsByStatus(["pending"]);
      for (const e of all) held(e as unknown as Execution);
      const price = app.prices.limitValueUsd.bind(app.prices);
      const then = () =>
        vi.spyOn(app.prices, "limitValueUsd").mockImplementationOnce(async (...args) => {
          change();
          return price(...args);
        });
      then();
      const res = await call("POST", "/api/executions/release-all", {}, key);
      if (change === revoke) refusal(res, change);
      else expect(res).toMatchObject({ status: 200, body: { count: 0 } });
      expect(app.store.executionsByStatus(["held"])).toHaveLength(all.length);
    });
  });

  it("a key that is gone has no room in any limit", () => {
    const gone = { keyId: "gone", mode: "paper" as const };
    expect(() => assertKeyBuyLimit(app.store, gone, 1)).toThrow("revoked or has expired");
    expect(() => assertKeySendLimit(app.store, "gone", "paper", 1)).toThrow("revoked or has expired");
  });

  it("a wallet its strategies left is not given to a new one once they are not its own any more", async () => {
    const past = await ok(call<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "Past" }));
    const old = await ok(strategy("Old", sharedBasket, past.id));
    await ok(call("POST", `/api/strategies/${old.id}/close`, { pot: { action: "release" }, confirm: CLOSE_CONFIRMATION }));
    await app.monitor.tick("mock");
    await ok(patchKey(key, { strategies: [mine.id, old.id] }, PASSWORD));
    const real = app.chains.mock.getHead.bind(app.chains.mock);
    vi.spyOn(app.chains.mock, "getHead").mockImplementationOnce(async () => {
      saveBounds(app.store, keyIds.get(key)!, { ...boundsOf(key), strategies: [mine.id] });
      return real();
    });
    expect((await ok(strategy("New", myBasket, undefined, key))).walletId).not.toBe(past.id);
  });
});

it("a delivery that failed is started again only from a wallet of its own strategies alone", async () => {
  const bought = { mode: "paper" as const, chain: "mock" as const, walletId: myWallet.id, depositId: null, strategyId: mine.id, params: {} };
  const buy = app.store.insertExecution({
    ...bought,
    kind: "auto_buy",
    status: "confirmed",
    parentId: null,
    assetIn: mUSD,
    assetOut: mBTC,
    amountIn: "1",
    toAddress: null,
  })!;
  const forward = () =>
    app.store.insertExecution({
      ...bought,
      kind: "forward",
      status: "failed",
      parentId: buy.id,
      assetIn: mUSD,
      assetOut: mUSD,
      amountIn: USD(1),
      toAddress: COLD,
    })!;
  await ok(call("POST", `/api/executions/${forward().id}/retry`, {}, key));
  app.store.db.prepare("DELETE FROM executions WHERE kind = 'forward'").run();
  await guest("Guest", myWallet);
  const later = forward();
  outOfBounds(await call("POST", `/api/executions/${later.id}/retry`, {}, key));
  expect(app.store.getExecution(later.id)!.status).toBe("failed");
  await ok(call("POST", `/api/executions/${later.id}/retry`, {}));
});

describe("money a bounded key sends to a strategy's wallet", () => {
  let second: Wallet;
  let to: { kind: "wallet"; walletId: string };
  /** One that doesn't take mUSD, until somebody edits it. */
  beforeEach(async () => {
    second = await wallet("Second");
    const s = await ok(call<Strategy>("POST", "/api/strategies", { ...strategyBody("Second", myBasket, second.id), triggerAssets: [mDOGE] }));
    await ok(patchKey(key, { strategies: [mine.id, s.id], dailyBuyUsd: 0 }, PASSWORD));
    to = { kind: "wallet", walletId: second.id };
  });
  const convert = (headers: Headers) =>
    call<ConvertPreview>("POST", "/api/convert/preview", { walletId: myWallet.id, asset: mUSD, to, inputs: [{ asset: mUSD, amount: USD(5) }] }, headers);

  it("counts as buying, whatever coins the strategy takes now", async () => {
    expect(await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(myWallet, 5, to), key))).toMatchObject({ blockers: [{ code: "buy_limit" }] });
    expect(await ok(convert(key))).toMatchObject({ ready: false, blockers: [{ code: "buy_limit" }] });
    await ok(patchKey(key, { dailyBuyUsd: 7 }, PASSWORD));
    await ok(send(myWallet, 5, key, to));
    expect((await send(myWallet, 5, key, to)).body).toMatchObject({ ready: false });
    expect((await ok(call<Whoami>("GET", "/api/whoami", undefined, key))).bounds!.buyLimit).toMatchObject({ usedUsd: 5 });
    // Out of the engine it is no buying.
    await ok(send(myWallet, 5, key));
  });

  it("is a send alone for a key without bounds, as before", async () => {
    app.store.updateSettings({ keyBuys: { dailyUsd: 0 } });
    const free = await addKey("full");
    await ok(send(myWallet, 5, free, to));
    expect(await ok(convert(free))).toMatchObject({ ready: true });
    expect((await ok(call<Whoami>("GET", "/api/whoami", undefined, free))).buyLimit).toMatchObject({ usedUsd: 0 });
  });
});

it("a send shows the limit that leaves the least", async () => {
  await ok(patchKey(key, { dailySendUsd: 20 }));
  const p = await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(myWallet, 5), key));
  expect(p.limit).toMatchObject({ dailyUsd: 20, usedUsd: 0 });
  expect((await ok(send(myWallet, 5, key))).limit).toMatchObject({ dailyUsd: 20 });
  // The shared one, once others have used it up to less.
  app.store.updateSettings({ keySends: { dailyUsd: 100 } });
  const { limit } = await ok(send(theirWallet, 90, await addKey("full")));
  expect(limit.remainingUsd).toBeLessThan(15);
  expect((await ok(call<SendPreview>("POST", "/api/send/preview", sendBody(myWallet, 1), key))).limit).toMatchObject({ dailyUsd: limit.dailyUsd });
});

it("a key from before the bounds has none after the update", () => {
  const path = join(dir, "old.db");
  const old = openDb(path);
  old.exec("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('k', 'old', 'full', 'h', '2026-01-01T00:00:00.000Z')");
  for (const c of ["strategies", "daily_buy_usd", "daily_send_usd", "expires_at", "remote"]) old.exec(`ALTER TABLE api_keys DROP COLUMN ${c}`);
  old.exec(
    "DROP INDEX wallets_hd; ALTER TABLE wallets DROP COLUMN removed_at; ALTER TABLE strategies DROP COLUMN removed_at; ALTER TABLE baskets DROP COLUMN removed_at; DROP TABLE erased_deposits; ALTER TABLE bridge_ops DROP COLUMN arrival_erased; CREATE UNIQUE INDEX wallets_hd ON wallets (chain, hd_index) WHERE hd_index IS NOT NULL; DROP INDEX executions_bought; ALTER TABLE executions DROP COLUMN confirmed_at; PRAGMA user_version = 30",
  );
  old.close();
  const store = new Store(openDb(path));
  expect(keyByHash(store, "h")).toMatchObject({ id: "k", scope: "full", bounds: NO_KEY_BOUNDS });
  store.db.close();
});
