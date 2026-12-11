import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { createApp, type App } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import pkg from "../package.json" with { type: "json" };

let dir: string;
let app: App | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-health-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  app?.stop();
  app = null;
  rmSync(dir, { recursive: true, force: true });
});

it("/api/health reports the version from package.json, so a release bumps it in one place", async () => {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet" }));
  const server = await buildServer(app);
  const res = await server.inject({ method: "GET", url: "/api/health" });
  await server.close();
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ ok: true, version: pkg.version });
});
