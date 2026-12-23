import { VaultBackup, type VaultStatus } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { walletAad } from "../../src/vault/vault.ts";
import { ABANDON, addressOfSealedKey, addWallet, importSeed, LEGAL, OTHER_PASSWORD, PASSWORD, type Rig } from "./helpers.ts";
import { EVM3, EVM1_KEY, fresh, derive, audit } from "./vault.setup.ts";

// Backup and restore; the fixtures are vault.setup.ts.

describe("backup and restore", () => {
  /** Vault with a phrase, derived wallets on three chains, a standalone key and a watch-only address. */
  async function source(): Promise<{ rig: Rig; backup: VaultBackup }> {
    const rig = await fresh({ seed: ABANDON });
    await derive(rig, "ethereum");
    await derive(rig, "ethereum");
    await derive(rig, "solana");
    await derive(rig, "mock");
    await addWallet(rig, { mode: "generate", chain: "mock", label: "standalone" });
    await addWallet(rig, { mode: "watch", chain: "mock", address: `0x${"12".repeat(20)}`, label: "watched" });
    const res = await rig.call<VaultBackup>("POST", "/api/vault/backup", { password: PASSWORD });
    expect(res.status).toBe(200);
    return { rig, backup: res.body };
  }

  it("exports ciphertexts only, and only for the right password", async () => {
    const { rig, backup } = await source();
    expect(VaultBackup.safeParse(backup).success).toBe(true);
    expect(backup).toMatchObject({ format: "accrue-vault-backup", version: 1 });
    expect(backup.wallets).toHaveLength(6);
    expect(backup.seed).not.toBeNull();

    const text = JSON.stringify(backup);
    for (const secret of [ABANDON, "abandon", EVM1_KEY.slice(2), PASSWORD]) expect(text).not.toContain(secret);

    const wrong = await rig.call("POST", "/api/vault/backup", { password: "definitely not it" });
    expect(wrong).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(audit(rig).map((e) => e.message)).toEqual(expect.arrayContaining(["Vault backup exported", "Vault backup refused: wrong password"]));
  });

  it("restores into a fresh app: same password, phrase, wallets and derivation state", async () => {
    const { rig: a, backup } = await source();
    const b = await fresh({ vault: false });

    const res = await b.call<VaultStatus>("POST", "/api/vault/restore", { backup, password: PASSWORD });
    expect(res).toMatchObject({
      status: 200,
      body: { initialized: true, unlocked: true, hasSeed: true, seedBackedUp: true, derivedWallets: 4, importedWallets: 1 },
    });
    expect(b.app.store.getKv("vault")).toEqual(backup.header); // header adopted as-is

    const byAddress = (rig: Rig) =>
      Object.fromEntries(
        rig.wallets().map((w) => [w.address, { id: w.id, source: w.keySource, path: w.derivationPath, hd: w.hdIndex, label: w.label, role: w.role }]),
      );
    expect(byAddress(b)).toEqual(byAddress(a));
    for (const w of b.wallets().filter((x) => x.secret)) expect(await addressOfSealedKey(b.app, w)).toBe(w.address);

    b.app.vault.lock();
    await b.app.vault.unlock(PASSWORD);
    expect(await b.app.vault.revealSeed(PASSWORD)).toBe(ABANDON);

    // Derivation carries on where the source stopped (it derived indexes 1 and 2): the account at index 3.
    expect((await derive(b, "ethereum")).address).toBe(EVM3);
    expect(audit(b)[0]).toMatchObject({ message: "Vault restored from backup", data: { restored: 6, skipped: 0, seedAdopted: true } });
  });

  it("refuses a wrong backup password and a damaged backup without writing anything", async () => {
    const { backup } = await source();
    const b = await fresh({ vault: false });

    const wrong = await b.call("POST", "/api/vault/restore", { backup, password: "definitely not it" });
    expect(wrong).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(b.app.vault.initialized).toBe(false);

    const damaged = structuredClone(backup);
    const target = damaged.wallets.find((w) => w.secret)!;
    const secret = Buffer.from(target.secret!, "base64");
    secret[secret.length - 1]! ^= 0xff;
    target.secret = secret.toString("base64");
    const res = await b.call("POST", "/api/vault/restore", { backup: damaged, password: PASSWORD });
    expect(res).toMatchObject({ status: 400, body: { error: "bad_backup" } });
    expect(b.app.vault.initialized).toBe(false);
    expect(b.wallets()).toHaveLength(0);
    expect(b.app.store.getKv("vault")).toBeNull();

    const hostile = structuredClone(backup);
    hostile.header = { ...hostile.header, n: 2 ** 30 };
    expect((await b.call("POST", "/api/vault/restore", { backup: hostile, password: PASSWORD })).status).toBe(400);
  });

  it("refuses a backup whose key stretching is weaker than the app's own, before any key is derived", async () => {
    const { backup } = await source();
    const b = await fresh({ vault: false });
    const restore = (header: Record<string, unknown>) =>
      b.app.vault.restoreBackup({ ...structuredClone(backup), header: { ...backup.header, ...header } }, PASSWORD);

    // bad_backup, not wrong_password: a header that would derive a different key is turned away before that happens.
    for (const weak of [{ n: 2 ** 14 }, { n: 2 ** 16 }, { r: 1 }, { n: 2 ** 14, r: 1 }]) {
      await expect(restore(weak), JSON.stringify(weak)).rejects.toMatchObject({ code: "bad_backup", message: expect.stringContaining("weaker") });
    }
    // Junk shapes and anything past the cost ceiling stay refused too.
    for (const odd of [{ p: 0 }, { n: 3 * 2 ** 16 }, { n: "131072" }, { r: 16 }, { p: 5 }]) {
      await expect(restore(odd), JSON.stringify(odd)).rejects.toMatchObject({ code: "bad_backup" });
    }
    expect(b.app.vault.initialized).toBe(false);
    expect(b.app.store.getKv("vault")).toBeNull();

    const cheap = structuredClone(backup);
    cheap.header = { ...cheap.header, n: 2 ** 16 };
    expect(await b.call("POST", "/api/vault/restore", { backup: cheap, password: PASSWORD })).toMatchObject({ status: 400, body: { error: "bad_backup" } });
  });

  it("refuses a backup holding a key that does not derive its wallet's address, and writes nothing", async () => {
    const { rig: a, backup } = await source();
    const b = await fresh({ vault: false });
    const reseal = (w: VaultBackup["wallets"][number], key: Uint8Array) => {
      w.secret = Buffer.from(a.app.vault.encrypt(key, walletAad(w))).toString("base64");
    };

    // The source vault shares the backup's master key, so each forged ciphertext is perfectly valid: only key and address disagree.
    for (const chain of ["ethereum", "solana", "mock"] as const) {
      const forged = structuredClone(backup);
      const target = forged.wallets.find((w) => w.chain === chain && w.secret)!;
      reseal(target, a.app.chains.get(chain).generateKey().secret);
      await expect(b.app.vault.restoreBackup(forged, PASSWORD), chain).rejects.toMatchObject({
        code: "bad_backup",
        message: expect.stringContaining(`'${target.label}'`),
      });
    }

    // The right key filed under another (valid-looking) address, re-sealed so the AAD matches: still caught.
    const swapped = structuredClone(backup);
    const moved = swapped.wallets.find((w) => w.chain === "mock" && w.secret)!;
    const key = await a.app.vault.withSecret(Buffer.from(moved.secret!, "base64"), walletAad(moved), (k) => Uint8Array.from(k));
    moved.address = `0x${"ab".repeat(20)}`;
    reseal(moved, key);
    expect(await b.call("POST", "/api/vault/restore", { backup: swapped, password: PASSWORD })).toMatchObject({ status: 400, body: { error: "bad_backup" } });

    expect(b.app.vault.initialized).toBe(false);
    expect(b.wallets()).toHaveLength(0);
    expect(b.app.store.getKv("vault")).toBeNull();

    // The untouched backup still restores, so the refusals above were the checks and not a broken fixture.
    expect((await b.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    expect(b.wallets()).toHaveLength(6);
  });

  it("into an existing vault keeps its header and adopts the backup's phrase and wallets", async () => {
    const { rig: a, backup } = await source();
    const d = await fresh();
    await addWallet(d, { mode: "generate", chain: "mock", label: "mine" });
    const header = d.app.store.getKv("vault");

    expect((await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    expect(d.app.store.getKv("vault")).toEqual(header); // its own header and password stay
    expect(d.wallets()).toHaveLength(7);
    expect(audit(d)[0]?.data).toMatchObject({ restored: 6, skipped: 0, seedAdopted: true });
    expect(d.wallets().filter((w) => w.keySource === "seed")).toHaveLength(4);
    for (const w of d.wallets().filter((x) => x.secret)) expect(await addressOfSealedKey(d.app, w)).toBe(w.address);

    d.app.vault.lock();
    await expect(d.app.vault.unlock("definitely not it")).rejects.toThrow("Wrong master password");
    await d.app.vault.unlock(PASSWORD);
    expect(await d.app.vault.revealSeed(PASSWORD)).toBe(ABANDON);

    // Running it again changes nothing: every wallet is already there.
    expect((await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    expect(d.wallets()).toHaveLength(7);
    expect(audit(d)[0]?.data).toMatchObject({ restored: 0, skipped: 6, seedAdopted: false });
    expect(a.wallets()).toHaveLength(6); // the source is untouched
  });

  it("restores into a vault with a different password than the backup", async () => {
    const { backup } = await source();
    const d = await fresh();
    await importSeed(d, LEGAL);
    await d.call("POST", "/api/vault/password", { current: PASSWORD, next: OTHER_PASSWORD });

    expect((await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    for (const w of d.wallets().filter((x) => x.secret)) expect(await addressOfSealedKey(d.app, w)).toBe(w.address);
    d.app.vault.lock();
    await expect(d.app.vault.unlock(PASSWORD)).rejects.toThrow("Wrong master password");
    await d.app.vault.unlock(OTHER_PASSWORD);
  });

  it("keeps a different phrase of its own and imports the backup's derived wallets as standalone keys", async () => {
    const { backup } = await source();
    const d = await fresh({ seed: LEGAL });
    const own = await derive(d, "ethereum");

    expect((await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    expect(audit(d)[0]?.data).toMatchObject({ restored: 6, seedAdopted: false });
    expect(await d.app.vault.revealSeed(PASSWORD)).toBe(LEGAL);

    const restored = d.wallets().filter((w) => w.id !== own.id);
    expect(restored.filter((w) => w.keySource === "seed")).toHaveLength(0);
    expect(restored.filter((w) => w.keySource === "standalone")).toHaveLength(5);
    expect(restored.every((w) => w.derivationPath === null && w.hdIndex === null)).toBe(true);
    for (const w of d.wallets().filter((x) => x.secret)) expect(await addressOfSealedKey(d.app, w)).toBe(w.address);
    expect((await derive(d, "ethereum")).derivationPath).toBe("m/44'/60'/0'/0/2"); // its own counter is untouched
  });

  it("gives a restored wallet a new id when the old one is taken, and the key still opens", async () => {
    const { backup } = await source();
    const d = await fresh();
    const clash = backup.wallets.find((w) => w.secret)!;
    d.app.store.insertWallet({ id: clash.id, chain: "mock", address: `0x${"99".repeat(20)}`, label: "squatter", role: "deposit", secret: null });

    expect((await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).status).toBe(200);
    const moved = d.wallets().find((w) => w.address === clash.address)!;
    expect(moved.id).not.toBe(clash.id);
    expect(await addressOfSealedKey(d.app, moved)).toBe(moved.address);
    expect(d.wallets().find((w) => w.id === clash.id)?.label).toBe("squatter");
  });

  it("needs an unlocked vault when one already exists", async () => {
    const { backup } = await source();
    const d = await fresh();
    d.app.vault.lock();
    expect(await d.call("POST", "/api/vault/restore", { backup, password: PASSWORD })).toMatchObject({ status: 423, body: { error: "vault_locked" } });
    expect(d.wallets()).toHaveLength(0);
  });
});
