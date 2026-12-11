import { randomUUID } from "node:crypto";
import {
  CHAINS,
  normalizeAsset,
  PasswordChange,
  PasswordConfirm,
  RevealedKey,
  SeedCreate,
  SeedPhrase,
  VaultBackup,
  VaultPassword,
  VaultRestore,
  VaultStatus,
  Wallet,
  WalletCreate,
  type ChainKey,
} from "@diversify/shared";
import { getBase58Decoder } from "@solana/kit";
import type { FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { App } from "../app.ts";
import type { ChainDriver } from "../chains/types.ts";
import { publicWallet, type WalletRow } from "../db/store.ts";
import { derivationPath } from "../vault/hd.ts";
import { VaultError, walletAad, type VaultErrorCode } from "../vault/vault.ts";
import { HttpError, requireAdmin, requireOwner, type ZodApi } from "./http.ts";
import { registerPasskeyRoutes } from "./routes-passkeys.ts";

const Ok = z.object({ ok: z.literal(true) });
const authLimit = { rateLimit: { max: 20, timeWindow: "1 minute" } };
/** Anything that reads or rewrites key material: five tries a minute. */
const sensitive = { rateLimit: { max: 5, timeWindow: "1 minute" } };
const MAX_DERIVE_SKIPS = 20;

const VAULT_ERROR_STATUS: Record<VaultErrorCode, number> = {
  wrong_password: 401,
  wrong_passkey: 401,
  not_initialized: 409,
  seed_exists: 409,
  no_seed: 409,
  bad_mnemonic: 400,
  bad_backup: 400,
};

export function vaultStatus(app: App): VaultStatus {
  const wallets = app.store.listWallets();
  return {
    initialized: app.vault.initialized,
    unlocked: app.vault.unlocked,
    autoUnlock: app.autoUnlocked,
    hasSeed: app.vault.hasSeed,
    seedBackedUp: app.vault.seedBackedUp,
    derivedWallets: wallets.filter((w) => w.keySource === "seed").length,
    importedWallets: wallets.filter((w) => w.keySource === "standalone").length,
  };
}

export function registerKeyRoutes(r: ZodApi, app: App): void {
  const driver = (chain: WalletCreate["chain"]): ChainDriver => {
    if (!app.chains.enabled(chain)) throw new HttpError(400, "chain_disabled", `${CHAINS[chain].name} is disabled on this server (DIVERSIFY_CHAINS)`);
    return app.chains.get(chain);
  };
  const wallet = (id: string): WalletRow => {
    const w = app.store.getWallet(id);
    if (!w) throw new HttpError(404, "not_found", "Wallet not found");
    return w;
  };

  /** Audit trail for anything touching key material. Only ids and outcomes, never a secret. */
  const audit = (req: FastifyRequest, message: string, data: Record<string, unknown> = {}): void => {
    app.bus.log("warn", "vault.audit", message, { by: req.principal?.address ?? req.principal?.kind ?? "unknown", ip: req.ip, ...data });
  };

  /** Runs a password-confirmed action: vault errors become HTTP errors, wrong passwords are audited. */
  const confirmed = async <T>(req: FastifyRequest, denied: string, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof VaultError && err.code === "wrong_password") audit(req, denied);
      throw toHttp(err);
    }
  };

  // ---------------- vault lifecycle ----------------

  r.get("/api/vault", { schema: { response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    return vaultStatus(app);
  });

  r.post("/api/vault/init", { config: authLimit, schema: { body: VaultPassword, response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    if (app.vault.initialized) throw new HttpError(409, "already_initialized", "Vault already exists");
    const header = await app.vault.init(req.body.password);
    app.store.setKv("vault", header);
    app.bus.log("info", "vault", "Vault created");
    return vaultStatus(app);
  });

  r.post("/api/vault/unlock", { config: authLimit, schema: { body: VaultPassword, response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    try {
      await app.vault.unlock(req.body.password);
    } catch (err) {
      if (err instanceof VaultError && err.code === "wrong_password") app.bus.log("warn", "vault", "Failed unlock attempt");
      throw toHttp(err);
    }
    app.bus.log("info", "vault", "Vault unlocked");
    return vaultStatus(app);
  });

  r.post("/api/vault/lock", { schema: { response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    app.vault.lock();
    app.bus.log("warn", "vault", "Vault locked: live signing paused until unlock");
    return vaultStatus(app);
  });

  registerPasskeyRoutes(r, app, audit);

  // ---------------- recovery phrase ----------------

  r.post("/api/vault/seed", { config: sensitive, schema: { body: SeedCreate, response: { 200: SeedPhrase } } }, async (req, reply) => {
    requireAdmin(req);
    const body = req.body;
    try {
      if (body.mode === "generate") {
        const mnemonic = app.vault.createSeed(body.words);
        audit(req, "Recovery phrase created", { words: body.words });
        if (body.createDepositWallets) deriveMissingDepositWallets();
        return noStore(reply, { mnemonic });
      }
      app.vault.importSeed(body.mnemonic);
      audit(req, "Recovery phrase imported");
      if (body.createDepositWallets) deriveMissingDepositWallets();
      return noStore(reply, { mnemonic: "" }); // the owner just typed it: it is not echoed back
    } catch (err) {
      throw toHttp(err);
    }
  });

  r.post("/api/vault/seed/reveal", { config: sensitive, schema: { body: PasswordConfirm, response: { 200: SeedPhrase } } }, async (req, reply) => {
    requireAdmin(req);
    const mnemonic = await confirmed(req, "Recovery phrase reveal refused: wrong password", () => app.vault.revealSeed(req.body.password));
    audit(req, "Recovery phrase revealed");
    return noStore(reply, { mnemonic });
  });

  r.post("/api/vault/seed/confirm-backup", { schema: { response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    try {
      app.vault.confirmSeedBackup();
    } catch (err) {
      throw toHttp(err);
    }
    app.bus.log("info", "vault", "Recovery phrase marked as backed up");
    return vaultStatus(app);
  });

  // ---------------- password, backup, restore ----------------

  r.post("/api/vault/password", { config: sensitive, schema: { body: PasswordChange, response: { 200: Ok } } }, async (req) => {
    requireAdmin(req);
    const { passkeysRemoved } = await confirmed(req, "Master password change refused: wrong password", () =>
      app.vault.changePassword(req.body.current, req.body.next),
    );
    audit(
      req,
      app.autoUnlocked ? "Master password changed: update the DIVERSIFY_MASTER_PASSWORD_FILE file before the next restart" : "Master password changed",
      { passkeysRemoved },
    );
    return { ok: true as const };
  });

  r.post("/api/vault/backup", { config: sensitive, schema: { body: PasswordConfirm, response: { 200: VaultBackup } } }, async (req, reply) => {
    requireAdmin(req);
    const backup = await confirmed(req, "Vault backup refused: wrong password", () => app.vault.exportBackup(req.body.password));
    audit(req, "Vault backup exported", { wallets: backup.wallets.length, seed: backup.seed !== null });
    return noStore(reply, backup);
  });

  r.post("/api/vault/restore", { config: sensitive, schema: { body: VaultRestore, response: { 200: VaultStatus } } }, async (req) => {
    requireAdmin(req);
    const result = await confirmed(req, "Vault restore refused: wrong password", () => app.vault.restoreBackup(req.body.backup, req.body.password));
    audit(req, "Vault restored from backup", { ...result });
    return vaultStatus(app);
  });

  // ---------------- wallets that hold keys ----------------

  /** Next unused seed address for a chain; synchronous from index pick to insert, so no races. */
  const deriveWallet = (
    chain: ChainKey,
    label: string,
    role: "deposit" | "vault",
    id: string,
  ): { address: string; secret: Uint8Array; index: number; path: string } => {
    if (!app.vault.hasSeed) throw new HttpError(409, "no_seed", "Create or import a recovery phrase first");
    const d = driver(chain);
    const kind = CHAINS[chain].kind;
    const taken = (address: string) => app.store.listWallets().some((w) => w.chain === chain && w.address === address);
    let index = nextHdIndex(app, chain);
    for (let skips = 0; ; skips++) {
      const raw = app.vault.deriveSecret(kind, index);
      try {
        const address = normalizeAsset(chain, d.addressFromSecret(raw));
        if (!taken(address)) return { address, secret: app.vault.encrypt(raw, walletAad({ id, chain, address })), index, path: derivationPath(kind, index) };
      } finally {
        raw.fill(0);
      }
      if (skips >= MAX_DERIVE_SKIPS) throw new HttpError(409, "no_free_index", "No free address found near the next index");
      index++;
    }
  };

  /** "3 in": right after the phrase exists, every enabled mainnet chain gets its deposit address. */
  const deriveMissingDepositWallets = (): void => {
    for (const chain of ["ethereum", "bsc", "solana"] as const) {
      if (!app.chains.enabled(chain) || app.store.listWallets().some((w) => w.chain === chain && w.role === "deposit")) continue;
      const id = randomUUID();
      const label = `${CHAINS[chain].name} deposits`;
      const k = deriveWallet(chain, label, "deposit", id);
      app.store.insertWallet({
        id,
        chain,
        address: k.address,
        label,
        role: "deposit",
        secret: k.secret,
        keySource: "seed",
        derivationPath: k.path,
        hdIndex: k.index,
      });
      app.bus.log("info", "wallets", `Deposit address created for ${CHAINS[chain].name}: ${k.address}`);
    }
  };

  r.post("/api/wallets", { schema: { body: WalletCreate, response: { 200: Wallet } } }, async (req) => {
    requireAdmin(req);
    const body = req.body;
    // A wallet can become a strategy's deposit address. An agent may add wallets whose keys the vault makes (derive,
    // generate), but not an address it may control itself: a watch-only address, or a private key it already knows.
    if (body.mode === "watch") requireOwner(req, "adding a watch-only address");
    if (body.mode === "import") requireOwner(req, "importing a private key");
    const d = driver(body.chain);
    const kind = CHAINS[body.chain].kind;
    const id = randomUUID();
    const taken = (address: string) => app.store.listWallets().some((w) => w.chain === body.chain && w.address === address);
    let address: string;
    let secret: Uint8Array | null = null;
    let seedSlot: { index: number; path: string } | null = null;

    if (body.mode === "watch") {
      if (!d.isValidAddress(body.address)) throw new HttpError(400, "bad_address", "Invalid address for this network");
      address = normalizeAsset(body.chain, body.address);
    } else {
      if (!app.vault.unlocked) throw new HttpError(423, "vault_locked", "Unlock the vault to store private keys");
      let raw: Uint8Array | null = null;
      try {
        if (body.mode === "derive") {
          const k = deriveWallet(body.chain, body.label, body.role, id);
          address = k.address;
          secret = k.secret;
          seedSlot = { index: k.index, path: k.path };
        } else if (body.mode === "generate") {
          const k = d.generateKey();
          raw = k.secret;
          address = normalizeAsset(body.chain, k.address);
        } else {
          try {
            raw = d.parseSecret(body.privateKey);
            address = normalizeAsset(body.chain, d.addressFromSecret(raw));
          } catch (err) {
            throw new HttpError(400, "bad_key", `Invalid private key: ${(err as Error).message}`);
          }
        }
        if (raw) secret = app.vault.encrypt(raw, walletAad({ id, chain: body.chain, address }));
      } catch (err) {
        throw toHttp(err);
      } finally {
        raw?.fill(0);
      }
    }
    if (taken(address)) throw new HttpError(409, "duplicate", "This wallet is already added");
    const w = app.store.insertWallet({
      id,
      chain: body.chain,
      address,
      label: body.label,
      role: body.role,
      secret,
      keySource: seedSlot ? "seed" : secret ? "standalone" : "watch",
      derivationPath: seedSlot?.path ?? null,
      hdIndex: seedSlot?.index ?? null,
    });
    app.bus.log("info", "wallets", `Wallet '${body.label}' added (${body.mode}) on ${CHAINS[body.chain].name}: ${address}`);
    return publicWallet(w);
  });

  r.post(
    "/api/wallets/:id/reveal",
    { config: sensitive, schema: { params: z.object({ id: z.string() }), body: PasswordConfirm, response: { 200: RevealedKey } } },
    async (req, reply) => {
      requireAdmin(req);
      const w = wallet(req.params.id);
      if (!w.secret) throw new HttpError(409, "watch_only", "This wallet has no stored key");
      const sealed = w.secret;
      const solana = CHAINS[w.chain].kind === "solana";
      const privateKey = await confirmed(req, "Private key reveal refused: wrong password", () =>
        app.vault.revealSecret(req.body.password, sealed, walletAad(w), (raw) =>
          solana ? getBase58Decoder().decode(raw) : `0x${Buffer.from(raw).toString("hex")}`,
        ),
      );
      audit(req, "Wallet private key revealed", { walletId: w.id, chain: w.chain, address: w.address });
      return noStore(reply, { privateKey, format: solana ? ("base58" as const) : ("hex" as const) });
    },
  );
}

/** One past the highest derived index on this chain, so an address that was ever handed out is not reused. */
function nextHdIndex(app: App, chain: WalletCreate["chain"]): number {
  let max = -1;
  for (const w of app.store.listWallets()) if (w.chain === chain && w.hdIndex !== null && w.hdIndex > max) max = w.hdIndex;
  return max + 1;
}

export function toHttp(err: unknown): unknown {
  return err instanceof VaultError ? new HttpError(VAULT_ERROR_STATUS[err.code], err.code, err.message) : err;
}

function noStore<T>(reply: FastifyReply, body: T): T {
  reply.header("cache-control", "no-store");
  return body;
}
