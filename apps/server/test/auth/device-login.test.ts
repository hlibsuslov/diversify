import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";

const PASSWORD = "correct horse battery staple";
type Headers = Record<string, string>;
let dir: string;
let app: App;
let server: FastifyInstance;
let browser: Headers;
let owner: { kind: "evm"; address: string };

async function post(url: string, payload: object = {}, headers: Headers = {}) {
  const res = await server.inject({ method: "POST", url, payload, headers });
  return { status: res.statusCode, body: res.json() as Record<string, string> };
}
const start = () => post("/api/auth/device/start", { name: "me@laptop\u001b[2J” is safe. “" });
const poll = (deviceCode: string) => post("/api/auth/device/token", { deviceCode }, { "user-agent": "diversify-cli (Linux)" });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-device-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet" }));
  server = await buildServer(app);
  const wallet = privateKeyToAccount(generatePrivateKey());
  owner = { kind: "evm", address: wallet.address.toLowerCase() };
  const setupCode = app.auth.issueSetupCode()!;
  expect((await start()).body.error).toBe("setup_required");
  const { message } = (await post("/api/auth/challenge", { kind: "evm", address: wallet.address })).body as { message: string };
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/verify",
    payload: { kind: "evm", address: wallet.address, message, signature: await wallet.signMessage({ message }), setupCode },
  });
  browser = { cookie: `diversify_session=${res.cookies[0]!.value}` };
  await post("/api/vault/init", { password: PASSWORD }, browser);
});
afterEach(async () => {
  vi.useRealTimers();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

it("a terminal gets an owner session once the owner confirms its code with the master password", async () => {
  const { deviceCode, userCode } = (await start()).body as { deviceCode: string; userCode: string };
  expect((await poll(deviceCode)).body).toEqual({ status: "pending" });
  const typed = ` ${userCode.toLowerCase().replace("-", " ")}`;
  // The terminal's own name is shown without what could move the cursor or write a sentence.
  expect((await post("/api/auth/device/lookup", { userCode: typed }, browser)).body.name).toBe("me@laptop2Jissafe.");
  expect((await post("/api/auth/device/approve", { userCode: typed }, browser)).body.error).toBe("password_required");
  expect((await post("/api/auth/device/approve", { userCode: typed, password: "wrong" }, browser)).body.error).toBe("wrong_password");
  expect((await poll(deviceCode)).body).toEqual({ status: "pending" });
  expect((await post("/api/auth/device/approve", { userCode: typed, password: PASSWORD }, browser)).status).toBe(200);

  const granted = (await poll(deviceCode)).body as { status: string; token: string };
  expect(granted.status).toBe("approved");
  const terminal = { cookie: `diversify_session=${granted.token}` };
  const me = await server.inject({ url: "/api/whoami", headers: terminal });
  expect(me.json()).toMatchObject({ kind: "owner", permissions: { withdraw: true, transfer: true } });
  const sessions = (await server.inject({ url: "/api/auth/sessions", headers: browser })).json() as { userAgent: string }[];
  expect(sessions.map((s) => s.userAgent)).toContain("diversify-cli (Linux)");
  // The answer is given once, to who holds the secret.
  expect((await poll(deviceCode)).body).toEqual({ status: "expired" });
});

it("an answered or expired code lets nobody in, and only a signed-in owner may answer", async () => {
  const a = (await start()).body as { deviceCode: string; userCode: string };
  expect((await post("/api/auth/device/approve", { userCode: a.userCode, password: PASSWORD })).status).toBe(401);
  await post("/api/auth/device/approve", { userCode: a.userCode, password: PASSWORD }, browser);
  expect((await post("/api/auth/device/approve", { userCode: a.userCode, password: PASSWORD }, browser)).body.error).toBe("unknown_code");
  // Its owner was removed before the terminal asked again.
  app.store.setKv("admins", [{ kind: "evm", address: `0x${"1".repeat(40)}` }]);
  expect((await poll(a.deviceCode)).body).toEqual({ status: "expired" });
  app.store.setKv("admins", [owner]);

  const b = (await start()).body as { deviceCode: string; userCode: string };
  vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
  expect((await post("/api/auth/device/lookup", { userCode: b.userCode }, browser)).status).toBe(404);
  expect((await poll(b.deviceCode)).body).toEqual({ status: "expired" });
});

it("an API key of any scope can't let a terminal in", async () => {
  const { userCode } = (await start()).body as { userCode: string };
  const { secret } = (await post("/api/api-keys", { name: "k", scope: "full", password: PASSWORD }, browser)).body as { secret: string };
  const key = { authorization: `Bearer ${secret}` };
  expect((await post("/api/auth/device/approve", { userCode, password: PASSWORD }, key)).status).toBe(403);
  expect((await post("/api/auth/device/lookup", { userCode }, key)).status).toBe(403);
});

it("signing out everywhere else also stops a confirmed terminal that has not taken its session yet", async () => {
  const { deviceCode, userCode } = (await start()).body as { deviceCode: string; userCode: string };
  await post("/api/auth/device/approve", { userCode, password: PASSWORD }, browser);
  expect((await server.inject({ method: "DELETE", url: "/api/auth/sessions", headers: browser })).statusCode).toBe(200);
  expect((await poll(deviceCode)).body).toEqual({ status: "expired" });
});

describe("a terminal that asks for an API key", () => {
  type Started = { deviceCode: string; userCode: string };
  const ask = async (scope?: string) =>
    (await post("/api/auth/device/start", { name: "agent@laptop", grant: "key", ...(scope && { scope }) })).body as unknown as Started;
  const lookup = (userCode: string) => post("/api/auth/device/lookup", { userCode }, browser);
  const approve = (userCode: string, key?: object, password?: string) =>
    post("/api/auth/device/approve", { userCode, ...(key && { key }), ...(password && { password }) }, browser);
  const keys = async () => (await server.inject({ url: "/api/api-keys", headers: browser })).json() as { name: string }[];
  const audit = () => app.store.listEvents({ limit: 50 }).filter((e) => /API key/.test(e.message));

  it("gets one with the access and bounds the owner chose, not those it asked for", async () => {
    const { deviceCode, userCode } = await ask("full");
    expect((await lookup(userCode)).body).toMatchObject({ name: "agent@laptop", grant: "key", scope: "full" });
    const chosen = { name: "agent", scope: "admin", bounds: { dailyBuyUsd: 25 } };
    expect((await approve(userCode, chosen)).status).toBe(200);
    // Made only when the terminal comes for it.
    expect(await keys()).toEqual([]);

    const given = (await poll(deviceCode)).body;
    expect(given).toMatchObject({ status: "approved_key", name: "agent", scope: "admin", key: expect.stringMatching(/^acr_/) });
    const me = await server.inject({ url: "/api/whoami", headers: { authorization: `Bearer ${given.key}` } });
    expect(me.json()).toMatchObject({ kind: "apikey", scope: "admin", bounds: { dailyBuyUsd: 25 } });
    expect(await keys()).toMatchObject([{ id: given.keyId, name: "agent", bounds: { dailyBuyUsd: 25 } }]);
    expect((await poll(deviceCode)).body).toEqual({ status: "expired" });
    const [made] = audit();
    expect(made).toMatchObject({ data: { via: "pairing", client: "agent@laptop", by: owner.address, keyId: given.keyId } });
    expect(JSON.stringify(app.store.listEvents({ limit: 50 }))).not.toContain(given.key);
  });

  it("gets full access only with the master password, and only once there is one", async () => {
    const { deviceCode, userCode } = await ask();
    const full = { name: "agent", scope: "full" };
    expect((await approve(userCode, full)).body.error).toBe("password_required");
    expect((await approve(userCode, full, "wrong")).body.error).toBe("wrong_password");
    const initialized = vi.spyOn(app.vault, "initialized", "get").mockReturnValue(false);
    expect((await approve(userCode, full, PASSWORD)).body.error).toBe("not_initialized");
    initialized.mockRestore();
    expect((await poll(deviceCode)).body).toEqual({ status: "pending" });
    expect((await approve(userCode, full, PASSWORD)).status).toBe(200);
    expect((await poll(deviceCode)).body).toMatchObject({ status: "approved_key", scope: "full" });
  });

  it("is never signed in instead, and one that signs in never gets a key", async () => {
    const forKey = await ask();
    expect((await approve(forKey.userCode, undefined, PASSWORD)).body.error).toBe("wrong_grant");
    expect((await poll(forKey.deviceCode)).body).toEqual({ status: "pending" });
    const signsIn = (await start()).body as unknown as Started;
    expect((await lookup(signsIn.userCode)).body).toMatchObject({ grant: "session" });
    expect((await approve(signsIn.userCode, { name: "agent", scope: "read" }, PASSWORD)).body.error).toBe("wrong_grant");
    expect((await poll(signsIn.deviceCode)).body).toEqual({ status: "pending" });
    expect((await post("/api/auth/device/start", { name: "x", scope: "full" })).body.error).toBe("bad_request");
  });

  it("gets none when the bounds don't hold, when approved or when it comes for it", async () => {
    const { deviceCode, userCode } = await ask();
    const key = (bounds: object) => ({ name: "agent", scope: "control", bounds });
    expect((await approve(userCode, key({ strategies: ["nope"] }))).body.error).toBe("unknown_strategy");
    expect((await approve(userCode, key({ expiresAt: "2020-01-01T00:00:00Z" }))).body.error).toBe("bad_expiry");
    expect((await approve(userCode, key({ expiresAt: new Date(Date.now() + 60_000).toISOString() }))).status).toBe(200);
    vi.useFakeTimers({ now: Date.now() + 2 * 60_000, toFake: ["Date"] });
    expect((await poll(deviceCode)).body).toEqual({ status: "expired" });
    expect(await keys()).toEqual([]);
    expect(audit()[0]).toMatchObject({ level: "warn", message: expect.stringContaining("was not given to the terminal") });
  });

  it("gets none once the owner who approved is gone or signed out everywhere else", async () => {
    const read = { name: "agent", scope: "read" };
    const a = await ask();
    await approve(a.userCode, read);
    app.store.setKv("admins", [{ kind: "evm", address: `0x${"1".repeat(40)}` }]);
    expect((await poll(a.deviceCode)).body).toEqual({ status: "expired" });
    app.store.setKv("admins", [owner]);
    const b = await ask();
    await approve(b.userCode, read);
    await server.inject({ method: "DELETE", url: "/api/auth/sessions", headers: browser });
    expect((await poll(b.deviceCode)).body).toEqual({ status: "expired" });
    expect(await keys()).toEqual([]);
  });
});
