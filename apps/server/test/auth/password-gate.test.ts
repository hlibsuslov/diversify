import "../cheap-kdf.ts";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NATIVE, type ConvertPreview, type VaultBackup, type Wallet } from "@diversify/shared";
import type { FastifyInstance, RouteOptions } from "fastify";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { sha256 } from "../../src/api/auth.ts";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import { loadConfig } from "../../src/config.ts";

/**
 * One counter of wrong master passwords per session, whatever route takes them. The routes are read from the server itself, so a
 * new one that takes the password fails here until it is behind the counter.
 */

const routes: RouteOptions[] = [];
vi.mock("fastify", async (original) => {
  const real = await original<typeof import("fastify")>();
  return {
    ...real,
    default: (opts: object) => {
      const server = real.default(opts);
      server.addHook("onRoute", (r) => void routes.push(r));
      return server;
    },
  };
});

const PASSWORD = "correct horse battery staple";
const HOUR = 3600_000;
const owner = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
const secondOwner = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();
const address = () => privateKeyToAccount(generatePrivateKey()).address;

let dir: string;
let app: App;
let server: FastifyInstance;
let wallet: Wallet;
let other: Wallet;
let backup: VaultBackup;
let plan: Record<string, unknown>;

/** A signed-in browser, written straight to the database: signing in is not what is tested here. */
function session(createdAt = Date.now()): { id: string; cookie: string } {
  const token = `token-${Math.random()}`;
  const id = `id-${Math.random()}`;
  app.store.db
    .prepare("INSERT INTO sessions (token_hash, address, kind, expires_at, id, created_at, last_seen_at, user_agent) VALUES (?, ?, 'evm', ?, ?, ?, ?, NULL)")
    .run(sha256(token), owner, Date.now() + 12 * HOUR, id, createdAt, createdAt);
  return { id, cookie: `diversify_session=${token}` };
}

async function call<T = { error?: string }>(cookie: string, method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await server.inject({ method: method as "POST", url, payload: body as object, headers: { cookie } });
  return { status: res.statusCode, body: res.json() as T };
}

const book = (password: string) => ({ chain: "mock", address: address(), label: "Cold", password });

/** Every route that checks the master password: the address to call and a body that gets as far as the check. */
const CHECKS: Record<string, { url?: () => string; body: (password: string) => unknown }> = {
  "POST /api/address-book": { body: book },
  "POST /api/withdraw": {
    body: (password) => ({ walletId: wallet.id, asset: NATIVE, amount: "1000", to: address(), confirm: true, confirmNewAddress: { password } }),
  },
  "POST /api/withdraw (spendCommitted)": {
    url: () => "/api/withdraw",
    body: (password) => ({ walletId: wallet.id, asset: NATIVE, amount: "1000", to: other.address, confirm: true, spendCommitted: { password } }),
  },
  "POST /api/withdraw/group": {
    body: (password) => ({
      walletId: wallet.id,
      to: address(),
      items: [{ asset: NATIVE, amount: "1000" }],
      confirm: true,
      groupId: "group-12345",
      confirmNewAddress: { password },
    }),
  },
  "POST /api/withdraw/group (spendCommitted)": {
    url: () => "/api/withdraw/group",
    body: (password) => ({
      walletId: wallet.id,
      to: other.address,
      items: [{ asset: NATIVE, amount: "1000" }],
      confirm: true,
      groupId: "group-67890",
      spendCommitted: { password },
    }),
  },
  "POST /api/convert/execute": { body: (password) => ({ ...plan, confirmNewAddress: { password, saveAs: "Cold" } }) },
  "POST /api/vault/unlock": { body: (password) => ({ password }) },
  "POST /api/vault/password": { body: (current) => ({ current, next: "another long password" }) },
  "POST /api/vault/backup": { body: (password) => ({ password }) },
  "POST /api/vault/restore": { body: (password) => ({ backup, password }) },
  "POST /api/vault/seed/reveal": { body: (password) => ({ password }) },
  "POST /api/vault/passkeys/register/options": { body: (password) => ({ password }) },
  "POST /api/wallets/:id/reveal": { url: () => `/api/wallets/${wallet.id}/reveal`, body: (password) => ({ password }) },
  "POST /api/auth/link/challenge": { body: (password) => ({ kind: "evm", address: address(), password }) },
  "DELETE /api/auth/admins/:kind/:address": { url: () => `/api/auth/admins/evm/${secondOwner}`, body: (password) => ({ password }) },
  "POST /api/auth/device/approve": { body: (password) => ({ userCode: terminalCode, password }) },
  "POST /api/auth/device/invite": {
    body: (password) => ({
      client: "claude",
      key: { name: "Claude", scope: "read", bounds: { expiresAt: new Date(Date.now() + HOUR).toISOString() } },
      password,
    }),
  },
  "POST /api/api-keys": { body: (password) => ({ name: "agent", scope: "full", password }) },
  "PATCH /api/api-keys/:id": { url: () => `/api/api-keys/${fullKey}`, body: (password) => ({ bounds: { dailyBuyUsd: null }, password }) },
  "PATCH /api/settings/key-sends": { body: (password) => ({ dailyUsd: 501, password }) },
  "PATCH /api/settings/key-buys": { body: (password) => ({ dailyUsd: 501, password }) },
  "PUT /api/integrations/telegram": { body: (password) => ({ botToken: `123456789:${"A".repeat(35)}`, ownerUsername: "owner_name", password }) },
  "POST /api/integrations/telegram/rebind": { body: (password) => ({ password }) },
  "DELETE /api/auth/sessions": { body: (password) => ({ password }) },
  "DELETE /api/auth/sessions/:id": { url: () => `/api/auth/sessions/${newest.id}`, body: (password) => ({ password }) },
};
/** Takes a new password and checks none. */
const SETS_ONLY = ["POST /api/vault/init"];
let terminalCode: string;
let fullKey: string;
let newest: { id: string; cookie: string };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "diversify-gate-"));
  app = await createApp(
    loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock", DIVERSIFY_AUTH: "wallet", DIVERSIFY_PUBLIC_MCP_HOST: "mcp.example.com" }),
  );
  app.store.db.exec("PRAGMA synchronous = OFF"); // nothing here outlives the run
  server = await buildServer(app);
  vi.spyOn(app.executor, "tick").mockResolvedValue(undefined);
  app.store.setKv("admins", [
    { kind: "evm", address: owner },
    { kind: "evm", address: secondOwner },
  ]);
  const { cookie } = session();
  const ok = async <T>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await call<T>(cookie, method, url, body);
    expect(res.status, `${url} ${JSON.stringify(res.body)}`).toBe(200);
    return res.body;
  };
  await ok("POST", "/api/vault/init", { password: PASSWORD });
  // A bot to re-bind; nothing polls for it.
  app.store.setKv("telegram", { sealedToken: "", ownerUsername: "owner_name", botUsername: null, boundUserId: null, notifications: {} });
  await ok("POST", "/api/vault/seed", { mode: "generate", words: 12 });
  wallet = await ok<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "A" });
  other = await ok<Wallet>("POST", "/api/wallets", { mode: "generate", chain: "mock", label: "B" });
  backup = await ok<VaultBackup>("POST", "/api/vault/backup", { password: PASSWORD });
  const [usd, btc] = MOCK_TOKENS.map((t) => t.address) as [string, string];
  app.chains.mock.injectDeposit(wallet.address, NATIVE, 10n ** 18n);
  app.chains.mock.injectDeposit(wallet.address, usd, 500_000_000n);
  await app.monitor.tick("mock");
  const preview = await ok<ConvertPreview>("POST", "/api/convert/preview", {
    walletId: wallet.id,
    asset: btc,
    to: { kind: "address", address: address() },
    inputs: [{ asset: usd, amount: "100000000" }],
  });
  plan = { ...preview.confirmation, groupId: "gate-plan-1", confirm: true };
  fullKey = (await ok<{ id: string }>("POST", "/api/api-keys", { name: "bounded", scope: "full", bounds: { dailyBuyUsd: 1 }, password: PASSWORD })).id;
  terminalCode = (await ok<{ userCode: string }>("POST", "/api/auth/device/start", { name: "gate" })).userCode;
  // Newer than any session of the tests, so ending it asks for the password.
  newest = session(Date.now() + HOUR);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await server.close();
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

describe("wrong master passwords", () => {
  it.each(Object.keys(CHECKS))("%s: five a minute, counted with every other route, for this session only", async (name) => {
    const { url, body } = CHECKS[name]!;
    const [method, path] = name.split(" ") as [string, string];
    const [thief, mine] = [session(), session()];
    for (let i = 0; i < 5; i++) {
      const res = await call(thief.cookie, method, url?.() ?? path, body("not the password"));
      expect(res.body.error, JSON.stringify(res)).toMatch(/^(wrong|bad)_password$/);
    }
    // The right password does not help either: the answer must not tell a guess from a hit.
    expect(await call(thief.cookie, "POST", "/api/address-book", book(PASSWORD))).toMatchObject({ status: 429, body: { error: "too_many_attempts" } });
    expect((await call(mine.cookie, "POST", "/api/address-book", book(PASSWORD))).status).toBe(200);
  });

  it("sent all at once are counted before they are checked", async () => {
    const { cookie } = session();
    const answers = await Promise.all(Array.from({ length: 20 }, () => call(cookie, "POST", "/api/address-book", book("not the password"))));
    expect(answers.filter((a) => a.status === 429)).toHaveLength(15);
  });

  it("are what counts: right ones never pause the owner", async () => {
    const { cookie } = session();
    for (let i = 0; i < 8; i++) expect((await call(cookie, "POST", "/api/address-book", book(PASSWORD))).status).toBe(200);
  });
});

describe("no route is forgotten", () => {
  /** Names of every field in a JSON schema, however deep. */
  const fields = (schema: unknown): string[] =>
    schema === null || typeof schema !== "object"
      ? []
      : Object.entries(schema).flatMap(([k, v]) =>
          k === "properties" ? [...Object.keys(v as object), ...Object.values(v as object).flatMap(fields)] : fields(v),
        );

  it("each one whose body has a password field is in the table above", () => {
    const taking = routes
      .filter((r) => {
        const body = (r.schema as { body?: z.ZodType } | undefined)?.body;
        return body && fields(z.toJSONSchema(body, { io: "input", unrepresentable: "any" })).some((f) => /password|passphrase/i.test(f) || f === "current");
      })
      .map((r) => `${String(r.method)} ${r.url}`)
      .filter((r) => !SETS_ONLY.includes(r));
    const tested = new Set(Object.keys(CHECKS).map((k) => k.replace(/ \(.*\)$/, "")));
    expect(taking.length).toBeGreaterThan(5);
    expect([...new Set(taking)].sort()).toEqual([...tested].sort());
  });

  it("the API never asks the vault about a password except through the counter", () => {
    const api = join(import.meta.dirname, "../../src/api");
    const asks = /vault\s*\.(verifyPassword|unlock|revealSeed|revealSecret|changePassword|exportBackup|restoreBackup)\(/g;
    const counted = /(passwords\.check|confirmed)\(\s*req,\s*(?:"[^"]*",\s*)?\(\) =>\s*app\.vault\s*\.\w+\(/g;
    for (const file of readdirSync(api)) {
      const text = readFileSync(join(api, file), "utf8");
      expect(text.match(counted)?.length ?? 0, file).toBe(text.match(asks)?.length ?? 0);
    }
  });
});
