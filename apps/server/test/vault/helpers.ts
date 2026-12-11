import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeAsset, type Wallet } from "@diversify/shared";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../../src/api/http.ts";
import { createApp, type App } from "../../src/app.ts";
import { loadConfig } from "../../src/config.ts";
import type { WalletRow } from "../../src/db/store.ts";
import { walletAad } from "../../src/vault/vault.ts";

export const PASSWORD = "correct horse battery staple";
export const OTHER_PASSWORD = "tr0ub4dor&3 but longer";
/** BIP-39 test phrase: the one every wallet vendor publishes vectors for. */
export const ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
export const LEGAL = "legal winner thank year wave sausage worth useful legal winner thank yellow";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

export interface Rig {
  app: App;
  server: FastifyInstance;
  dir: string;
  call<T = unknown>(method: Method, url: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: T }>;
  /** Wallet rows as stored (with sealed secrets). */
  wallets(): WalletRow[];
  /** Stops the app. Removes the data directory unless the rig reuses one that was passed in. */
  close(): Promise<void>;
}

/** An app on the mock + EVM + Solana chains with no network: only derivation and the vault are exercised. */
export async function boot(reuseDir?: string): Promise<Rig> {
  const dir = reuseDir ?? mkdtempSync(join(tmpdir(), "diversify-vault-"));
  const config = loadConfig({ DIVERSIFY_DATA_DIR: dir, DIVERSIFY_CHAINS: "mock,ethereum,solana", DIVERSIFY_AUTH: "none" });
  const app = await createApp(config);
  const server = await buildServer(app);
  return {
    app,
    server,
    dir,
    async call(method, url, body, headers = {}) {
      const res = await server.inject({ method, url, payload: body as object, headers });
      return { status: res.statusCode, body: res.json() as never };
    },
    wallets: () => app.store.listWallets(),
    async close() {
      await server.close();
      app.stop();
      if (!reuseDir) rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function initVault(rig: Rig, password = PASSWORD): Promise<void> {
  const res = await rig.call("POST", "/api/vault/init", { password });
  if (res.status !== 200) throw new Error(`vault init failed: ${JSON.stringify(res.body)}`);
}

export async function importSeed(rig: Rig, mnemonic = ABANDON): Promise<void> {
  const res = await rig.call("POST", "/api/vault/seed", { mode: "import", mnemonic, createDepositWallets: false });
  if (res.status !== 200) throw new Error(`seed import failed: ${JSON.stringify(res.body)}`);
}

export async function addWallet(rig: Rig, body: Record<string, unknown>): Promise<Wallet> {
  const res = await rig.call<Wallet>("POST", "/api/wallets", { label: "w", ...body });
  if (res.status !== 200) throw new Error(`wallet create failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

/** The address a wallet's stored ciphertext decrypts to: proves the sealed key still belongs to the row. */
export function addressOfSealedKey(app: App, w: WalletRow): Promise<string> {
  return app.vault.withSecret(w.secret!, walletAad(w), (key) => normalizeAsset(w.chain, app.chains.get(w.chain).addressFromSecret(key)));
}
