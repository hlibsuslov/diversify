import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CROSS_CHAIN,
  type BridgeCapabilities,
  type BridgeOp,
  type BridgePlan,
  type CrossChainPreview,
  type Settings,
  type Wallet,
} from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";
import { insertBridgeOp } from "../../src/db/bridge-store.ts";
import { assessTradability } from "../../src/engine/tradability.ts";

// The cross-chain routes through HTTP, as the panel and API keys reach them.

const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Err = { error: string; message: string; nextAction?: string };

let dir: string;
let app: App;
let server: FastifyInstance;

async function call<T = unknown>(method: Method, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function apiKey(scope: "read" | "control" | "admin"): Promise<Record<string, string>> {
  const res = await call<{ secret: string }>("POST", "/api/api-keys", { name: `${scope} agent`, scope });
  expect(res.status).toBe(200);
  return { authorization: `Bearer ${res.body.secret}` };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-crosschain-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  await app.catalog.ensure("mock", mBTC);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

/** Both cross-chain switches off, as an owner who turned them off left them (they are on by default, ADR 0005). */
const switchOff = () => app.store.updateSettings({ crossChain: { ...DEFAULT_CROSS_CHAIN, enabled: false, autoLanes: false } });

describe("Settings > Cross-chain", () => {
  it("is on by default (ADR 0005), with bounds", async () => {
    const s = await call<Settings>("GET", "/api/settings");
    expect(s.body.crossChain).toEqual({ enabled: true, maxBridgeFeePct: 0.5, minGainPct: 1, autoLanes: true, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
  });

  it("is turned on only by the owner, never by an API key of any scope, and the general settings route can't do it", async () => {
    switchOff();
    for (const scope of ["read", "control", "admin"] as const) {
      const res = await call<Err>("PATCH", "/api/settings/cross-chain", { enabled: true }, await apiKey(scope));
      expect(res.status, scope).toBe(403);
    }
    // The general patch doesn't carry the field: it is dropped, not applied.
    const general = await call<Settings>("PATCH", "/api/settings", { crossChain: { enabled: true }, maxDepositAgeSec: 3600 }, await apiKey("admin"));
    expect(general.status).toBe(200);
    expect(general.body.crossChain.enabled).toBe(false);
    expect(general.body.maxDepositAgeSec).toBe(3600);

    const on = await call<Settings>("PATCH", "/api/settings/cross-chain", { enabled: true, minGainPct: 2 });
    expect(on.status).toBe(200);
    expect(on.body.crossChain).toEqual({ enabled: true, maxBridgeFeePct: 0.5, minGainPct: 2, autoLanes: false, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
    expect(app.store.getSettings().crossChain.enabled).toBe(true);
    expect(app.store.listEvents({ type: "settings.audit", limit: 5 }).map((e) => e.message)).toEqual([expect.stringMatching(/Cross-chain ON/)]);
  });

  it("keeps the switch and the caps of automatic lane transfers to the owner too, bounded by default", async () => {
    switchOff();
    expect((await call<Settings>("GET", "/api/settings")).body.crossChain).toMatchObject({ autoLanes: false, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
    for (const patch of [{ autoLanes: true }, { maxInTransitUsd: 5_000 }, { dailyTransferUsd: 5_000 }]) {
      const res = await call<Err>("PATCH", "/api/settings/cross-chain", patch, await apiKey("admin"));
      expect(res.status, JSON.stringify(patch)).toBe(403);
    }
    expect(app.store.getSettings().crossChain).toMatchObject({ autoLanes: false, maxInTransitUsd: 500, dailyTransferUsd: 1_000 });
    const owner = await call<Settings>("PATCH", "/api/settings/cross-chain", { autoLanes: true, maxInTransitUsd: 100 });
    expect(owner.body.crossChain).toMatchObject({ autoLanes: true, maxInTransitUsd: 100, dailyTransferUsd: 1_000, enabled: false });
    expect(app.store.listEvents({ type: "settings.audit", limit: 5 }).map((e) => e.message)).toEqual([
      expect.stringMatching(/lane transfers ON, in transit up to \$100/),
    ]);
    expect((await call<Err>("PATCH", "/api/settings/cross-chain", { maxInTransitUsd: -1 })).status).toBe(400);
  });

  it("changes only the fields a patch names: an omitted switch or cap keeps its value, never its default", async () => {
    switchOff();
    await call<Settings>("PATCH", "/api/settings/cross-chain", { maxInTransitUsd: 100, dailyTransferUsd: 200 });
    const res = await call<Settings>("PATCH", "/api/settings/cross-chain", { minGainPct: 3 });
    expect(res.body.crossChain).toEqual({ enabled: false, maxBridgeFeePct: 0.5, minGainPct: 3, autoLanes: false, maxInTransitUsd: 100, dailyTransferUsd: 200 });
  });

  it("validates its bounds and refuses unknown fields", async () => {
    switchOff();
    expect((await call<Err>("PATCH", "/api/settings/cross-chain", { minGainPct: 99 })).status).toBe(400);
    expect((await call<Err>("PATCH", "/api/settings/cross-chain", { maxBridgeFeePct: -1 })).status).toBe(400);
    expect((await call<Err>("PATCH", "/api/settings/cross-chain", { enabled: true, secret: 1 })).status).toBe(400);
    expect(app.store.getSettings().crossChain.enabled).toBe(false);
  });
});

describe("POST /api/crosschain/preview", () => {
  it("compares routes for a token, read-only, for any API key scope", async () => {
    await assessTradability(app, { chain: "mock", token: mBTC, sizesUsd: [10, 100] });
    const res = await call<CrossChainPreview>(
      "POST",
      "/api/crosschain/preview",
      { sourceChain: "mock", amountUsd: 50, target: { chain: "mock", token: mBTC } },
      await apiKey("read"),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const kinds = res.body.options.map((o) => o.kind);
    expect(kinds).toEqual(["local_buy", "accumulate"]);
    expect(res.body.options[0]).toMatchObject({ kind: "local_buy", feasible: true, executable: true, chain: "mock" });
    expect(res.body.recommended?.kind).toBe("local_buy");
    expect(res.body.settings.enabled).toBe(true);
    expect(res.body.notes.join(" ")).toMatch(/Preview only/);
    // Reading changes nothing: no operation exists, nothing is queued.
    expect(app.store.db.prepare("SELECT COUNT(*) n FROM bridge_ops").get()).toEqual({ n: 0 });
    expect(app.store.listExecutions({ limit: 1, offset: 0 }).total).toBe(0);
  });

  it("says a token was never assessed instead of guessing, and what to run", async () => {
    const res = await call<CrossChainPreview>("POST", "/api/crosschain/preview", {
      sourceChain: "mock",
      amountUsd: 50,
      target: { chain: "mock", token: mBTC },
    });
    expect(res.status).toBe(200);
    expect(res.body.options[0]).toMatchObject({ kind: "local_buy", feasible: false, needs: [`get_tradability mock ${mBTC.toLowerCase()}`] });
    expect(res.body.recommended?.kind).toBe("accumulate");
  });

  it("answers with what is wrong: an unknown token, a disabled chain, the wrong shape", async () => {
    const unknown = await call<Err>("POST", "/api/crosschain/preview", {
      sourceChain: "mock",
      amountUsd: 5,
      target: { chain: "mock", token: "0x000000000000000000000000000000000000dead" },
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error).toBe("not_in_catalog");
    const disabled = await call<Err>("POST", "/api/crosschain/preview", { sourceChain: "ethereum", amountUsd: 5, target: { underlying: "NVDA" } });
    expect(disabled.status).toBe(400);
    expect(disabled.body.error).toBe("chain_disabled");
    const none = await call<Err>("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: 5, target: { underlying: "ZZZZ" } });
    expect(none.status).toBe(404);
    expect((await call("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: 5, target: {} })).status).toBe(400);
    expect(
      (await call("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: 5, target: { underlying: "NVDA", token: "x", chain: "mock" } })).status,
    ).toBe(400);
    expect((await call("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: -1, target: { underlying: "NVDA" } })).status).toBe(400);
  });

  it("refuses a wallet that isn't on the source chain, and one that doesn't exist", async () => {
    app.store.insertWallet({ id: "w-eth", chain: "ethereum", address: `0x${"1".repeat(40)}`, label: "Elsewhere", role: "deposit", secret: null });
    const target = { chain: "mock", token: mBTC };
    const wrong = await call<Err>("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: 5, target, walletId: "w-eth" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toBe("wallet_chain");
    expect((await call("POST", "/api/crosschain/preview", { sourceChain: "mock", amountUsd: 5, target, walletId: "nope" })).status).toBe(404);
  });
});

describe("bridge operations over HTTP", () => {
  it("refuses to plan while cross-chain is off, and every API key whatever its scope", async () => {
    switchOff();
    const body = { sourceWalletId: "a", destWalletId: "b", amount: "1000000" };
    const off = await call<Err>("POST", "/api/crosschain/bridges", body);
    expect(off.status).toBe(409);
    expect(off.body.error).toBe("cross_chain_disabled");
    expect(off.body.nextAction).toMatch(/Settings/);
    for (const scope of ["read", "control", "admin"] as const) {
      const keyed = await apiKey(scope);
      expect((await call("POST", "/api/crosschain/bridges", body, keyed)).status, scope).toBe(403);
      for (const action of ["approve", "cancel", "resume", "requote"]) {
        const res = await call("POST", `/api/crosschain/bridges/op-1/${action}`, { planHash: "x".repeat(32), confirm: true }, keyed);
        expect(res.status, `${scope} ${action}`).toBe(403);
      }
    }
  });

  it("lists nothing at first, reads for any key, and says not found for an unknown operation", async () => {
    const keyed = await apiKey("read");
    expect((await call<unknown[]>("GET", "/api/crosschain/bridges", undefined, keyed)).body).toEqual([]);
    expect((await call("GET", "/api/crosschain/bridges/nope", undefined, keyed)).status).toBe(404);
    expect((await call("POST", "/api/crosschain/bridges/nope/approve", { planHash: "x".repeat(32), confirm: true })).status).toBe(404);
    expect((await call("POST", "/api/crosschain/bridges/nope/cancel")).status).toBe(404);
  });

  it("filters to open operations and one strategy before the list's row cap", async () => {
    const op = (state: "PLANNED" | "DELIVERED" | "RECOVERY_REQUIRED", strategyId: string | null) => {
      const row = insertBridgeOp(app.store, {
        kind: strategyId ? "lane" : "manual",
        strategyId,
        adapter: "relay",
        sourceChain: "ethereum",
        destChain: "bsc",
        sourceWalletId: "a",
        destWalletId: "b",
        recipient: `0x${"3".repeat(40)}`,
        sourceAsset: `0x${"4".repeat(40)}`,
        destAsset: `0x${"5".repeat(40)}`,
        amount: "1000000",
        plan: {
          adapter: "relay",
          speed: "standard",
          minFinalityThreshold: 2000,
          maxFee: "0",
          minReceive: "990000",
          buy: null,
          maxWaitSec: 1800,
        } satisfies BridgePlan,
        createdBy: "policy",
      });
      app.store.db.prepare("UPDATE bridge_ops SET state = ? WHERE id = ?").run(state, row.id);
      return row.id;
    };
    const done = op("DELIVERED", "s1");
    const stuck = op("RECOVERY_REQUIRED", "s1");
    const other = op("PLANNED", "s2");
    const ids = async (query: string) =>
      (await call<BridgeOp[]>("GET", `/api/crosschain/bridges${query}`, undefined, await apiKey("read"))).body.map((o) => o.id).sort();
    expect(await ids("")).toEqual([done, stuck, other].sort());
    expect(await ids("?open=true")).toEqual([stuck, other].sort());
    expect(await ids("?strategyId=s1")).toEqual([done, stuck].sort());
    expect(await ids("?open=true&strategyId=s1")).toEqual([stuck]);
  });

  it("reports what can be bridged where: Ethereum and Solana planned only, never BNB Smart Chain", async () => {
    switchOff();
    const res = await call<BridgeCapabilities>("GET", "/api/crosschain/capabilities", undefined, await apiKey("read"));
    expect(res.status).toBe(200);
    expect(res.body.enabled).toBe(false);
    const pairs = res.body.adapters[0]!.pairs;
    expect(pairs.find((p) => p.from === "ethereum" && p.to === "solana")).toMatchObject({
      supported: true,
      executable: false,
      reason: expect.stringMatching(/Not executable yet/),
    });
    expect(pairs.find((p) => p.from === "ethereum" && p.to === "bsc")).toMatchObject({
      supported: false,
      reason: expect.stringMatching(/BNB Smart Chain is not a USDC CCTP chain/),
    });
    expect(pairs.some((p) => p.executable)).toBe(false);
    expect(pairs.some((p) => p.from === "ethereum" && p.to === "sepolia")).toBe(false); // a test network and a main network are never paired
  });
});

describe("the executor gives way to a bridge", () => {
  it("starts nothing on a wallet a bridge transaction is in flight on", async () => {
    const w = app.store.insertWallet({ id: "w-watch", chain: "mock", address: `0x${"2".repeat(40)}`, label: "w", role: "deposit", secret: null }) as Wallet & {
      id: string;
    };
    const add = () =>
      app.store.insertExecution({
        kind: "manual_buy",
        mode: "paper",
        status: "pending",
        chain: "mock",
        walletId: w.id,
        depositId: null,
        strategyId: null,
        parentId: null,
        assetIn: "native",
        assetOut: mBTC,
        amountIn: "1000",
        toAddress: null,
      })!;
    const held = add();
    app.executor.walletsHeldByOthers = () => new Set([w.id]);
    await app.executor.tick();
    expect(app.store.getExecution(held.id)!.status).toBe("pending");
    expect(app.store.getExecution(held.id)!.attempts).toBe(0);
    app.executor.walletsHeldByOthers = () => new Set();
    await app.executor.tick();
    expect(app.store.getExecution(held.id)!.status).not.toBe("pending"); // processed (a watch-only wallet can't sign: it ends)
  });

  it("lends a wallet's turn, and refuses it while a step of that wallet runs", async () => {
    let inside = false;
    const first = await app.executor.exclusive("w1", async () => {
      inside = true;
      expect(await app.executor.exclusive("w1", async () => "nested")).toBeNull();
      expect(await app.executor.exclusive("w2", async () => "other wallet")).toBe("other wallet");
      return "ran";
    });
    expect(inside).toBe(true);
    expect(first).toBe("ran");
    expect(await app.executor.exclusive("w1", async () => "again")).toBe("again"); // released
  });
});
