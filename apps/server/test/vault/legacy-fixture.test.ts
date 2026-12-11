import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VaultBackup, type VaultStatus } from "@diversify/shared";
import { afterEach, describe, expect, it } from "vitest";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { addressOfSecret } from "../../src/vault/address.ts";
import { Vault, walletAad, type VaultHeader } from "../../src/vault/vault.ts";
import { boot, type Rig } from "./helpers.ts";

/**
 * Files written by the v0.2.0 code (apps/server/test/fixtures/v0.2.0, see its README). They must keep opening with the
 * current code: a vault created before the rename has to unlock with its password and its passkeys, give back the
 * same phrase and keys, and its backups have to restore. Never regenerate the fixture to make this test pass.
 */
const FIXTURE = new URL("../fixtures/v0.2.0/", import.meta.url);
const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(name, FIXTURE), "utf8")) as T;

const PASSWORD = "fixture-password-v0.2.0";
const BACKUP_PASSWORD = "fixture-backup-v0.2.0";
const header = read<VaultHeader>("header.json");
const seed = read<{ sealed: string; mnemonic: string }>("seed.json");
const wallet = read<{
  id: string;
  chain: "ethereum";
  address: string;
  label: string;
  role: "deposit";
  secret: string;
  keySource: "seed";
  derivationPath: string;
  hdIndex: number;
}>("wallet.json");
const passkey = read<{ credentialId: string; prfOutput: string; prfSalt: string; wrapped: string }>("passkey.json");
const backupFile = read<Record<string, unknown>>("backup.json");

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** A database holding the fixture exactly as v0.2.0 stored it: header and phrase in settings, the wallet row. */
function legacyVault(): { vault: Vault; store: Store } {
  const dir = mkdtempSync(join(tmpdir(), "diversify-legacy-"));
  const store = new Store(openDb(join(dir, "legacy.sqlite")));
  cleanup.push(() => {
    store.db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.setKv("vault", header);
  store.setKv("vault.seed", seed.sealed);
  store.insertWallet({ ...wallet, secret: Buffer.from(wallet.secret, "base64") });
  const vault = new Vault(store.getKv<VaultHeader>("vault"));
  vault.bindStore(store);
  return { vault, store };
}

async function emptyApp(): Promise<Rig> {
  const rig = await boot();
  cleanup.push(() => rig.close());
  return rig;
}

describe("vault written by v0.2.0", () => {
  it("unlocks with the old password and refuses a wrong one", async () => {
    const { vault } = legacyVault();
    await expect(vault.unlock("not the password")).rejects.toMatchObject({ code: "wrong_password" });
    await vault.unlock(PASSWORD);
    expect(vault.unlocked).toBe(true);
  });

  it("unlocks with the old passkey wrap", () => {
    const { vault } = legacyVault();
    vault.unlockWithPasskey(
      Buffer.from(passkey.prfOutput, "hex"),
      Buffer.from(passkey.prfSalt, "hex"),
      passkey.credentialId,
      Buffer.from(passkey.wrapped, "base64"),
    );
    expect(vault.unlocked).toBe(true);
  });

  it("opens the sealed phrase into the same mnemonic", async () => {
    const { vault } = legacyVault();
    expect(await vault.revealSeed(PASSWORD)).toBe(seed.mnemonic);
  });

  it("opens the sealed wallet key, and the phrase derives the same address", async () => {
    const { vault, store } = legacyVault();
    await vault.unlock(PASSWORD);
    const row = store.getWallet(wallet.id)!;
    expect(await vault.withSecret(row.secret!, walletAad(row), (key) => addressOfSecret("ethereum", key))).toBe(wallet.address);
    const derived = vault.deriveSecret("evm", wallet.hdIndex);
    expect(addressOfSecret("ethereum", derived)).toBe(wallet.address);
    derived.fill(0);
  });

  it("restores the old backup file into an empty vault", async () => {
    expect(VaultBackup.safeParse(backupFile).success).toBe(true);
    const rig = await emptyApp();
    const restored = await rig.call<VaultStatus>("POST", "/api/vault/restore", { backup: backupFile, password: BACKUP_PASSWORD });
    expect(restored.status).toBe(200);
    expect(restored.body).toMatchObject({ initialized: true, unlocked: true, hasSeed: true });
    const rows = rig.wallets();
    expect(rows.map((w) => w.address)).toEqual([wallet.address]);
    expect(await rig.app.vault.withSecret(rows[0]!.secret!, walletAad(rows[0]!), (key) => addressOfSecret("ethereum", key))).toBe(wallet.address);
    expect(await rig.app.vault.revealSeed(BACKUP_PASSWORD)).toBe(seed.mnemonic);
  });

  it("still writes backups in the old format, so older versions can restore them", async () => {
    const { vault } = legacyVault();
    const backup = await vault.exportBackup(PASSWORD);
    expect(backup.format).toBe("accrue-vault-backup");
    expect(VaultBackup.safeParse(JSON.parse(JSON.stringify(backup))).success).toBe(true);
  });
});
