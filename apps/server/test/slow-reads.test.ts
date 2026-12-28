import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildServer } from "../src/api/http.ts";
import { type App, createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";

let dir: string;
let app: App;
let server: FastifyInstance;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-slow-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  server.route({
    method: ["GET", "POST"],
    url: "/api/slow/:id",
    handler: async () => {
      await new Promise((resolve) => setTimeout(resolve, 520));
      return { ok: true };
    },
  });
});
afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});
const written = () => app.store.listEvents({ type: "api.slow", limit: 50 });

it("a slow read is written down once an hour, by its route and never by what was asked", async () => {
  await Promise.all(["w1", "w2"].map((id) => server.inject({ url: `/api/slow/${id}?search=private` })));
  expect(written()).toMatchObject([{ level: "info", category: "system", data: { route: "/api/slow/:id", ms: expect.any(Number) } }]);
  expect(written()[0]!.message).toMatch(/^GET \/api\/slow\/:id took \d{3,} ms$/);
  expect(JSON.stringify(written())).not.toMatch(/private|w1/);
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 3_600_001 });
  try {
    await server.inject({ url: "/api/slow/w1" });
  } finally {
    vi.useRealTimers();
  }
  expect(written()).toHaveLength(2);
});

it("a fast read, a write and the live stream are not", async () => {
  await server.inject({ url: "/api/overview" });
  await server.inject({ method: "POST", url: "/api/slow/w1" });
  const { port } = new URL(await server.listen({ host: "127.0.0.1", port: 0 }));
  const stream = new AbortController();
  await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: stream.signal });
  await new Promise((resolve) => setTimeout(resolve, 520));
  stream.abort();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(written()).toEqual([]);
});
