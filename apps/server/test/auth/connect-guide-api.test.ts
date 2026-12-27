import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ConnectInfo, DeviceWaiting } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

/** What the setup guide asks of the engine (ADR 0030): who waits, what to write its commands from, and whether the AI has called. */
const PASSWORD = "correct horse battery staple";
type Headers = Record<string, string>;
let dir: string;
let app: App;
let server: FastifyInstance;
let browser: Headers;

async function boot(env: Record<string, string> = {}, files: Record<string, string> = {}) {
  dir = mkdtempSync(join(tmpdir(), "diversify-guide-"));
  const web = join(dir, "web");
  mkdirSync(join(web, "cli"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(web, name), text);
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_WEB_DIR: web, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", ...env }));
  server = await buildServer(app);
  const wallet = privateKeyToAccount(generatePrivateKey());
  const setupCode = app.auth.issueSetupCode()!;
  const { message } = (await post("/api/auth/challenge", { kind: "evm", address: wallet.address })).body as { message: string };
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/verify",
    payload: { kind: "evm", address: wallet.address, message, signature: await wallet.signMessage({ message }), setupCode },
  });
  browser = { cookie: `diversify_session=${res.cookies[0]!.value}` };
  await post("/api/vault/init", { password: PASSWORD }, browser);
}
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

async function post(url: string, payload: object = {}, headers: Headers = {}) {
  const res = await server.inject({ method: "POST", url, payload, headers });
  return { status: res.statusCode, body: res.json() as Record<string, string> };
}
const get = async (url: string, headers: Headers = browser) => {
  const res = await server.inject({ url, headers });
  return { status: res.statusCode, body: res.json() as never, text: res.body };
};
const makeKey = async (scope: string) =>
  (await post("/api/api-keys", { name: `k-${scope}`, scope, ...(scope === "full" && { password: PASSWORD }) }, browser)).body as unknown as {
    id: string;
    secret: string;
  };

describe("who waits for the owner", () => {
  it("lists the terminals that wait, newest first, and never a code", async () => {
    await boot({ DIVERSIFY_PUBLIC_MCP_HOST: "mcp.example.com" });
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const first = (await post("/api/auth/device/start", { name: "first@laptop" })).body;
    vi.setSystemTime(Date.now() + 1000);
    const second = (await post("/api/auth/device/start", { name: "second@laptop", grant: "key", scope: "read" })).body;
    // An invitation for a hosted app is the owner's own doing: nobody waits.
    await post(
      "/api/auth/device/invite",
      { client: "chatgpt", password: PASSWORD, key: { name: "app", scope: "read", bounds: { expiresInDays: 7, buyLimitUsd: 10 } } },
      browser,
    );

    const r = await get("/api/auth/device/waiting");
    expect(r.status).toBe(200);
    expect(DeviceWaiting.parse(r.body).waiting).toEqual([
      expect.objectContaining({ name: "second@laptop", grant: "key", scope: "read" }),
      expect.objectContaining({ name: "first@laptop", grant: "session" }),
    ]);
    for (const secret of [first, second].flatMap((s) => [s.userCode!, s.userCode!.replace("-", ""), s.deviceCode!])) expect(r.text).not.toContain(secret);

    // Answered and expired ones are gone.
    await post("/api/auth/device/approve", { userCode: first.userCode, password: PASSWORD }, browser);
    expect(DeviceWaiting.parse((await get("/api/auth/device/waiting")).body).waiting.map((w) => w.name)).toEqual(["second@laptop"]);
    vi.setSystemTime(Date.now() + 11 * 60_000);
    expect((await get("/api/auth/device/waiting")).body).toEqual({ waiting: [] });
  });

  it("is for the owner's wallet session alone, and may be asked every two seconds", async () => {
    await boot();
    expect((await get("/api/auth/device/waiting", {})).status).toBe(401);
    for (const scope of ["read", "full"]) {
      const { secret } = await makeKey(scope);
      expect((await get("/api/auth/device/waiting", { authorization: `Bearer ${secret}` })).status).toBe(403);
      expect((await get("/api/auth/device/connect-info", { authorization: `Bearer ${secret}` })).status).toBe(403);
    }
    expect((await get("/api/auth/device/connect-info", {})).status).toBe(401);
    // Several tabs, two minutes' worth of a tab in one.
    for (let i = 0; i < 90; i++) expect((await get("/api/auth/device/waiting")).status).toBe(200);
  });
});

describe("what the guide writes its commands from", () => {
  const cli = resolve(import.meta.dirname, "../../../mcp/src/cli.ts");

  it("starts the command with this Node outside a container, and says what the engine answers to", async () => {
    await boot();
    const r = await get("/api/auth/device/connect-info");
    expect(ConnectInfo.parse(r.body)).toEqual({ launch: { command: process.execPath, args: [cli] }, hosts: ["127.0.0.1"], https: false, clientPackage: null });
  });

  it("names the container, the hosts, https and the client's package", async () => {
    await boot(
      { DIVERSIFY_CONTAINER: "diversify-on-demand", DIVERSIFY_ALLOWED_HOSTS: "box.example.com", DIVERSIFY_COOKIE_SECURE: "true", DIVERSIFY_HOST: "0.0.0.0" },
      { "index.html": "<html></html>", "cli/diversify.tgz": "tgz" },
    );
    expect((await get("/api/auth/device/connect-info")).body).toEqual({
      launch: { command: "docker", args: ["exec", "-i", "diversify-on-demand", "node", "apps/mcp/src/cli.ts"] },
      hosts: ["box.example.com"],
      https: true,
      clientPackage: "/cli/diversify.tgz",
    });
  });
});

describe("the client's package", () => {
  it("is served as an archive, and an absent one is 404, not the panel", async () => {
    await boot({}, { "index.html": "<html></html>", "cli/diversify.tgz": "tgz" });
    const there = await server.inject({ url: "/cli/diversify.tgz" });
    expect(there).toMatchObject({ statusCode: 200, body: "tgz" });
    expect(there.headers["content-type"]).toBe("application/gzip");
    expect((await server.inject({ url: "/cli/other.tgz" })).statusCode).toBe(404);
  });

  it("is 404 when this build has none", async () => {
    await boot({}, { "index.html": "<html></html>" });
    expect((await server.inject({ url: "/cli/diversify.tgz" })).statusCode).toBe(404);
  });
});

describe("when an AI client last called", () => {
  const listed = async (id: string) => ((await get("/api/api-keys")).body as unknown as { id: string; agentSeenAt: string | null }[]).find((k) => k.id === id)!;

  it("is set by the MCP server's calls alone, and kept in memory", async () => {
    await boot();
    const { id, secret } = await makeKey("read");
    const call = (agent: string) => get("/api/whoami", { authorization: `Bearer ${secret}`, "user-agent": agent });
    expect((await listed(id)).agentSeenAt).toBeNull();
    for (const agent of ["diversify-cli/0.3.0 (Linux)", "node", "x diversify-mcp/0.3.0"]) await call(agent);
    expect((await listed(id)).agentSeenAt).toBeNull();
    await call("diversify-mcp/0.3.0");
    expect(Date.parse((await listed(id)).agentSeenAt!)).not.toBeNaN();
    // Nothing is stored: a new process knows nothing.
    const columns = app.store.db
      .prepare("SELECT name FROM pragma_table_info('api_keys')")
      .all()
      .map((c) => String((c as { name: string }).name));
    expect(columns.some((c) => c.includes("agent"))).toBe(false);
    // A refused key is not the AI calling.
    const other = await makeKey("read");
    await get("/api/whoami", { authorization: "Bearer acr_nope", "user-agent": "diversify-mcp/0.3.0" });
    expect((await listed(other.id)).agentSeenAt).toBeNull();
  });
});
