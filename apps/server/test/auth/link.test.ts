import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { getBase58Decoder } from "@solana/kit";
import type { AuthAdmin } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { generateSolanaKey } from "../../src/chains/solana/keys.ts";
import { loadConfig } from "../../src/config.ts";

type Method = "GET" | "POST" | "DELETE";
type Evm = ReturnType<typeof privateKeyToAccount>;

let dir: string;
let app: App;
let server: FastifyInstance;

async function boot(env: Record<string, string> = {}) {
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", ...env }));
  server = await buildServer(app);
}

async function call<T = unknown>(method: Method, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

const evm = (): Evm => privateKeyToAccount(generatePrivateKey());
const solana = () => {
  const { address, secret } = generateSolanaKey();
  const sign = (message: string) => getBase58Decoder().decode(ed25519.sign(new TextEncoder().encode(message), secret.slice(0, 32)));
  return { address, sign };
};
type Sol = ReturnType<typeof solana>;

/** Signs in the first wallet with the setup code and returns its session cookie. */
async function ownerSession(account: Evm): Promise<Record<string, string>> {
  const code = app.auth.issueSetupCode()!;
  const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "evm", address: account.address });
  const res = await server.inject({
    method: "POST",
    url: "/api/auth/verify",
    payload: {
      kind: "evm",
      address: account.address,
      message: ch.body.message,
      signature: await account.signMessage({ message: ch.body.message }),
      setupCode: code,
    },
  });
  expect(res.statusCode).toBe(200);
  return { cookie: `diversify_session=${res.cookies.find((c) => c.name === "diversify_session")!.value}` };
}

async function signInAs(kind: "evm" | "solana", wallet: Evm | Sol) {
  const ch = await call<{ message: string }>("POST", "/api/auth/challenge", { kind, address: wallet.address });
  const signature = "signMessage" in wallet ? await wallet.signMessage({ message: ch.body.message }) : wallet.sign(ch.body.message);
  return server.inject({ method: "POST", url: "/api/auth/verify", payload: { kind, address: wallet.address, message: ch.body.message, signature } });
}

/** Challenge from an owner session, signed by the wallet being added. */
async function link(session: Record<string, string>, kind: "evm" | "solana", wallet: Evm | Sol) {
  const ch = await call<{ message: string }>("POST", "/api/auth/link/challenge", { kind, address: wallet.address }, session);
  expect(ch.status, JSON.stringify(ch.body)).toBe(200);
  const signature = "signMessage" in wallet ? await wallet.signMessage({ message: ch.body.message }) : wallet.sign(ch.body.message);
  return call<AuthAdmin[]>("POST", "/api/auth/link/verify", { kind, address: wallet.address, message: ch.body.message, signature }, session);
}

const storedAdmins = () => app.store.getKv<{ kind: string; address: string }[]>("admins") ?? [];
const audits = () => app.store.listEvents({ type: "auth.audit", limit: 50 });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-auth-"));
  await boot();
});

afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("linking sign-in wallets", () => {
  it("lets an owner link a Solana wallet, then sign in with it", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();

    const linked = await link(session, "solana", sol);
    expect(linked.status).toBe(200);
    expect(linked.body).toEqual([
      { kind: "evm", address: eth.address.toLowerCase(), current: true, configured: false },
      { kind: "solana", address: sol.address, current: false, configured: false },
    ]);

    const res = await signInAs("solana", sol);
    expect(res.statusCode).toBe(200);
    const solSession = { cookie: `diversify_session=${res.cookies.find((c) => c.name === "diversify_session")!.value}` };
    const list = await call<AuthAdmin[]>("GET", "/api/auth/admins", undefined, solSession);
    expect(list.body.find((a) => a.current)?.address).toBe(sol.address);
  });

  it("answers the challenge with a message that says what is being signed", async () => {
    const session = await ownerSession(evm());
    const sol = solana();
    const ch = await call<{ message: string }>("POST", "/api/auth/link/challenge", { kind: "solana", address: sol.address }, session);
    expect(ch.body.message).toMatch(/Link this wallet/);
    expect(ch.body.message).toContain(sol.address);
  });

  it("is owner-only: no session, no API key, not even an admin key", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();
    app.store.db
      .prepare("INSERT INTO api_keys (id, name, scope, key_hash, created_at) VALUES ('a', 'agent', 'admin', ?, ?)")
      .run(createHash("sha256").update("acr_admin").digest("hex"), new Date().toISOString());
    const key = { authorization: "Bearer acr_admin" };
    const body = { kind: "solana", address: sol.address };
    const target = `/api/auth/admins/evm/${eth.address.toLowerCase()}`;

    for (const [method, url, payload] of [
      ["POST", "/api/auth/link/challenge", body],
      ["POST", "/api/auth/link/verify", { ...body, message: "x", signature: "x" }],
      ["GET", "/api/auth/admins", undefined],
      ["DELETE", target, undefined],
    ] as const) {
      expect((await call(method, url, payload, {})).status, `anonymous ${method} ${url}`).toBe(401);
      expect((await call(method, url, payload, key)).status, `admin key ${method} ${url}`).toBe(403);
    }
    expect(storedAdmins()).toHaveLength(1);

    // A challenge requested by one owner session can't be redeemed from another.
    const second = solana();
    await link(session, "solana", second);
    const ch = await call<{ message: string }>("POST", "/api/auth/link/challenge", { kind: "solana", address: sol.address }, session);
    const secondSession = await signInAs("solana", second);
    const other = { cookie: `diversify_session=${secondSession.cookies.find((c) => c.name === "diversify_session")!.value}` };
    const stolen = await call(
      "POST",
      "/api/auth/link/verify",
      { kind: "solana", address: sol.address, message: ch.body.message, signature: sol.sign(ch.body.message) },
      other,
    );
    expect(stolen.status).toBe(400);
    expect(storedAdmins()).toHaveLength(2);
  });

  it("is refused without a wallet sign-in (no-login local mode)", async () => {
    await server.close();
    app.stop();
    await boot({ DIVERSIFY_AUTH: "none" });
    expect((await call("GET", "/api/auth/admins")).status).toBe(403);
    expect((await call("POST", "/api/auth/link/challenge", { kind: "solana", address: solana().address })).status).toBe(403);
  });

  it("rejects a wrong signature, a sign-in challenge, a replay and an already linked wallet", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();

    const ch = await call<{ message: string }>("POST", "/api/auth/link/challenge", { kind: "solana", address: sol.address }, session);
    const imposter = solana();
    const forged = await call(
      "POST",
      "/api/auth/link/verify",
      { kind: "solana", address: sol.address, message: ch.body.message, signature: imposter.sign(ch.body.message) },
      session,
    );
    expect(forged.status).toBe(400);

    // The challenge is single use, even after a failed attempt.
    const replay = await call(
      "POST",
      "/api/auth/link/verify",
      { kind: "solana", address: sol.address, message: ch.body.message, signature: sol.sign(ch.body.message) },
      session,
    );
    expect(replay.status).toBe(400);

    // A sign-in challenge can't be used to link.
    const signin = await call<{ message: string }>("POST", "/api/auth/challenge", { kind: "solana", address: sol.address });
    const wrongKind = await call(
      "POST",
      "/api/auth/link/verify",
      { kind: "solana", address: sol.address, message: signin.body.message, signature: sol.sign(signin.body.message) },
      session,
    );
    expect(wrongKind.status).toBe(400);
    expect(storedAdmins()).toHaveLength(1);

    expect((await link(session, "solana", sol)).status).toBe(200);
    const again = await link(session, "solana", sol);
    expect(again.status).toBe(409);
    expect(storedAdmins()).toHaveLength(2);
  });

  it("does not let a link challenge sign anyone in", async () => {
    const session = await ownerSession(evm());
    const sol = solana();
    const ch = await call<{ message: string }>("POST", "/api/auth/link/challenge", { kind: "solana", address: sol.address }, session);
    const res = await server.inject({
      method: "POST",
      url: "/api/auth/verify",
      payload: { kind: "solana", address: sol.address, message: ch.body.message, signature: sol.sign(ch.body.message) },
    });
    expect(res.statusCode).toBe(401);
  });

  it("writes an audit event for every link and unlink", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();
    await link(session, "solana", sol);
    await call("DELETE", `/api/auth/admins/solana/${sol.address}`, undefined, session);
    const events = audits();
    expect(events.map((e) => e.message).sort()).toEqual(["Sign-in wallet linked", "Sign-in wallet unlinked"]);
    expect(events.every((e) => e.level === "warn" && e.data?.address === sol.address && e.data?.by === eth.address.toLowerCase())).toBe(true);
  });
});

describe("unlinking sign-in wallets", () => {
  it("removes another wallet, ends its sessions and then refuses its sign-in", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();
    await link(session, "solana", sol);
    const res = await signInAs("solana", sol);
    const solSession = { cookie: `diversify_session=${res.cookies.find((c) => c.name === "diversify_session")!.value}` };
    expect((await call("GET", "/api/overview", undefined, solSession)).status).toBe(200);

    const removed = await call<AuthAdmin[]>("DELETE", `/api/auth/admins/solana/${sol.address}`, undefined, session);
    expect(removed.status).toBe(200);
    expect(removed.body.map((a) => a.address)).toEqual([eth.address.toLowerCase()]);
    expect((await call("GET", "/api/overview", undefined, solSession)).status).toBe(401);
    expect((await signInAs("solana", sol)).statusCode).toBe(401);
  });

  it("needs the master password once there is a vault, so a stolen session cannot remove the owner's other wallet", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const sol = solana();
    await link(session, "solana", sol);
    await app.vault.init("correct horse battery staple");
    const remove = (address: string, password?: string, kind = "solana") =>
      call<{ error?: string }>("DELETE", `/api/auth/admins/${kind}/${address}`, password ? { password } : undefined, session);

    expect(await remove(sol.address)).toMatchObject({ status: 400, body: { error: "password_required" } });
    expect(await remove(sol.address, "not the password")).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(storedAdmins()).toHaveLength(2);
    // What cannot be removed at all is said first; the password does not change it.
    expect(await remove(eth.address, undefined, "evm")).toMatchObject({ status: 409, body: { error: "current_wallet" } });
    expect(await remove(eth.address, "correct horse battery staple", "evm")).toMatchObject({ status: 409, body: { error: "current_wallet" } });
    expect((await remove(solana().address)).status).toBe(404);

    expect((await remove(sol.address, "correct horse battery staple")).status).toBe(200);
    expect(storedAdmins().map((a) => a.address)).toEqual([eth.address.toLowerCase()]);
  });

  it("never removes the wallet you are signed in with, so the last owner always stays", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    const own = await call<{ error: string }>("DELETE", `/api/auth/admins/evm/${eth.address}`, undefined, session);
    expect(own.status).toBe(409);
    expect(own.body.error).toBe("current_wallet");

    const sol = solana();
    await link(session, "solana", sol);
    const solSession = { cookie: `diversify_session=${(await signInAs("solana", sol)).cookies.find((c) => c.name === "diversify_session")!.value}` };
    // Each wallet may remove the other, never itself.
    expect((await call("DELETE", `/api/auth/admins/solana/${sol.address}`, undefined, solSession)).status).toBe(409);
    expect((await call("DELETE", `/api/auth/admins/evm/${eth.address.toLowerCase()}`, undefined, solSession)).status).toBe(200);
    expect(storedAdmins().map((a) => a.address)).toEqual([sol.address]);
    expect((await call("DELETE", `/api/auth/admins/solana/${sol.address}`, undefined, solSession)).status).toBe(409);
    expect(app.auth.admins()).toHaveLength(1);
  });

  it("refuses the last owner even when the signed-in wallet is not in the list", async () => {
    const eth = evm();
    const session = await ownerSession(eth);
    // Only reachable through a hand-edited store, but the invariant must hold on its own.
    expect(() => app.auth.unlink({ kind: "solana", address: solana().address, scope: "admin" }, "evm", eth.address)).toThrow(/At least one/);
    expect((await call("GET", "/api/auth/admins", undefined, session)).body).toHaveLength(1);
  });

  it("answers 404 for an unknown wallet and 400 for a malformed address", async () => {
    const session = await ownerSession(evm());
    expect((await call("DELETE", `/api/auth/admins/solana/${solana().address}`, undefined, session)).status).toBe(404);
    expect((await call("DELETE", "/api/auth/admins/evm/0x1234567890123456789012345678901234567890", undefined, session)).status).toBe(404);
    expect((await call("DELETE", "/api/auth/admins/evm/not-an-address-not-an-address", undefined, session)).status).toBe(400);
  });

  it("keeps wallets from DIVERSIFY_ADMIN_ADDRESSES in the list but out of reach", async () => {
    await server.close();
    app.stop();
    const configured = evm();
    await boot({ DIVERSIFY_ADMIN_ADDRESSES: configured.address });
    expect(app.auth.setupRequired()).toBe(false);
    const sol = solana();
    // Sign in with the configured wallet, link a second one, then try to unlink the configured one from it.
    const signin = await signInAs("evm", configured);
    expect(signin.statusCode).toBe(200);
    const session = { cookie: `diversify_session=${signin.cookies.find((c) => c.name === "diversify_session")!.value}` };
    const linked = await link(session, "solana", sol);
    expect(linked.body.map((a) => [a.address, a.configured])).toEqual([
      [configured.address.toLowerCase(), true],
      [sol.address, false],
    ]);

    const solSession = { cookie: `diversify_session=${(await signInAs("solana", sol)).cookies.find((c) => c.name === "diversify_session")!.value}` };
    const res = await call<{ error: string }>("DELETE", `/api/auth/admins/evm/${configured.address}`, undefined, solSession);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("configured");
  });
});
