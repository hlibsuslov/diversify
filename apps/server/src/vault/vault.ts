import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { VAULT_BACKUP_FORMAT, type ChainKey, type ChainKind, type VaultBackup } from "@diversify/shared";
import type { Store } from "../db/store.ts";
import { addressOfSecret } from "./address.ts";
import { deriveKey as deriveHdKey, generateMnemonic, indexFromPath, mnemonicToSeed, normalizeMnemonic, validateMnemonic } from "./hd.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

/**
 * Encrypted key storage. A master key is derived from the operator's password with scrypt and lives
 * only in memory while unlocked. Each wallet secret is sealed with AES-256-GCM; the wallet identity is
 * bound as additional authenticated data so a ciphertext can't be swapped onto another wallet row.
 * The recovery phrase is sealed the same way (AAD "seed") and kept in the settings table.
 */
export interface VaultHeader {
  v: 1;
  kdf: "scrypt";
  n: number;
  r: number;
  p: number;
  salt: string; // base64
  check: string; // base64 sealed constant, proves the password is right
}

const KDF = { n: 2 ** 17, r: 8, p: 1 };
/** What a restored header may ask for at most (memory: 128 * n * r bytes must fit deriveKey's maxmem). */
const MAX_KDF = { n: 2 ** 17, r: 8, p: 4 };
/** Sealed into every vault header under the master key: opening it proves the password. */
// Frozen identifier from the project's former name ("accrue"). It is part of stored data and key derivation:
// changing it makes existing vaults, passkeys or backups unreadable. Do not rename.
const CHECK_PLAINTEXT = Buffer.from("accrue-vault-check-v1");
/** HKDF `info` of the key that wraps the master key for a passkey (see passkeyKek). */
// Frozen identifier from the project's former name ("accrue"). It is part of stored data and key derivation:
// changing it makes existing vaults, passkeys or backups unreadable. Do not rename.
const PASSKEY_KEK_INFO = "accrue/vault-kek/v1";
const VERSION = 1;
const HEADER_KEY = "vault";
const SEED_KEY = "vault.seed";
const BACKED_UP_KEY = "vault.seedBackedUp";
const SEED_AAD = "seed";
/** Passkey records (see passkeys.ts): each holds the master key wrapped under its authenticator's PRF output. */
export const PASSKEYS_KEY = "vault.passkeys";

export class VaultLockedError extends Error {
  constructor() {
    super("Vault is locked: unlock it with the master password first");
    this.name = "VaultLockedError";
  }
}

export type VaultErrorCode = "wrong_password" | "wrong_passkey" | "not_initialized" | "seed_exists" | "no_seed" | "bad_mnemonic" | "bad_backup";

export class VaultError extends Error {
  code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

export interface RestoreResult {
  /** Wallets added from the backup. */
  restored: number;
  /** Wallets already present (same chain and address). */
  skipped: number;
  /** The backup's recovery phrase was added to a vault that had none. */
  seedAdopted: boolean;
}

export class Vault {
  private key: Buffer | null = null;
  private header: VaultHeader | null;
  private store: Store | null = null;
  /** Counts lock(): what began before one and ends after it must not open the vault. */
  private locks = 0;
  /** Unix ms since when it is locked (while it is): this process starts with it locked. */
  lockedSince = Date.now();

  constructor(header: VaultHeader | null) {
    this.header = header;
  }

  /** Gives the vault the database it keeps the sealed phrase in. Called once when the key routes register. */
  bindStore(store: Store): void {
    if (this.store && this.store !== store) throw new Error("Vault is already bound to another store");
    this.store = store;
  }

  get initialized(): boolean {
    return this.header !== null;
  }
  get unlocked(): boolean {
    return this.key !== null;
  }
  get hasSeed(): boolean {
    return this.db().getKv<string>(SEED_KEY) !== null;
  }
  get seedBackedUp(): boolean {
    return this.db().getKv<boolean>(BACKED_UP_KEY) === true;
  }

  /** Creates a new vault header and unlocks. Caller persists the header. */
  async init(password: string): Promise<VaultHeader> {
    if (this.header) throw new Error("Vault is already initialized");
    const salt = randomBytes(16);
    const locks = this.locks;
    const key = await deriveKey(password, salt, KDF);
    // Another one was created meanwhile: its header must not get this key, nor this header that key.
    if (this.header) {
      key.fill(0);
      throw new Error("Vault is already initialized");
    }
    this.header = newHeader(key, salt);
    if (this.locks === locks) this.key = key;
    else key.fill(0);
    return this.header;
  }

  async unlock(password: string): Promise<void> {
    const header = this.requireHeader();
    const locks = this.locks;
    const key = await openKey(password, header);
    if (this.locks !== locks) {
      key.fill(0);
      throw new VaultLockedError();
    }
    // The password was changed while this key was derived: it opens nothing any more, so the password is asked of the new header.
    if (this.header !== header) {
      key.fill(0);
      return this.unlock(password);
    }
    this.key?.fill(0);
    this.key = key;
  }

  /**
   * Master key sealed under a key derived from a passkey's PRF output. AAD binds the wrap to the credential and to
   * this vault header, so it can't be moved to another credential or outlive a password change.
   */
  wrapForPasskey(prfOutput: Uint8Array, prfSalt: Uint8Array, credentialId: string): Buffer {
    if (!this.key) throw new VaultLockedError();
    const kek = passkeyKek(prfOutput, prfSalt);
    try {
      return seal(kek, this.key, this.passkeyAad(credentialId));
    } finally {
      kek.fill(0);
    }
  }

  /** Opens a passkey wrap and unlocks, after proving the unwrapped key against the header's check value. */
  unlockWithPasskey(prfOutput: Uint8Array, prfSalt: Uint8Array, credentialId: string, wrapped: Uint8Array): void {
    const header = this.requireHeader();
    const kek = passkeyKek(prfOutput, prfSalt);
    let key: Buffer;
    try {
      key = open(kek, Buffer.from(wrapped), this.passkeyAad(credentialId));
    } catch {
      throw new VaultError("wrong_passkey", "This passkey cannot open the vault");
    } finally {
      kek.fill(0);
    }
    if (!checkKey(key, header)) {
      key.fill(0);
      throw new VaultError("wrong_passkey", "This passkey cannot open the vault");
    }
    this.key?.fill(0);
    this.key = key;
  }

  private passkeyAad(credentialId: string): string {
    return `passkey:v1:${credentialId}:${this.requireHeader().salt}`;
  }

  /** Changes with every lock(), for what is begun outside the vault and ends in it (a passkey request). */
  get lockCount(): number {
    return this.locks;
  }

  lock(): void {
    this.locks++;
    if (this.key) this.lockedSince = Date.now();
    this.key?.fill(0);
    this.key = null;
  }

  encrypt(secret: Uint8Array, aad: string): Buffer {
    if (!this.key) throw new VaultLockedError();
    return seal(this.key, secret, aad);
  }

  /** Decrypts into a temporary buffer, hands it to fn and wipes it afterwards. */
  async withSecret<T>(sealed: Uint8Array, aad: string, fn: (secret: Uint8Array) => Promise<T> | T): Promise<T> {
    if (!this.key) throw new VaultLockedError();
    const secret = open(this.key, Buffer.from(sealed), aad);
    try {
      return await fn(new Uint8Array(secret.buffer, secret.byteOffset, secret.byteLength));
    } finally {
      secret.fill(0);
    }
  }

  // ---------------- recovery phrase ----------------

  /** New random phrase, sealed and stored. Returns it once for the owner to write down. */
  createSeed(words: 12 | 24): string {
    const mnemonic = generateMnemonic(words);
    this.storeSeed(mnemonic, false);
    return mnemonic;
  }

  /** Stores a phrase the owner already has (so it counts as backed up). */
  importSeed(mnemonic: string): void {
    if (!validateMnemonic(mnemonic)) throw new VaultError("bad_mnemonic", "Not a valid recovery phrase: check the words and the checksum");
    this.storeSeed(normalizeMnemonic(mnemonic), true);
  }

  confirmSeedBackup(): void {
    const store = this.db();
    if (store.getKv<string>(SEED_KEY) === null) throw noSeed();
    store.setKv(BACKED_UP_KEY, true);
  }

  /** Re-verifies the password from scratch: an unlocked vault is not proof the person at the screen knows it. */
  async revealSeed(password: string): Promise<string> {
    const sealed = this.db().getKv<string>(SEED_KEY);
    if (sealed === null) throw noSeed();
    const key = await openKey(password, this.requireHeader());
    let plain: Buffer | null = null;
    try {
      plain = open(key, Buffer.from(sealed, "base64"), SEED_AAD);
      return plain.toString("utf8");
    } finally {
      key.fill(0);
      plain?.fill(0);
    }
  }

  /** Proves the person at the screen knows the master password (not just holds a session). Throws on a wrong one. */
  async verifyPassword(password: string): Promise<void> {
    const header = this.requireHeader();
    (await openKey(password, header)).fill(0);
    // Changed while this one was checked: asked of the new header, as in unlock().
    if (this.header !== header) return this.verifyPassword(password);
  }

  /** Changes with the master password: what was confirmed under another one no longer is. */
  get passwordId(): string | null {
    return this.header?.salt ?? null;
  }

  /** Same password re-check for a wallet's sealed key; `fn` formats it, the buffer is wiped afterwards. */
  async revealSecret<T>(password: string, sealed: Uint8Array, aad: string, fn: (secret: Uint8Array) => T): Promise<T> {
    const key = await openKey(password, this.requireHeader());
    let secret: Buffer | null = null;
    try {
      secret = open(key, Buffer.from(sealed), aad);
      return fn(new Uint8Array(secret.buffer, secret.byteOffset, secret.byteLength));
    } finally {
      key.fill(0);
      secret?.fill(0);
    }
  }

  /**
   * Key for account `index` of a chain family, derived from the stored phrase. Synchronous, so a caller
   * that reads the next free index, derives and inserts the wallet in one go cannot interleave with another.
   * The caller wipes the returned secret.
   */
  deriveSecret(kind: ChainKind, index: number): Uint8Array {
    if (!this.key) throw new VaultLockedError();
    const sealed = this.db().getKv<string>(SEED_KEY);
    if (sealed === null) throw noSeed();
    const phrase = open(this.key, Buffer.from(sealed, "base64"), SEED_AAD);
    let seed: Uint8Array | null = null;
    try {
      seed = mnemonicToSeed(phrase.toString("utf8"));
      return deriveHdKey(kind, seed, index);
    } finally {
      phrase.fill(0);
      seed?.fill(0);
    }
  }

  // ---------------- password change ----------------

  /** Re-seals what another part keeps under this key (a bot token not moved out yet), in the transaction of the change. Must not throw. */
  resealOther: ((reseal: (sealed: Uint8Array, aad: string) => Buffer) => void) | null = null;

  /**
   * New master password: new salt and header, and the phrase plus every wallet secret re-sealed under the
   * new key. Everything is written in one transaction (a crash leaves all-old or all-new) and the in-memory
   * key is swapped only after it commits. A locked vault stays locked. Passkey wraps hold the old key and can't
   * be re-wrapped without each authenticator, so they are removed in the same transaction; returns how many.
   */
  async changePassword(current: string, next: string): Promise<{ passkeysRemoved: number }> {
    const store = this.db();
    const oldKey = await openKey(current, this.requireHeader());
    let newKey: Buffer | null = null;
    try {
      const salt = randomBytes(16);
      newKey = await deriveKey(next, salt, KDF);

      // No await from here to the key swap: nothing can add a wallet sealed under the old key meanwhile.
      const header = newHeader(newKey, salt);
      const phrase = store.getKv<string>(SEED_KEY);
      const seedSealed = phrase === null ? null : reseal(oldKey, newKey, Buffer.from(phrase, "base64"), SEED_AAD).toString("base64");
      const wallets = store
        .listWallets()
        .flatMap((w) => (w.secret ? [{ id: w.id, secret: reseal(oldKey, newKey!, Buffer.from(w.secret), walletAad(w)) }] : []));
      const passkeysRemoved = store.getKv<unknown[]>(PASSKEYS_KEY)?.length ?? 0;
      store.transaction(() => {
        store.setKv(HEADER_KEY, header);
        if (seedSealed !== null) store.setKv(SEED_KEY, seedSealed);
        for (const w of wallets) store.setWalletSecret(w.id, w.secret);
        this.resealOther?.((sealed, aad) => reseal(oldKey, newKey!, Buffer.from(sealed), aad));
        if (passkeysRemoved > 0) store.setKv(PASSKEYS_KEY, []);
      });

      this.header = header;
      if (this.key) {
        this.key.fill(0);
        this.key = newKey;
        newKey = null;
      }
      return { passkeysRemoved };
    } finally {
      oldKey.fill(0);
      newKey?.fill(0);
    }
  }

  // ---------------- backup ----------------

  /** Ciphertexts and the KDF header only. The password is checked first so a stolen session can't pull the file. */
  async exportBackup(password: string): Promise<VaultBackup> {
    const store = this.db();
    const header = this.requireHeader();
    (await openKey(password, header)).fill(0);
    return {
      format: VAULT_BACKUP_FORMAT,
      version: 1,
      createdAt: new Date().toISOString(),
      header: { ...header },
      seed: store.getKv<string>(SEED_KEY),
      wallets: store.listWallets().map((w) => ({
        id: w.id,
        chain: w.chain,
        address: w.address,
        label: w.label,
        role: w.role,
        secret: w.secret ? Buffer.from(w.secret).toString("base64") : null,
        derivationPath: w.derivationPath,
      })),
    };
  }

  /**
   * Adds a backup's keys. The backup's own password and header open it. An empty vault adopts the
   * backup's header as-is (same password afterwards); an existing, unlocked vault re-seals everything
   * under its current key. Wallets already present (chain + address) are skipped. Ids are kept unless
   * they collide; either way each secret is re-sealed against its final id so the AAD stays valid.
   * A backup is refused whole (nothing written) when its key stretching is weaker than ours or when a
   * wallet's key does not derive the address it is filed under.
   */
  async restoreBackup(backup: VaultBackup, password: string): Promise<RestoreResult> {
    const store = this.db();
    const backupHeader = parseHeader(backup.header);
    const locks = this.locks;
    const backupKey = await openKey(password, backupHeader);
    let adopted = false;
    try {
      // No await from here on: the checks and the write see the same vault state.
      const adopt = this.header === null;
      if (!adopt && !this.key) throw new VaultLockedError();
      const targetKey = adopt ? backupKey : this.key!;

      let seedSealed: string | null = null;
      let seedUsable = false;
      if (backup.seed !== null) {
        const theirs = openBackup(backupKey, backup.seed, SEED_AAD, "recovery phrase");
        const ownSealed = adopt ? null : store.getKv<string>(SEED_KEY);
        try {
          if (ownSealed === null) {
            seedSealed = seal(targetKey, theirs, SEED_AAD).toString("base64");
            seedUsable = true;
          } else {
            const ours = open(targetKey, Buffer.from(ownSealed, "base64"), SEED_AAD);
            seedUsable = ours.length === theirs.length && timingSafeEqual(ours, theirs);
            ours.fill(0);
          }
        } finally {
          theirs.fill(0);
        }
      }

      const existing = store.listWallets();
      const taken = new Set(existing.map((w) => `${w.chain}:${w.address}`));
      const ids = new Set(existing.map((w) => w.id));
      const rows: Parameters<Store["insertWallet"]>[0][] = [];
      let skipped = 0;
      for (const bw of backup.wallets) {
        const slot = `${bw.chain}:${bw.address}`;
        if (taken.has(slot)) {
          skipped++;
          continue;
        }
        taken.add(slot);
        // One that was removed comes back under the id its history has.
        const id = store.idForAddress(bw.chain, bw.address, ids.has(bw.id) ? undefined : bw.id);
        ids.add(id);
        let secret: Buffer | null = null;
        if (bw.secret !== null) {
          const plain = openBackup(backupKey, bw.secret, walletAad(bw), `key of wallet '${bw.label}'`);
          try {
            assertKeyOwnsAddress(bw, plain);
            secret = seal(targetKey, plain, walletAad({ id, chain: bw.chain, address: bw.address }));
          } finally {
            plain.fill(0);
          }
        }
        const index = bw.derivationPath === null ? null : indexFromPath(bw.derivationPath);
        // Derived wallets stay "seed" wallets only if their phrase is the one this vault holds.
        const fromSeed = secret !== null && index !== null && seedUsable;
        rows.push({
          id,
          chain: bw.chain,
          address: bw.address,
          label: bw.label,
          role: bw.role,
          secret,
          keySource: secret === null ? "watch" : fromSeed ? "seed" : "standalone",
          derivationPath: fromSeed ? bw.derivationPath : null,
          hdIndex: fromSeed ? index : null,
        });
      }

      store.transaction(() => {
        if (adopt) store.setKv(HEADER_KEY, backupHeader);
        if (seedSealed !== null) {
          store.setKv(SEED_KEY, seedSealed);
          store.setKv(BACKED_UP_KEY, true);
        }
        for (const row of rows) store.insertWallet(row);
      });

      if (adopt) {
        this.header = backupHeader;
        if (this.locks === locks) {
          this.key = backupKey;
          adopted = true;
        }
      }
      return { restored: rows.length, skipped, seedAdopted: seedSealed !== null };
    } finally {
      if (!adopted) backupKey.fill(0);
    }
  }

  // ---------------- internals ----------------

  private db(): Store {
    if (!this.store) throw new Error("Vault is not bound to a store");
    return this.store;
  }

  private requireHeader(): VaultHeader {
    if (!this.header) throw new VaultError("not_initialized", "Vault is not initialized");
    return this.header;
  }

  private storeSeed(mnemonic: string, backedUp: boolean): void {
    const store = this.db();
    if (!this.key) throw new VaultLockedError();
    if (store.getKv<string>(SEED_KEY) !== null) throw new VaultError("seed_exists", "A recovery phrase already exists");
    const plain = Buffer.from(mnemonic, "utf8");
    try {
      const sealed = seal(this.key, plain, SEED_AAD).toString("base64");
      store.transaction(() => {
        store.setKv(SEED_KEY, sealed);
        store.setKv(BACKED_UP_KEY, backedUp);
      });
    } finally {
      plain.fill(0);
    }
  }
}

const noSeed = () => new VaultError("no_seed", "No recovery phrase yet: create or import one first");

function newHeader(key: Buffer, salt: Buffer): VaultHeader {
  return { v: 1, kdf: "scrypt", ...KDF, salt: salt.toString("base64"), check: seal(key, CHECK_PLAINTEXT, "check").toString("base64") };
}

/** Derives the key for `password` and proves it against the header's sealed constant. */
async function openKey(password: string, header: VaultHeader): Promise<Buffer> {
  const key = await deriveKey(password, Buffer.from(header.salt, "base64"), header);
  if (!checkKey(key, header)) {
    key.fill(0);
    throw new VaultError("wrong_password", "Wrong master password");
  }
  return key;
}

/** True when `key` opens the header's sealed constant, i.e. it is this vault's master key. */
function checkKey(key: Buffer, header: VaultHeader): boolean {
  try {
    const plain = open(key, Buffer.from(header.check, "base64"), "check");
    return plain.length === CHECK_PLAINTEXT.length && timingSafeEqual(plain, CHECK_PLAINTEXT);
  } catch {
    return false;
  }
}

/** 32-byte wrapping key from an authenticator's PRF output (HKDF-SHA256, per-credential salt). */
function passkeyKek(prfOutput: Uint8Array, prfSalt: Uint8Array): Buffer {
  if (prfOutput.length !== 32) throw new VaultError("wrong_passkey", "Passkey returned no usable PRF output");
  return Buffer.from(hkdfSync("sha256", prfOutput, prfSalt, PASSKEY_KEK_INFO, 32));
}

/**
 * A backup is untrusted input: bound the scrypt cost it can ask for, from both sides. An empty vault adopts the
 * backup's header as its own, so a cheap one would silently weaken the master password's brute-force resistance.
 */
function parseHeader(raw: Record<string, unknown>): VaultHeader {
  const { v, kdf, n, r, p, salt, check } = raw;
  const positiveInt = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x > 0;
  const unsupported = () => new VaultError("bad_backup", "Unsupported backup header");
  if (v !== 1 || kdf !== "scrypt" || typeof salt !== "string" || typeof check !== "string") throw unsupported();
  if (!positiveInt(n) || !positiveInt(r) || !positiveInt(p)) throw unsupported();
  if (n < KDF.n || r < KDF.r || p < KDF.p) throw new VaultError("bad_backup", "Backup was sealed with weaker key stretching than this app accepts");
  if (n > MAX_KDF.n || r > MAX_KDF.r || p > MAX_KDF.p || (n & (n - 1)) !== 0) throw unsupported();
  return { v: 1, kdf: "scrypt", n, r, p, salt, check };
}

/** A restored wallet must be able to sign for the address it is listed under; otherwise the backup is forged or damaged. */
function assertKeyOwnsAddress(w: { chain: ChainKey; address: string; label: string }, key: Uint8Array): void {
  let derived: string | null;
  try {
    derived = addressOfSecret(w.chain, key);
  } catch {
    derived = null;
  }
  if (derived !== w.address) {
    throw new VaultError("bad_backup", `Backup is inconsistent: the key of wallet '${w.label}' does not belong to its address`);
  }
}

function openBackup(key: Buffer, sealedBase64: string, aad: string, what: string): Buffer {
  try {
    return open(key, Buffer.from(sealedBase64, "base64"), aad);
  } catch {
    throw new VaultError("bad_backup", `Backup is damaged: the ${what} cannot be decrypted`);
  }
}

function reseal(from: Buffer, to: Buffer, sealed: Buffer, aad: string): Buffer {
  const plain = open(from, sealed, aad);
  try {
    return seal(to, plain, aad);
  } finally {
    plain.fill(0);
  }
}

async function deriveKey(password: string, salt: Buffer, p: { n: number; r: number; p: number }): Promise<Buffer> {
  return scrypt(password.normalize("NFKC"), salt, 32, { N: p.n, r: p.r, p: p.p, maxmem: 256 * 1024 * 1024 });
}

/** Layout: version(1) | iv(12) | tag(16) | ciphertext */
export function seal(key: Buffer, plaintext: Uint8Array, aad: string): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  if (sealed[0] !== VERSION || sealed.length < 29) throw new Error("Unsupported or corrupt ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key, sealed.subarray(1, 13));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(sealed.subarray(13, 29));
  return Buffer.concat([decipher.update(sealed.subarray(29)), decipher.final()]);
}

export function walletAad(w: { id: string; chain: string; address: string }): string {
  return `wallet:${w.id}:${w.chain}:${w.address}`;
}
