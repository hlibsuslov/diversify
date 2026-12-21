import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthSession } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Auth, sha256 } from "../../src/api/auth.ts";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";

const HOUR = 3600_000;
const PASSWORD = "correct horse battery staple";
type Account = ReturnType<typeof privateKeyToAccount>;
type Headers = Record<string, string>;

let dir: string;
let app: App;
let server: FastifyInstance;
let owner: Account;
let closeStreams: (() => void)[] = [];

async function call<T = unknown>(method: "GET" | "POST" | "DELETE", url: string, body?: unknown, headers: Headers = {}): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

/** One wallet sign-in; `headers` are the browser's (its cookie, its User-Agent, the host it opened). */
async function signIn(account: Account, opts: { setupCode?: string; headers?: Headers; verifyHeaders?: Headers } = {}) {
  const challenge = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: account.address }, opts.headers);
  const { message } = challenge.body;
  return server.inject({
    method: "POST",
    url: "/api/auth/verify",
    headers: opts.verifyHeaders ?? opts.headers ?? {},
    payload: {
      kind: "evm",
      address: account.address,
      message,
      signature: await account.signMessage({ message }),
      ...(opts.setupCode && { setupCode: opts.setupCode }),
    },
  });
}

const cookieOf = (res: Awaited<ReturnType<typeof signIn>>): Headers => {
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: `diversify_session=${res.cookies.find((c) => c.name === "diversify_session")!.value}` };
};
const firstSignIn = async (headers?: Headers) => cookieOf(await signIn(owner, { setupCode: app.auth.issueSetupCode()!, ...(headers && { headers }) }));

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-sessions-"));
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", DIVERSIFY_ALLOWED_HOSTS: "box.example,other.example" }),
  );
  server = await buildServer(app);
  owner = privateKeyToAccount(generatePrivateKey());
});

afterEach(async () => {
  vi.useRealTimers();
  // The server waits for its open connections when it closes.
  for (const close of closeStreams) close();
  closeStreams = [];
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("first owner", () => {
  it("takes the setup code however it was typed: without hyphens, in lower case, with spaces", async () => {
    const code = app.auth.issueSetupCode()!;
    expect((await signIn(owner, { setupCode: ` ${code.replaceAll("-", " ").toLowerCase()} ` })).statusCode).toBe(200);
  });

  it("refuses a sign-in without the code, with a wrong one and with a code of separators only", async () => {
    app.auth.issueSetupCode();
    for (const setupCode of [undefined, "0000-0000-0000", "---"]) expect((await signIn(owner, setupCode ? { setupCode } : {})).statusCode).toBe(401);
    expect(app.auth.setupRequired()).toBe(true);
  });
});

describe("sign-in message", () => {
  it("is refused on another host name than the one it names", async () => {
    await firstSignIn();
    const res = await signIn(owner, { headers: { host: "box.example" }, verifyHeaders: { host: "other.example" } });
    expect(res.statusCode).toBe(401);
    expect((await signIn(owner, { headers: { host: "box.example" } })).statusCode).toBe(200);
  });

  it("leaves a row in the log when a sign-in is refused, repeats counted in one row", async () => {
    await firstSignIn();
    const stranger = privateKeyToAccount(generatePrivateKey());
    for (let i = 0; i < 3; i++) expect((await signIn(stranger)).statusCode).toBe(401);
    const refused = app.store.listEvents({ type: "auth.refused", limit: 10 });
    expect(refused).toHaveLength(1);
    expect(refused[0]!.data).toMatchObject({ address: stranger.address });
  });
});

describe("sessions", () => {
  it("signing in again from the same browser ends the session it had", async () => {
    const first = await firstSignIn();
    const second = cookieOf(await signIn(owner, { headers: first }));
    expect((await call("GET", "/api/overview", undefined, second)).status).toBe(200);
    expect((await call("GET", "/api/overview", undefined, first)).status).toBe(401);
  });

  it("are listed with the browser, the start and the current one marked, and never the token or its hash", async () => {
    const laptop = await firstSignIn({ "user-agent": "Laptop/1" });
    const phone = cookieOf(await signIn(owner, { headers: { "user-agent": `Phone/${"x".repeat(2000)}` } }));
    const list = await call<AuthSession[]>("GET", "/api/auth/sessions", undefined, laptop);
    expect(list.status).toBe(200);
    expect(list.body.map((s) => [s.userAgent?.slice(0, 7), s.current])).toEqual([
      ["Laptop/", true],
      ["Phone/x", false],
    ]);
    expect(list.body[1]!.userAgent!.length).toBeLessThanOrEqual(300);
    const token = phone.cookie!.split("=")[1]!;
    const text = JSON.stringify(list.body);
    expect(text).not.toContain(token);
    expect(text).not.toContain(sha256(token));
  });

  it("can be ended one by one, or all but the current one", async () => {
    const here = await firstSignIn();
    const [a, b, c] = [cookieOf(await signIn(owner)), cookieOf(await signIn(owner)), cookieOf(await signIn(owner))];
    const works = async (h: Headers) => (await call("GET", "/api/overview", undefined, h)).status;
    const { body } = await call<AuthSession[]>("GET", "/api/auth/sessions", undefined, a);
    const id = body.find((s) => s.current)!.id;
    const left = await call<AuthSession[]>("DELETE", `/api/auth/sessions/${id}`, undefined, here);
    expect(left.body).toHaveLength(3);
    expect(await works(a)).toBe(401);
    expect(await works(b)).toBe(200);
    expect((await call("DELETE", `/api/auth/sessions/${id}`, undefined, here)).status).toBe(404);

    const only = await call<AuthSession[]>("DELETE", "/api/auth/sessions", undefined, here);
    expect(only.body.map((s) => s.current)).toEqual([true]);
    expect([await works(here), await works(b), await works(c)]).toEqual([200, 401, 401]);
    expect(app.store.listEvents({ type: "auth.audit", limit: 10 })).toHaveLength(2);
  });

  it("are the owner's alone: no answer without a session or to an admin API key", async () => {
    await firstSignIn();
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('a', 'agent', 'admin', ?, ?)")
      .run(sha256("acr_admin"), new Date().toISOString());
    for (const [method, url] of [
      ["GET", "/api/auth/sessions"],
      ["DELETE", "/api/auth/sessions"],
      ["DELETE", "/api/auth/sessions/abc"],
    ] as const) {
      expect((await call(method, url)).status).toBe(401);
      expect((await call(method, url, undefined, { authorization: "Bearer acr_admin" })).status).toBe(403);
    }
  });

  it("from before the upgrade stay signed in and are listed", async () => {
    const session = await firstSignIn();
    const token = session.cookie!.split("=")[1]!;
    const path = join(dir, "old.db");
    const old = openDb(path);
    old.exec(
      "DROP TABLE sessions; CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, address TEXT NOT NULL, kind TEXT NOT NULL, expires_at INTEGER NOT NULL)",
    );
    const expires = Date.now() + 6 * HOUR;
    old.prepare("INSERT INTO sessions VALUES (?, ?, 'evm', ?)").run(sha256(token), owner.address.toLowerCase(), expires);
    old.exec("PRAGMA user_version = 24");
    old.close();
    const upgraded = new Store(openDb(path));
    upgraded.setKv("admins", [{ kind: "evm", address: owner.address.toLowerCase() }]);
    const auth = new Auth(upgraded, app.config);
    const principal = auth.session(token)!;
    expect(principal.address).toBe(owner.address.toLowerCase());
    expect(auth.sessions(principal)).toMatchObject([{ current: true, userAgent: null, createdAt: new Date(expires - 12 * HOUR).toISOString() }]);
    upgraded.db.close();
  });

  it("end at a fixed time after sign-in, however busy they are", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const session = await firstSignIn();
    for (let h = 0; h < 11; h++) {
      vi.advanceTimersByTime(HOUR);
      expect((await call("GET", "/api/overview", undefined, session)).status).toBe(200);
    }
    vi.advanceTimersByTime(HOUR + 1000);
    expect((await call("GET", "/api/overview", undefined, session)).status).toBe(401);
  });
});

describe("live stream", () => {
  /** Opens /api/stream over a real socket; resolves `ended` when the server closes it. */
  async function openStream(headers: Headers) {
    if (!server.server.listening) await server.listen({ host: "127.0.0.1", port: 0 });
    const { port } = server.server.address() as AddressInfo;
    let text = "";
    let closed = false;
    await new Promise<void>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/api/stream", headers }, (res) => {
        expect(res.statusCode).toBe(200);
        res.on("data", (chunk: Buffer) => {
          text += chunk.toString();
          resolve();
        });
        res.on("close", () => (closed = true));
      });
      req.on("error", reject);
      closeStreams.push(() => req.destroy());
      req.end();
    });
    return { text: () => text, closed: () => closed };
  }

  it("stops when the session behind it is signed out: no event reaches it any more", async () => {
    const session = await firstSignIn();
    const other = cookieOf(await signIn(owner));
    const [mine, theirs] = [await openStream(session), await openStream(other)];
    await call("POST", "/api/auth/logout", {}, session);
    app.bus.log("info", "test", "after the sign-out");
    await vi.waitFor(() => expect(mine.closed()).toBe(true));
    expect(mine.text()).not.toContain("after the sign-out");
    await vi.waitFor(() => expect(theirs.text()).toContain("after the sign-out"));
    expect(theirs.closed()).toBe(false);
  });
});

describe("adding a sign-in wallet", () => {
  it("needs the master password once there is a vault, so a stolen session cannot make itself an owner", async () => {
    const session = await firstSignIn();
    await app.vault.init(PASSWORD);
    const thief = privateKeyToAccount(generatePrivateKey());
    const ask = (password?: string) =>
      call<{ error?: string; message: string }>(
        "POST",
        "/api/auth/link/challenge",
        { kind: "evm", address: thief.address, ...(password && { password }) },
        session,
      );
    expect(await ask()).toMatchObject({ status: 400, body: { error: "password_required" } });
    expect(await ask("not the password")).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    const allowed = await ask(PASSWORD);
    expect(allowed.status).toBe(200);
    const { message } = allowed.body;
    const linked = await call(
      "POST",
      "/api/auth/link/verify",
      { kind: "evm", address: thief.address, message, signature: await thief.signMessage({ message }) },
      session,
    );
    expect(linked.status).toBe(200);
  });
});
