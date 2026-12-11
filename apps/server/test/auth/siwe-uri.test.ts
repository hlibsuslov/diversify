import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

const ADDRESS = "0x9858effd232b4033e47d90003d41ec34ecaeda94";
let dir: string;
let app: App | null = null;
let server: FastifyInstance | null = null;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "diversify-siwe-"));
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await server?.close();
  app?.stop();
  app = null;
  server = null;
  rmSync(dir, { recursive: true, force: true });
});

async function message(env: Record<string, string>, host: string): Promise<string> {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", ...env }));
  server = await buildServer(app);
  const res = await server.inject({ method: "POST", url: "/api/auth/challenge", headers: { host }, payload: { kind: "evm", address: ADDRESS } });
  expect(res.statusCode).toBe(200);
  return res.json<{ message: string }>().message;
}

describe("sign-in message", () => {
  it("names the allowlisted host and uses http on a plain-http setup", async () => {
    const text = await message({}, "localhost:8787");
    expect(text).toContain("localhost:8787 wants you to sign in");
    expect(text).toContain("\nURI: http://localhost:8787\n");
  });

  it("uses https when the instance is served over HTTPS (DIVERSIFY_COOKIE_SECURE)", async () => {
    const text = await message({ DIVERSIFY_COOKIE_SECURE: "true", DIVERSIFY_ALLOWED_HOSTS: "diversify.example.com" }, "diversify.example.com");
    expect(text).toContain("diversify.example.com wants you to sign in");
    expect(text).toContain("\nURI: https://diversify.example.com\n");
  });
});
