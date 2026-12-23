import { rmSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ABANDON, addressOfSealedKey, addWallet, boot, importSeed, initVault, OTHER_PASSWORD, PASSWORD } from "./helpers.ts";
import { EVM1, EVM1_KEY, type SeedPhrase, type RevealedKey, rigs, fresh, derive, audit, hex, snapshotState } from "./vault.setup.ts";

// The master password change; the fixtures are vault.setup.ts.

describe("master password change", () => {
  it("re-seals the phrase and every wallet; the old password stops working", async () => {
    const rig = await fresh({ seed: ABANDON });
    const evm = await derive(rig, "ethereum");
    await derive(rig, "solana");
    await addWallet(rig, { mode: "generate", chain: "mock" });
    await addWallet(rig, { mode: "watch", chain: "mock", address: `0x${"ef".repeat(20)}` });
    const before = new Map(rig.wallets().map((w) => [w.id, w.secret ? hex(w.secret) : null]));
    const oldHeader = rig.app.store.getKv("vault");

    const res = await rig.call("POST", "/api/vault/password", { current: PASSWORD, next: OTHER_PASSWORD });
    expect(res).toMatchObject({ status: 200, body: { ok: true } });

    expect(rig.app.store.getKv("vault")).not.toEqual(oldHeader);
    for (const w of rig.wallets()) {
      if (before.get(w.id) === null) expect(w.secret).toBeNull();
      else {
        expect(hex(w.secret!)).not.toBe(before.get(w.id)); // fresh ciphertext
        expect(await addressOfSealedKey(rig.app, w)).toBe(w.address); // under the swapped in-memory key
      }
    }

    // The same key bytes come back out: the wallet still signs as the same account.
    const key = await rig.call<RevealedKey>("POST", `/api/wallets/${evm.id}/reveal`, { password: OTHER_PASSWORD });
    expect(key.body.privateKey).toBe(EVM1_KEY);
    expect((await rig.call("POST", `/api/wallets/${evm.id}/reveal`, { password: PASSWORD })).status).toBe(401);

    rig.app.vault.lock();
    expect((await rig.call("POST", "/api/vault/unlock", { password: PASSWORD })).status).toBe(401);
    expect((await rig.call("POST", "/api/vault/unlock", { password: OTHER_PASSWORD })).status).toBe(200);
    for (const w of rig.wallets().filter((x) => x.secret)) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);

    expect((await rig.call<SeedPhrase>("POST", "/api/vault/seed/reveal", { password: OTHER_PASSWORD })).body.mnemonic).toBe(ABANDON);
    expect(audit(rig).map((e) => e.message)).toContain("Master password changed");
  });

  it("rejects a wrong current password and changes nothing", async () => {
    const rig = await fresh({ seed: ABANDON });
    await derive(rig, "ethereum");
    const snapshot = snapshotState(rig);

    const res = await rig.call("POST", "/api/vault/password", { current: "definitely not it", next: OTHER_PASSWORD });
    expect(res).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    expect(snapshotState(rig)).toEqual(snapshot);

    const short = await rig.call("POST", "/api/vault/password", { current: PASSWORD, next: "short" });
    expect(short.status).toBe(400);
    expect(snapshotState(rig)).toEqual(snapshot);
  });

  it("is all-or-nothing: a failure mid-write leaves the old password, phrase and keys intact", async () => {
    const rig = await fresh({ seed: ABANDON });
    await derive(rig, "ethereum");
    await derive(rig, "solana");
    await addWallet(rig, { mode: "generate", chain: "mock" });
    const snapshot = snapshotState(rig);

    // Crash on the second wallet write: by then the new header and phrase are already inside the transaction.
    const real = rig.app.store.setWalletSecret.bind(rig.app.store);
    let writes = 0;
    const spy = vi.spyOn(rig.app.store, "setWalletSecret").mockImplementation((id, secret) => {
      if (++writes === 2) throw new Error("simulated crash");
      real(id, secret);
    });
    await expect(rig.app.vault.changePassword(PASSWORD, OTHER_PASSWORD)).rejects.toThrow("simulated crash");
    expect(writes).toBe(2);
    expect(snapshotState(rig)).toEqual(snapshot);

    // The in-memory key is still the old one, and so is what a restart would unlock.
    expect(rig.app.vault.unlocked).toBe(true);
    for (const w of rig.wallets()) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);
    rig.app.vault.lock();
    await expect(rig.app.vault.unlock(OTHER_PASSWORD)).rejects.toThrow("Wrong master password");
    await rig.app.vault.unlock(PASSWORD);
    expect(await rig.app.vault.revealSeed(PASSWORD)).toBe(ABANDON);

    // And the same change goes through once the fault is gone.
    spy.mockRestore();
    await rig.app.vault.changePassword(PASSWORD, OTHER_PASSWORD);
    rig.app.vault.lock();
    await expect(rig.app.vault.unlock(PASSWORD)).rejects.toThrow("Wrong master password");
    await rig.app.vault.unlock(OTHER_PASSWORD);
    for (const w of rig.wallets()) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);
  });

  it("a lock that comes while an unlock derives its key wins", async () => {
    const rig = await fresh();
    rig.app.vault.lock();
    const unlocking = rig.app.vault.unlock(PASSWORD);
    rig.app.vault.lock();
    await expect(unlocking).rejects.toThrow("locked");
    expect(rig.app.vault.unlocked).toBe(false);
    await rig.app.vault.unlock(PASSWORD);
    expect(rig.app.vault.unlocked).toBe(true);
  });

  it("created twice at once: one of them counts, and its password opens it", async () => {
    const { vault } = (await fresh({ vault: false })).app;
    const first = vault.init(PASSWORD).then(() => PASSWORD);
    vault.lock();
    const second = vault.init(OTHER_PASSWORD).then(() => OTHER_PASSWORD);
    const done = (await Promise.allSettled([first, second])).flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    expect(done).toHaveLength(1);
    vault.lock();
    await vault.unlock(done[0]!);
    expect(vault.unlocked).toBe(true);
  });

  it("a lock that comes while the vault is created or restored wins too", async () => {
    const [rig, other] = [await fresh({ vault: false }), await fresh({ seed: ABANDON })];
    const creating = rig.app.vault.init(PASSWORD);
    rig.app.vault.lock();
    await creating;
    expect(rig.app.vault).toMatchObject({ initialized: true, unlocked: false });
    const target = await fresh({ vault: false });
    const restoring = target.app.vault.restoreBackup(await other.app.vault.exportBackup(PASSWORD), PASSWORD);
    target.app.vault.lock();
    await restoring;
    expect(target.app.vault).toMatchObject({ initialized: true, unlocked: false });
    await target.app.vault.unlock(PASSWORD);
    expect(target.app.vault.unlocked).toBe(true);
  });

  it.each([
    ["a locked", true],
    ["an unlocked", false],
  ])("an unlock of %s vault with the old password that overlaps the change doesn't bring the old key back", async (_name, locked) => {
    const rig = await fresh({ seed: ABANDON });
    await derive(rig, "ethereum");
    const { vault, store } = rig.app;
    if (locked) vault.lock();
    // It reads the header while the change is being written, and has its key once the change is done.
    let unlock: Promise<void> | null = null;
    const real = store.transaction.bind(store);
    const spy = vi.spyOn(store, "transaction").mockImplementation((fn) => {
      unlock ??= vault.unlock(PASSWORD);
      unlock.catch(() => undefined);
      return real(fn);
    });
    await vault.changePassword(PASSWORD, OTHER_PASSWORD);
    spy.mockRestore();
    await expect(unlock).rejects.toThrow("Wrong master password");
    expect(vault.unlocked).toBe(!locked);
    if (locked) await vault.unlock(OTHER_PASSWORD);
    for (const w of rig.wallets()) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);
  });

  it("the old password proves nothing once the change is done", async () => {
    const { vault, store } = (await fresh({ seed: ABANDON })).app;
    let check: Promise<void> | null = null;
    const real = store.transaction.bind(store);
    const spy = vi.spyOn(store, "transaction").mockImplementation((fn) => {
      check ??= vault.verifyPassword(PASSWORD);
      check.catch(() => undefined);
      return real(fn);
    });
    await vault.changePassword(PASSWORD, OTHER_PASSWORD);
    spy.mockRestore();
    await expect(check).rejects.toThrow("Wrong master password");
  });

  it("keeps a locked vault locked", async () => {
    const rig = await fresh({ seed: ABANDON });
    await derive(rig, "ethereum");
    rig.app.vault.lock();
    expect((await rig.call("POST", "/api/vault/password", { current: PASSWORD, next: OTHER_PASSWORD })).status).toBe(200);
    expect(rig.app.vault.unlocked).toBe(false);
    await rig.app.vault.unlock(OTHER_PASSWORD);
    for (const w of rig.wallets()) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);
  });

  it("survives a restart: the new header is what is on disk", async () => {
    const first = await boot();
    try {
      await initVault(first);
      await importSeed(first);
      await derive(first, "ethereum");
      await first.call("POST", "/api/vault/password", { current: PASSWORD, next: OTHER_PASSWORD });
      await first.server.close();
      first.app.stop();

      const second = await boot(first.dir);
      rigs.push(second);
      expect(second.app.vault.unlocked).toBe(false);
      expect(second.app.vault.hasSeed).toBe(true);
      await expect(second.app.vault.unlock(PASSWORD)).rejects.toThrow("Wrong master password");
      await second.app.vault.unlock(OTHER_PASSWORD);
      expect(await addressOfSealedKey(second.app, second.wallets()[0]!)).toBe(EVM1);
      expect(await second.app.vault.revealSeed(OTHER_PASSWORD)).toBe(ABANDON);
    } finally {
      await Promise.all(rigs.splice(0).map((r) => r.close()));
      rmSync(first.dir, { recursive: true, force: true });
    }
  });
});
