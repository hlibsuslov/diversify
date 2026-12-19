import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LANE_RUNNABLE, laneRoutes, routeCostUsd, type LanePreview } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

let dir: string;
let app: App;
let server: FastifyInstance;

async function post<T>(body: unknown, headers: Record<string, string> = {}) {
  const res = await server.inject({ method: "POST", url: "/api/crosschain/lanes/preview", payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-lanes-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("POST /api/crosschain/lanes/preview", () => {
  it("answers any key scope with the plan, and the owner's bridge fee limit as the default", async () => {
    const key = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: "reader", scope: "read" } });
    const res = await post<LanePreview>(
      { shares: [{ chain: "mock", bps: 10_000 }], deposit: { chain: "mock", coin: "USDT", usd: 10 } },
      { authorization: `Bearer ${(key.json() as { secret: string }).secret}` },
    );
    expect(res.status).toBe(200);
    expect(res.body.maxFeePct).toBe(0.5);
    expect(res.body.plan.lanes).toEqual([{ chain: "mock", bps: 10_000, usd: 10, local: true }]);
    expect(res.body.plan.transfers).toEqual([]);
  });

  it("marks a route executable exactly when the lane funder runs its provider", async () => {
    await server.close();
    app.stop();
    app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,solana", DIVERSIFY_AUTH: "none" }));
    server = await buildServer(app);
    const res = await post<LanePreview>({
      shares: [
        { chain: "ethereum", bps: 5_000 },
        { chain: "solana", bps: 5_000 },
      ],
      deposit: { chain: "ethereum", coin: "USDT", usd: 100 },
    });
    expect(res.status).toBe(200);
    expect(res.body.routes.some((r) => r.provider === "relay")).toBe(true);
    for (const r of res.body.routes) expect(r.executable).toBe(r.from.chain === r.to.chain || LANE_RUNNABLE.has(r.provider));
  });

  it("refuses a chain this server doesn't run, and shares that aren't 100%", async () => {
    const off = await post<{ error: string }>({
      shares: [
        { chain: "mock", bps: 5_000 },
        { chain: "solana", bps: 5_000 },
      ],
      deposit: { chain: "mock", coin: "USDT", usd: 10 },
    });
    expect(off.status).toBe(400);
    expect(off.body.error).toBe("chain_disabled");
    const bad = await post<{ error: string }>({ shares: [{ chain: "mock", bps: 4_000 }], deposit: { chain: "mock", coin: "USDT", usd: 10 } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("bad_shares");
  });
});

describe("the lane route model", () => {
  it("calls only Relay runnable: the lane funder pays through Relay alone", () => {
    expect([...LANE_RUNNABLE]).toEqual(["relay"]);
  });
  const all = laneRoutes(() => true);
  it("lets only same-chain swaps run, and says why the others can't", () => {
    for (const r of all) {
      expect(r.executable).toBe(r.from.chain === r.to.chain);
      if (!r.executable) expect(r.reason).toBeTruthy();
    }
  });
  it("leaves out routes of disabled chains", () => {
    expect(laneRoutes((c) => c === "solana").every((r) => r.from.chain === "solana" && r.to.chain === "solana")).toBe(true);
  });
});

describe("the lane route model against the measured quotes", () => {
  const short: Record<string, string> = { eth: "ethereum", bsc: "bsc", sol: "solana" };
  const asset = (s: string) => {
    const [c, coin] = s.split(".") as [string, "USDT" | "USDC"];
    return { chain: short[c], coin };
  };
  const rows = readFileSync(join(import.meta.dirname, "../fixtures/relay-quotes-2026-12-17.jsonl"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as { src: string; dst: string; usd: number; costUsd: number });
  const routes = laneRoutes(() => true);

  it("prices every measured pair, and never below what the quote cost", () => {
    expect(rows).toHaveLength(60);
    for (const q of rows) {
      const from = asset(q.src);
      const to = asset(q.dst);
      const r = routes.find(
        (x) => x.from.chain === from.chain && x.from.coin === from.coin && x.to.chain === to.chain && x.to.coin === to.coin && x.provider !== "cctp",
      );
      expect(r, `${q.src}>${q.dst}`).toBeDefined();
      const model = routeCostUsd(r!, q.usd);
      // A day's premium between the coins is not counted as a gain: the model may cost more, never less.
      expect(model, `${q.src}>${q.dst} $${q.usd}`).toBeGreaterThanOrEqual(q.costUsd - 0.002);
      if (q.costUsd > 0) expect(model - q.costUsd, `${q.src}>${q.dst} $${q.usd}`).toBeLessThan(0.75);
    }
  });
});
