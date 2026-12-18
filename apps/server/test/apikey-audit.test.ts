import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

// Every write an API key makes, allowed or refused, leaves an audit event; reads and quotes don't.

let dir: string;
let app: App;
let server: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-apikey-audit-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function key(scope: "read" | "control" | "admin"): Promise<{ id: string; auth: Record<string, string> }> {
  const res = await server.inject({ method: "POST", url: "/api/api-keys", payload: { name: `${scope} agent`, scope } });
  const body = res.json() as { id: string; secret: string };
  return { id: body.id, auth: { authorization: `Bearer ${body.secret}` } };
}

const audits = () => app.store.listEvents({ type: "apikey.audit", limit: 50 });

describe("apikey.audit", () => {
  it("records an applied replan but not its dry run", async () => {
    const admin = await key("admin");
    await server.inject({ method: "POST", url: "/api/strategies/nope/replan", payload: { dryRun: true }, headers: admin.auth });
    expect(audits()).toEqual([]);
    await server.inject({ method: "POST", url: "/api/strategies/nope/replan", payload: { dryRun: false }, headers: admin.auth });
    expect(audits().map((e) => e.data)).toEqual([expect.objectContaining({ method: "POST", path: "/api/strategies/:id/replan", params: { id: "nope" } })]);
  });

  it("records a key's writes with its id, scope, method, path and status, refused ones too", async () => {
    const admin = await key("admin");
    const read = await key("read");
    await server.inject({ method: "PATCH", url: "/api/settings", payload: { globalMaxTradeUsd: 50 }, headers: admin.auth });
    await server.inject({ method: "POST", url: "/api/settings/kill-switch", payload: { on: true, reason: "test" }, headers: read.auth });
    const events = audits();
    expect(events.map((e) => e.data)).toEqual([
      {
        keyId: read.id,
        scope: "read",
        method: "POST",
        path: "/api/settings/kill-switch",
        status: 403,
        groupKey: `apikey.audit|${read.id}|POST|/api/settings/kill-switch|403`,
      },
      { keyId: admin.id, scope: "admin", method: "PATCH", path: "/api/settings", status: 200 },
    ]);
    expect(events.every((e) => e.category === "security")).toBe(true);
    expect(JSON.stringify(events)).not.toContain("Bearer");
  });

  it("leaves reads, quotes and previews out, and the owner's own session", async () => {
    const read = await key("read");
    await server.inject({ method: "GET", url: "/api/overview", headers: read.auth });
    await server.inject({ method: "POST", url: "/api/trade/quote", payload: {}, headers: read.auth });
    await server.inject({ method: "PATCH", url: "/api/settings", payload: { globalMaxTradeUsd: 50 } });
    expect(audits()).toEqual([]);
  });

  it("folds a key's repeated refusals into one row with a count, so they can't flood the log", async () => {
    const read = await key("read");
    for (let i = 0; i < 40; i++) await server.inject({ method: "PATCH", url: "/api/settings", payload: {}, headers: read.auth });
    const rows = audits();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ count: 40, data: expect.objectContaining({ keyId: read.id, status: 403 }) });
  });

  it("records an unrouted path cut short and without control characters", async () => {
    const admin = await key("admin");
    await server.inject({ method: "POST", url: `/api/nope/${"a".repeat(400)}%0A%1Bforged`, payload: {}, headers: admin.auth });
    const [row] = audits();
    const path = ((row?.data ?? {}) as { path?: string }).path ?? "";
    expect(path.length).toBeGreaterThan(0);
    expect(path.length).toBeLessThanOrEqual(200);
    expect(path).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(row?.message).not.toMatch(/[\u0000-\u001f\u007f]/);
  });

  it("shows a key below admin only its own audit rows; an admin key and the owner see all", async () => {
    const one = await key("read");
    const two = await key("control");
    const admin = await key("admin");
    await server.inject({ method: "PATCH", url: "/api/settings", payload: {}, headers: one.auth });
    await server.inject({ method: "PATCH", url: "/api/settings", payload: {}, headers: two.auth });
    const seen = async (headers: Record<string, string>) =>
      ((await server.inject({ method: "GET", url: "/api/events?type=apikey.audit&limit=50", headers })).json() as { data: { keyId: string } }[]).map(
        (e) => e.data.keyId,
      );
    expect(await seen(one.auth)).toEqual([one.id]);
    expect(await seen(two.auth)).toEqual([two.id]);
    expect((await seen(admin.auth)).sort()).toEqual([one.id, two.id].sort());
    expect((await seen({})).sort()).toEqual([one.id, two.id].sort());
  });
});
