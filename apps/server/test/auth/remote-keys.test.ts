import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DOOR_HEADER } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { type App, createApp } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

const PASSWORD = "correct horse battery staple";
const ENV = { DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", DIVERSIFY_PUBLIC_MCP_HOST: "MCP.example.com " };
type Headers = Record<string, string>;
const DOOR = { [DOOR_HEADER]: "1" };
let dir: string;
let app: App;
let server: FastifyInstance;
let browser: Headers;

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const bounds = () => ({ strategies: [], dailyBuyUsd: 100, dailySendUsd: 100, expiresAt: inDays(90) });

async function call(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, headers: Headers = browser, payload?: object) {
  const res = await server.inject({ method, url, headers, ...(payload && { payload }) });
  return { status: res.statusCode, body: res.json() as Record<string, never> & Record<string, unknown> };
}
const invite = (over: object = {}, key: object = {}, headers?: Headers) =>
  call("POST", "/api/auth/device/invite", headers, {
    client: "chatgpt",
    password: PASSWORD,
    key: { name: "ChatGPT", scope: "full", bounds: bounds(), ...key },
    ...over,
  });
const redeem = (code: unknown, client?: string) => call("POST", "/api/auth/device/token", DOOR, { deviceCode: code, ...(client && { client }) });
const whoami = (key: unknown, extra: Headers = {}) => call("GET", "/api/whoami", { authorization: `Bearer ${key}`, ...extra });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-remote-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, ...ENV }));
  server = await buildServer(app);
  const wallet = privateKeyToAccount(generatePrivateKey());
  const setupCode = app.auth.issueSetupCode()!;
  const { message } = (await call("POST", "/api/auth/challenge", {}, { kind: "evm", address: wallet.address })).body as unknown as { message: string };
  const signature = await wallet.signMessage({ message });
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/verify",
    payload: { kind: "evm", address: wallet.address, message, signature, setupCode },
  });
  browser = { cookie: `diversify_session=${res.cookies[0]!.value}` };
  await call("POST", "/api/vault/init", browser, { password: PASSWORD });
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("a hosted app's code", () => {
  it("becomes one key for the internet, held to what the owner chose, and tells the owner", async () => {
    expect((await call("GET", "/api/auth/device/door")).body).toEqual({ mcpUrl: "https://mcp.example.com/mcp" });
    const made = await invite();
    expect(made.body).toMatchObject({ mcpUrl: "https://mcp.example.com/mcp", code: expect.stringMatching(/^[\w-]{43}$/) });
    expect((await call("GET", "/api/api-keys")).body).toEqual([]);

    const given = (await redeem(made.body.code, "chatgpt")).body;
    expect(given).toMatchObject({ status: "approved_key", scope: "full", expiresAt: expect.any(String) });
    expect((await whoami(given.key, DOOR)).body).toMatchObject({ scope: "full", bounds: { strategies: [], dailyBuyUsd: 100, dailySendUsd: 100 } });
    expect((await call("GET", "/api/api-keys")).body).toMatchObject([{ id: given.keyId, remote: true }]);
    expect((await redeem(made.body.code, "chatgpt")).body).toEqual({ status: "expired" });

    const [record] = app.store.listEvents({ type: "settings.audit", limit: 1 });
    expect(record).toMatchObject({ level: "warn", data: { remoteKey: "ChatGPT", via: "internet", client: "chatgpt" } });
    const log = JSON.stringify(app.store.listEvents({ limit: 50 }));
    expect(log).not.toContain(given.key);
    expect(log).not.toContain(made.body.code);
  });

  it("is spent by its own app alone, and a terminal's code is not spent at the door", async () => {
    const { code } = (await invite()).body;
    for (const other of ["claude", undefined]) expect((await redeem(code, other)).body).toEqual({ status: "expired" });
    expect((await redeem(code, "chatgpt")).body.status).toBe("approved_key");

    const terminal = (await call("POST", "/api/auth/device/start", {}, { name: "me", grant: "key" })).body;
    await call("POST", "/api/auth/device/approve", browser, { userCode: terminal.userCode, key: { name: "k", scope: "read" } });
    expect((await redeem(terminal.deviceCode, "chatgpt")).body).toEqual({ status: "expired" });
    expect((await redeem(terminal.deviceCode)).body.status).toBe("approved_key");
  });

  it("ends after ten minutes, and with signing out everywhere else", async () => {
    const first = (await invite()).body;
    await call("DELETE", "/api/auth/sessions");
    expect((await redeem(first.code, "chatgpt")).body).toEqual({ status: "expired" });
    const second = (await invite()).body;
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    expect((await redeem(second.code, "chatgpt")).body).toEqual({ status: "expired" });
  });

  it("can't be found by typing a short code", async () => {
    await invite();
    for (const userCode of ["--------", "        "]) expect((await call("POST", "/api/auth/device/lookup", browser, { userCode })).status).toBe(404);
  });

  it.each(["read", "control", "admin", "full"])("takes the master password for a %s key", async (scope) => {
    expect((await invite({ password: undefined }, { scope })).body.error).toBe("password_required");
    expect((await invite({ password: "wrong" }, { scope })).body.error).toBe("wrong_password");
    expect((await invite({}, { scope })).status).toBe(200);
  });

  it("is given only to an owner's wallet session", async () => {
    const { secret } = (await call("POST", "/api/api-keys", browser, { name: "k", scope: "full", password: PASSWORD })).body;
    const key = { authorization: `Bearer ${secret}` };
    expect((await invite({}, {}, key)).status).toBe(403);
    expect((await call("GET", "/api/auth/device/door", key)).status).toBe(403);
    expect((await invite({}, {}, {})).status).toBe(401);
  });

  it("needs a public name", async () => {
    app.config.publicMcpHost = null;
    expect((await call("GET", "/api/auth/device/door")).body).toEqual({ mcpUrl: null });
    expect((await invite()).body.error).toBe("no_public_door");
  });
});

describe("a key for the internet", () => {
  const create = (over: object = {}) =>
    call("POST", "/api/api-keys", browser, { name: "n8n", scope: "full", remote: true, password: PASSWORD, bounds: bounds(), ...over });

  it.each([
    ["an end", "read", { expiresAt: null }],
    ["an end within 90 days", "read", { expiresAt: inDays(92) }],
    ["a buy limit", "admin", { dailyBuyUsd: null }],
    ["a send limit", "full", { dailySendUsd: null }],
  ])("needs %s", async (_, scope, change) => {
    const wrong = { ...bounds(), ...change };
    expect((await create({ scope, bounds: wrong })).body.error).toBe("remote_needs_limits");
    expect((await invite({}, { scope, bounds: wrong })).body.error).toBe("remote_needs_limits");
    // It can't lose one later either.
    const { id } = (await create({ scope })).body;
    expect((await call("PATCH", `/api/api-keys/${id}`, browser, { bounds: change, password: PASSWORD })).body.error).toBe("remote_needs_limits");
  });

  it("is the only kind the door takes; it works at home too, and nothing else is a way in from there", async () => {
    const remote = (await create()).body;
    const local = (await call("POST", "/api/api-keys", browser, { name: "home", scope: "full", password: PASSWORD })).body;
    expect(local.remote).toBe(false);
    expect((await whoami(local.secret)).status).toBe(200);
    expect((await whoami(local.secret, DOOR)).status).toBe(401);
    expect((await whoami(remote.secret)).status).toBe(200);
    expect((await whoami(remote.secret, DOOR)).status).toBe(200);
    // Not even the owner's own session.
    expect((await call("GET", "/api/whoami", { ...browser, ...DOOR })).status).toBe(401);
  });

  it("takes the password to make and to widen, whatever its scope, and stays for the internet", async () => {
    expect((await create({ scope: "read", password: undefined })).body.error).toBe("password_required");
    const { id } = (await create({ scope: "admin" })).body;
    const patch = (body: object) => call("PATCH", `/api/api-keys/${id}`, browser, body);
    expect((await patch({ bounds: { dailyBuyUsd: 50 } })).body.remote).toBe(true);
    expect((await patch({ bounds: { dailyBuyUsd: 60 } })).body.error).toBe("password_required");
    expect((await patch({ bounds: { dailyBuyUsd: 60 }, remote: false })).status).toBe(400);
  });
});

describe("the public name", () => {
  const load = (env: object) => loadConfig({ DIVERSIFY_DATA_DIR: dir, ...env });
  it.each(["https://mcp.example.com", "mcp.example.com:443", "203.0.113.7", "box.local", "localhost", "a..b"])("refuses %s", (name) => {
    expect(() => load({ DIVERSIFY_PUBLIC_MCP_HOST: name })).toThrow(/DIVERSIFY_PUBLIC_MCP_HOST/);
  });
  it("is off when empty, and needs sign-in", () => {
    expect(load({ DIVERSIFY_PUBLIC_MCP_HOST: "" }).publicMcpHost).toBeNull();
    expect(load(ENV).publicMcpHost).toBe("mcp.example.com");
    expect(() => load({ ...ENV, DIVERSIFY_AUTH: "none" })).toThrow(/DIVERSIFY_AUTH=wallet/);
  });
});
