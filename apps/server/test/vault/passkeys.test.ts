import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { apiKeyAllowed, buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import { decodeCbor, relyingParty } from "../../src/vault/webauthn.ts";
import { SoftAuthenticator } from "./authenticator.ts";

const PASSWORD = "correct horse battery staple";
const ORIGIN = "http://localhost:8787";
const HOST = { origin: ORIGIN, host: "localhost:8787" };

let dir: string;
let app: App;
let server: FastifyInstance;

/** What these tests read from an answer: an error, or a field of the one they expect. */
type Answer = { error?: string; message?: string; unlocked?: boolean };

async function call<T = Answer>(method: "GET" | "POST" | "DELETE", url: string, body?: unknown, headers: Record<string, string> = HOST) {
  const res = await server.inject({ method, url, payload: body as object, headers });
  return { status: res.statusCode, body: res.json() as T };
}

async function register(auth: SoftAuthenticator, name = "YubiKey", password = PASSWORD) {
  const opts = await call<Answer & { rpId: string; challenge: string; assertChallenge: string; prfSalt: string }>(
    "POST",
    "/api/vault/passkeys/register/options",
    { password },
  );
  if (opts.status !== 200) return opts;
  const o = opts.body;
  const created = auth.create(o.rpId, o.challenge, ORIGIN);
  const { credentialId: _, ...assertion } = auth.get(o.rpId, o.assertChallenge, ORIGIN, o.prfSalt);
  return call("POST", "/api/vault/passkeys/register", { name, ...created, transports: ["usb"], assertion });
}

async function unlockOptions() {
  const res = await call("POST", "/api/vault/passkeys/unlock/options");
  expect(res.status).toBe(200);
  return res.body as { rpId: string; challenge: string; credentials: { id: string; prfSalt: string }[] };
}

async function assertionFor(auth: SoftAuthenticator) {
  const o = await unlockOptions();
  const cred = o.credentials.find((c) => c.id === auth.id)!;
  return auth.get(o.rpId, o.challenge, ORIGIN, cred.prfSalt);
}

const audits = () => app.store.listEvents({ type: "vault.audit", limit: 50 }).map((e) => e.message);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-passkeys-"));
  app = await createApp(loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "none" }));
  server = await buildServer(app);
  expect((await call("POST", "/api/vault/init", { password: PASSWORD })).status).toBe(200);
});

afterEach(async () => {
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("passkey vault unlock", () => {
  it("wraps the master key at registration and unwraps it to unlock", async () => {
    const sealed = app.vault.encrypt(Buffer.from("wallet secret"), "wallet:x");
    const auth = new SoftAuthenticator();
    const reg = await register(auth);
    expect(reg.status).toBe(200);
    expect(reg.body).toMatchObject([{ id: auth.id, name: "YubiKey", rpId: "localhost", usableHere: true }]);
    // Same-origin GETs carry no Origin header: the host name comes from Host.
    expect((await call<{ usableHere: boolean }[]>("GET", "/api/vault/passkeys", undefined, { host: "localhost:8787" })).body[0]?.usableHere).toBe(true);
    const stored = app.store.getKv<{ prfSalt: string }[]>("vault.passkeys")!;
    const prf = auth.prf(stored[0]!.prfSalt);
    for (const enc of ["base64", "base64url", "hex"] as const) expect(JSON.stringify(stored)).not.toContain(prf.toString(enc));

    app.vault.lock();
    const res = await call("POST", "/api/vault/passkeys/unlock", await assertionFor(auth));
    expect(res.status).toBe(200);
    expect(res.body.unlocked).toBe(true);
    expect(await app.vault.withSecret(sealed, "wallet:x", (s) => Buffer.from(s).toString())).toBe("wallet secret");
    expect(audits()).toContain("Vault unlocked with a passkey");
  });

  it("supports Ed25519 credentials", async () => {
    const auth = new SoftAuthenticator({ alg: "EdDSA" });
    expect((await register(auth)).status).toBe(200);
    app.vault.lock();
    expect((await call("POST", "/api/vault/passkeys/unlock", await assertionFor(auth))).status).toBe(200);
    expect(app.vault.unlocked).toBe(true);
  });

  it("refuses a wrong PRF output, a foreign signature and an unknown credential", async () => {
    const auth = new SoftAuthenticator();
    const other = new SoftAuthenticator();
    await register(auth);
    app.vault.lock();

    const wrongPrf = { ...(await assertionFor(auth)), prf: Buffer.alloc(32, 7).toString("base64url") };
    expect((await call("POST", "/api/vault/passkeys/unlock", wrongPrf)).body.error).toBe("wrong_passkey");

    const o = await unlockOptions();
    const forged = { ...other.get(o.rpId, o.challenge, ORIGIN, o.credentials[0]!.prfSalt), credentialId: auth.id }; // signed by another key
    expect((await call("POST", "/api/vault/passkeys/unlock", forged)).body.error).toBe("bad_signature");

    const o2 = await unlockOptions();
    const unknown = other.get(o2.rpId, o2.challenge, ORIGIN, o2.credentials[0]!.prfSalt);
    expect((await call("POST", "/api/vault/passkeys/unlock", unknown)).status).toBe(401);

    expect(app.vault.unlocked).toBe(false);
    expect(audits()).toContain("Failed passkey unlock attempt");
  });

  it("refuses a replayed challenge", async () => {
    const auth = new SoftAuthenticator();
    await register(auth);
    app.vault.lock();
    const assertion = await assertionFor(auth);
    expect((await call("POST", "/api/vault/passkeys/unlock", assertion)).status).toBe(200);
    app.vault.lock();
    const replay = await call("POST", "/api/vault/passkeys/unlock", assertion);
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe("challenge");
    expect(app.vault.unlocked).toBe(false);
  });

  it("refuses a request started before the vault was locked, to unlock or to add a passkey", async () => {
    const auth = new SoftAuthenticator();
    await register(auth);
    const before = await assertionFor(auth);
    const o = (
      await call<{ rpId: string; challenge: string; assertChallenge: string; prfSalt: string }>("POST", "/api/vault/passkeys/register/options", {
        password: PASSWORD,
      })
    ).body;
    app.vault.lock();
    expect(await call("POST", "/api/vault/passkeys/unlock", before)).toMatchObject({ status: 401, body: { error: "challenge" } });
    expect(app.vault.unlocked).toBe(false);

    await app.vault.unlock(PASSWORD);
    const second = new SoftAuthenticator();
    const created = second.create(o.rpId, o.challenge, ORIGIN);
    const { credentialId: _, ...assertion } = second.get(o.rpId, o.assertChallenge, ORIGIN, o.prfSalt);
    const added = await call("POST", "/api/vault/passkeys/register", { name: "Late", ...created, transports: ["usb"], assertion });
    expect(added).toMatchObject({ status: 401, body: { error: "challenge" } });

    app.vault.lock();
    expect((await call("POST", "/api/vault/passkeys/unlock", await assertionFor(auth))).status).toBe(200);
  });

  it("refuses an assertion made for another origin", async () => {
    const auth = new SoftAuthenticator();
    await register(auth);
    app.vault.lock();
    const o = await unlockOptions();
    const phished = auth.get(o.rpId, o.challenge, "https://evil.example", o.credentials[0]!.prfSalt);
    expect((await call("POST", "/api/vault/passkeys/unlock", phished)).status).toBe(401);
    expect(app.vault.unlocked).toBe(false);
  });

  it("removal ends passkey unlock; the password still works", async () => {
    const auth = new SoftAuthenticator();
    await register(auth);
    const del = await call("DELETE", `/api/vault/passkeys/${auth.id}`);
    expect(del.status).toBe(200);
    expect(del.body).toEqual([]);
    app.vault.lock();
    expect((await call("POST", "/api/vault/passkeys/unlock/options")).body.error).toBe("no_passkeys");
    expect((await call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(200);
    expect(audits()).toContain("Passkey removed");
  });

  it("registration needs the master password, an unlocked vault, UV and a device-bound credential", async () => {
    expect((await register(new SoftAuthenticator(), "x", "wrong password!!")).body.error).toBe("wrong_password");
    expect((await register(new SoftAuthenticator({ backupEligible: true }))).body.message).toMatch(/Synced passkeys/);
    expect((await register(new SoftAuthenticator({ userVerified: false }))).body.message).toMatch(/User verification/);
    app.vault.lock();
    expect((await register(new SoftAuthenticator())).body.error).toBe("vault_locked");
    expect(app.store.getKv("vault.passkeys") ?? []).toEqual([]);
  });

  it("a password change removes every passkey wrap", async () => {
    await register(new SoftAuthenticator());
    expect((await call("POST", "/api/vault/password", { current: PASSWORD, next: "another long password" })).status).toBe(200);
    expect(await call("GET", "/api/vault/passkeys")).toMatchObject({ status: 200, body: [] });
  });

  it("is out of reach for API keys", () => {
    for (const [m, p] of [
      ["GET", "/api/vault/passkeys"],
      ["POST", "/api/vault/passkeys/unlock"],
      ["POST", "/api/vault/passkeys/register/options"],
      ["DELETE", "/api/vault/passkeys/abc"],
    ]) {
      expect(apiKeyAllowed("admin", m!, p!)).toBe(false);
    }
  });
});

describe("webauthn helpers", () => {
  it("relying party: host names only, https or localhost", () => {
    expect(relyingParty("http://localhost:5173")).toEqual({ rpId: "localhost", origin: "http://localhost:5173" });
    expect(relyingParty("https://box.tail1234.ts.net").rpId).toBe("box.tail1234.ts.net");
    expect(() => relyingParty("http://127.0.0.1:8787")).toThrow(/IP address/);
    expect(() => relyingParty("http://box.tail1234.ts.net")).toThrow(/HTTPS/);
    expect(() => relyingParty(undefined)).toThrow();
  });

  it("CBOR decoder rejects truncated and oversized input", () => {
    expect(() => decodeCbor(Uint8Array.from([0x58, 0x05, 1, 2]))).toThrow(/truncated/);
    expect(() => decodeCbor(Uint8Array.from([0x9f]))).toThrow();
    expect(decodeCbor(Uint8Array.from([0xa1, 0x01, 0x22]))[0]).toEqual(new Map([[1, -3]]));
  });
});
