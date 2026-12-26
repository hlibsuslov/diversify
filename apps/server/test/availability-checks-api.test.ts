import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AvailabilityCheck, TokenPage as TokenPageSchema } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { buildServer } from "../src/api/http.ts";
import { type App, createApp } from "../src/app.ts";
import { MOCK_TOKENS } from "../src/chains/mock/driver.ts";
import { loadConfig } from "../src/config.ts";
import { TooManyChecksError } from "../src/engine/availability-checks.ts";
import { pacedVenue, useVenue } from "./support/paced-venue.ts";

type TokenPage = z.infer<typeof TokenPageSchema>;
const [, mBTC] = MOCK_TOKENS.map((t) => t.address) as [string, string];
let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-checks-api-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }), { liquidity: { simulator: true } });
  server = await buildServer(app);
  await app.catalog.ensure("mock", mBTC);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

const url = (address: string, chain = "mock") => `/api/tokens/${chain}/${address}/check`;
const post = (to: string, payload: object = {}, headers: Record<string, string> = {}) => server.inject({ method: "POST", url: to, payload, headers });
const read = async (depth = "quick") => (await server.inject({ method: "GET", url: `${url(mBTC)}?depth=${depth}` })).json() as AvailabilityCheck;

describe("/api/tokens/:chain/:address/check", () => {
  it("starts a check, says how it stands until it ends, and the token list then shows its answer; a read key may ask", async () => {
    expect(await read()).toMatchObject({ state: "idle", availability: null });
    const key = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } });
    const headers = { authorization: `Bearer ${(key.json() as { secret: string }).secret}` };
    const res = await post(url(mBTC), {}, headers);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ depth: "quick", state: "running", wait: null, steps: [] });
    await vi.waitFor(async () => expect((await read()).state).toBe("done"));
    const { availability } = await read();
    expect(availability).toMatchObject({ canBuy: true, canSell: true, fromUsd: 5 });
    const page = (await server.inject({ method: "GET", url: "/api/tokens?chain=mock" })).json() as TokenPage;
    expect(page.availability?.[`mock:${mBTC}`]).toEqual(availability);
    // Only the measurement is served as one.
    expect((await server.inject({ method: "GET", url: `/api/tradability/mock/${mBTC}` })).statusCode).toBe(404);
  });

  it("a full check gives the ladder", async () => {
    await post(url(mBTC), { depth: "full" });
    await vi.waitFor(async () => expect((await read("full")).state).toBe("done"));
    expect((await server.inject({ method: "GET", url: `/api/tradability/mock/${mBTC}` })).statusCode).toBe(200);
  });

  it("refuses what it can't check, and says so", async () => {
    expect((await post(url("0x00000000000000000000000000000000000000ff"))).json()).toMatchObject({ error: "not_in_catalog" });
    expect((await post(url(mBTC, "solana"))).json()).toMatchObject({ error: "chain_disabled" });
    expect((await post(url(mBTC), { depth: "deep" })).statusCode).toBe(400);
    vi.spyOn(app.checks, "start").mockImplementation(() => {
      throw new TooManyChecksError(20);
    });
    expect((await post(url(mBTC))).statusCode).toBe(429);
  });
});

it("showing tokens asks no venue, however many are listed", async () => {
  const venue = pacedVenue();
  useVenue(app, venue);
  const address = (i: number) => `0x${(i + 1).toString(16).padStart(40, "0")}`;
  for (let i = 0; i < 600; i++) {
    const seed = { chain: "bsc" as const, address: address(i), symbol: `T${i}`, name: `T${i}`, decimals: 18, logoUrl: null };
    app.store.upsertTokenSeed({ ...seed, source: "test", verified: true, tags: [] });
  }
  const get = async (path: string) => (await server.inject({ method: "GET", url: path })).json() as never;
  for (const limit of [50, 500]) {
    const page = (await get(`/api/tokens?chain=bsc&limit=${limit}`)) as TokenPage;
    expect(page.items).toHaveLength(limit);
    // Nobody asked about them: absent, which reads "not checked", not "checking".
    expect(page.availability).toEqual({});
  }
  await get("/api/assets/catalog?kind=crypto&limit=50");
  await get("/api/assets/representations?query=T1");
  await post("/api/liquidity", { tokens: Array.from({ length: 50 }, (_, i) => ({ chain: "bsc", address: address(i) })), check: false });
  expect(app.liquidity.pending()).toBe(0);
  await app.liquidity.step();
  expect(venue.requests).toEqual([]);
});
