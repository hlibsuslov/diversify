import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_WATCHED_KEPT, type ApiKeyScope, type Watchlist, type WatchToken } from "@diversify/shared";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

const USDC: WatchToken = { chain: "ethereum", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" };
const JUP: WatchToken = { chain: "solana", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" };
const nth = (n: number): WatchToken => ({ chain: "bsc", address: `0x${n.toString(16).padStart(40, "0")}` });

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-watchlist-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

function key(scope: ApiKeyScope): Record<string, string> {
  app.store.db
    .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(`k-${scope}`, scope, scope, createHash("sha256").update(`test-${scope}`).digest("hex"), new Date().toISOString());
  return { authorization: `Bearer test-${scope}` };
}
async function call(method: "GET" | "POST" | "DELETE", url: string, tokens?: WatchToken[], headers: Record<string, string> = {}) {
  const res = await server.inject({ method, url, headers, ...(tokens && { payload: { tokens } }) });
  return { status: res.statusCode, tokens: (res.json() as Watchlist).tokens };
}

describe("the watchlist on the server", () => {
  it("keeps the owner's order, and a repeat (in any spelling of the address) once", async () => {
    expect((await call("GET", "/api/watchlist")).tokens).toEqual([]);
    const put = await call("POST", "/api/watchlist", [JUP, { ...USDC, address: USDC.address.toUpperCase().replace("0X", "0x") }, USDC]);
    expect(put).toEqual({ status: 200, tokens: [JUP, USDC] });
    expect((await call("GET", "/api/watchlist")).tokens).toEqual([JUP, USDC]);
    expect((await call("DELETE", `/api/watchlist/solana/${JUP.address}`)).tokens).toEqual([USDC]);
    expect((await call("POST", "/api/watchlist", [JUP])).tokens).toEqual([USDC, JUP]);
  });

  it("takes in browsers' lists after its own, sent twice changes nothing, and two full browsers lose nothing", async () => {
    const [a, b] = [Array.from({ length: 12 }, (_, i) => nth(i + 1)), Array.from({ length: 12 }, (_, i) => nth(i + 8))];
    await call("POST", "/api/watchlist", a);
    await call("POST", "/api/watchlist", b);
    expect((await call("POST", "/api/watchlist", b)).tokens).toEqual(Array.from({ length: 19 }, (_, i) => nth(i + 1)));
  });

  it("refuses an import it can't keep whole, and keeps what it had", async () => {
    const full = Array.from({ length: MAX_WATCHED_KEPT }, (_, i) => nth(i + 1));
    await call("POST", "/api/watchlist", full);
    expect((await call("POST", "/api/watchlist", [JUP])).status).toBe(409);
    expect((await call("POST", "/api/watchlist", full)).status).toBe(200);
    expect((await call("GET", "/api/watchlist")).tokens).toHaveLength(MAX_WATCHED_KEPT);
  });

  it.each(["read", "control", "admin", "full"] as const)("an API key (%s) reads it and never changes it", async (scope) => {
    await call("POST", "/api/watchlist", [USDC]);
    const h = key(scope);
    expect(await call("GET", "/api/watchlist", undefined, h)).toEqual({ status: 200, tokens: [USDC] });
    expect((await call("DELETE", `/api/watchlist/ethereum/${USDC.address}`, undefined, h)).status).toBe(403);
    expect((await call("POST", "/api/watchlist", [JUP], h)).status).toBe(403);
    expect((await call("GET", "/api/watchlist")).tokens).toEqual([USDC]);
  });
});
