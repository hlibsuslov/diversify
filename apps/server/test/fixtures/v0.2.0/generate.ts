// Kept for history only: this is how the files in this directory were made, on main at 5fc2859 (v0.2.0 plus one
// unreleased change, before the project-wide rename). The tests read the saved files and never run this script.
// Running it again produces different ciphertexts (random salts and IVs), so it refuses to overwrite existing files:
// the point of the fixture is that the bytes were written by the old code.
//
//   node apps/server/test/fixtures/v0.2.0/generate.ts [output-dir]
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openDb } from "../../../src/db/db.ts";
import { Store } from "../../../src/db/store.ts";
import { addressOfSecret } from "../../../src/vault/address.ts";
import { derivationPath } from "../../../src/vault/hd.ts";
import { Vault, walletAad, type VaultHeader } from "../../../src/vault/vault.ts";

const PASSWORD = "fixture-password-v0.2.0";
const BACKUP_PASSWORD = "fixture-backup-v0.2.0";
/** BIP-39 test vector (all-zero entropy). */
const MNEMONIC = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const WALLET_ID = "0f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const sha = (label: string) => createHash("sha256").update(label).digest();
const PRF_OUTPUT = sha("fixture-prf-output-v0.2.0");
const PRF_SALT = sha("fixture-prf-salt-v0.2.0");
const CREDENTIAL_ID = "Zml4dHVyZS1jcmVkZW50aWFsLXYwLjIuMA";

const out = resolve(process.argv[2] ?? dirname(fileURLToPath(import.meta.url)));
const files = ["header.json", "seed.json", "wallet.json", "passkey.json", "backup.json"];
for (const f of files) if (existsSync(join(out, f))) throw new Error(`${join(out, f)} exists: the fixture must not be regenerated`);
mkdirSync(out, { recursive: true });

/** A vault with its own database, the phrase imported and the first Ethereum account derived, as the app does it. */
async function makeVault(dir: string, password: string): Promise<{ vault: Vault; store: Store; header: VaultHeader }> {
  const store = new Store(openDb(join(dir, "fixture.sqlite")));
  const vault = new Vault(null);
  vault.bindStore(store);
  const header = await vault.init(password);
  store.setKv("vault", header);
  vault.importSeed(MNEMONIC);
  const raw = vault.deriveSecret("evm", 0);
  try {
    const address = addressOfSecret("ethereum", raw);
    const secret = vault.encrypt(raw, walletAad({ id: WALLET_ID, chain: "ethereum", address }));
    store.insertWallet({
      id: WALLET_ID, chain: "ethereum", address, label: "Fixture wallet", role: "deposit", secret,
      keySource: "seed", derivationPath: derivationPath("evm", 0), hdIndex: 0,
    });
  } finally {
    raw.fill(0);
  }
  return { vault, store, header };
}

const work = mkdtempSync(join(tmpdir(), "fixture-v0.2.0-"));
try {
  const main = await makeVault(work, PASSWORD);
  const w = main.store.listWallets()[0]!;
  const json = (name: string, value: unknown) => writeFileSync(join(out, name), `${JSON.stringify(value, null, 2)}\n`);

  // Stored as the settings key "vault".
  json("header.json", main.header);
  // Stored as the settings key "vault.seed": base64 of version | iv | tag | ciphertext, AAD "seed".
  json("seed.json", { sealed: main.store.getKv<string>("vault.seed"), mnemonic: MNEMONIC });
  // A wallets row: the secret is sealed with AAD walletAad(row).
  json("wallet.json", {
    id: w.id, chain: w.chain, address: w.address, label: w.label, role: w.role,
    secret: Buffer.from(w.secret!).toString("base64"), keySource: w.keySource, derivationPath: w.derivationPath, hdIndex: w.hdIndex,
  });
  json("passkey.json", {
    credentialId: CREDENTIAL_ID,
    prfOutput: PRF_OUTPUT.toString("hex"),
    prfSalt: PRF_SALT.toString("hex"),
    wrapped: main.vault.wrapForPasskey(PRF_OUTPUT, PRF_SALT, CREDENTIAL_ID).toString("base64"),
  });
  main.store.db.close();

  // The backup file as the panel downloads it (JSON.stringify(backup, null, 2)), from a vault whose password is
  // BACKUP_PASSWORD: a backup opens with the master password of the vault that exported it.
  const other = mkdtempSync(join(work, "backup-"));
  const source = await makeVault(other, BACKUP_PASSWORD);
  writeFileSync(join(out, "backup.json"), JSON.stringify(await source.vault.exportBackup(BACKUP_PASSWORD), null, 2));
  source.store.db.close();
  console.log(`wrote ${files.join(", ")} to ${out} (wallet ${w.address})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
