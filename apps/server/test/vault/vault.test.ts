import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { CHAINS, normalizeAsset, type Strategy, VaultBackup, type VaultStatus, type Wallet } from "@diversify/shared";
import { getBase58Encoder } from "@solana/kit";
import { privateKeyToAddress } from "viem/accounts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import type { WalletRow } from "../../src/db/store.ts";
import { derivationPath, deriveEvmKey, mnemonicToSeed } from "../../src/vault/hd.ts";
import { walletAad } from "../../src/vault/vault.ts";
import { ABANDON, addressOfSealedKey, addWallet, boot, importSeed, initVault, LEGAL, OTHER_PASSWORD, PASSWORD, type Rig } from "./helpers.ts";

const EVM0 = "0x9858effd232b4033e47d90003d41ec34ecaeda94";
const EVM1 = "0x6fac4d18c912343bf86fa7049364dd4e424ab9c0";
const EVM2 = "0xb6716976a3ebe8d39aceb04372f22ff8e6802d7a";
const EVM3 = "0xf3f50213c1d2e255e4b2bad430f8a38eef8d718e";
const EVM0_KEY = "0x1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727";
const EVM1_KEY = "0x9a983cb3d832fbde5ab49d692b7a8bf5b5d232479c99333d0fc8e1d21f1b55b6";
const SOL0 = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const SOL1 = "Hh8QwFUA6MtVu1qAoq12ucvFHNwCcVTV7hpWjeY1Hztb";
const SOL2 = "7WktogJEd2wQ9eH2oWusmcoFTgeYi6rS632UviTBJ2jm";
/** First 32 bytes (the ed25519 seed) of the Solana key at index 1. */
const SOL1_SEED = "ba5e7b6e3680b4eb81db8e54c8e466b2e9a899355888403355d858ab985d2fc4";

type SeedPhrase = { mnemonic: string };
type RevealedKey = { privateKey: string; format: "hex" | "base58" };

const rigs: Rig[] = [];
/** A booted app. By default its vault is created (and unlocked); `seed` also imports that phrase. */
async function fresh(opts: { vault?: boolean; seed?: string } = {}): Promise<Rig> {
  const rig = await boot();
  rigs.push(rig);
  if (opts.vault !== false) await initVault(rig);
  if (opts.seed !== undefined) await importSeed(rig, opts.seed);
  return rig;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(rigs.splice(0).map((r) => r.close()));
});

const derive = (rig: Rig, chain: string) => addWallet(rig, { mode: "derive", chain });
const audit = (rig: Rig) => rig.app.store.listEvents({ type: "vault.audit", limit: 100 });
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

describe("derive mode", () => {
  it("creates sequential addresses for evm, solana and mock, each chain counting from one: index 0 is never handed out", async () => {
    const rig = await fresh({ seed: ABANDON });

    const evm = [await derive(rig, "ethereum"), await derive(rig, "ethereum"), await derive(rig, "ethereum")];
    expect(evm.map((w) => w.address)).toEqual([EVM1, EVM2, EVM3]);
    expect(evm.map((w) => w.derivationPath)).toEqual(["m/44'/60'/0'/0/1", "m/44'/60'/0'/0/2", "m/44'/60'/0'/0/3"]);

    const sol = [await derive(rig, "solana"), await derive(rig, "solana")];
    expect(sol.map((w) => w.address)).toEqual([SOL1, SOL2]);
    expect(sol.map((w) => w.derivationPath)).toEqual(["m/44'/501'/1'/0'", "m/44'/501'/2'/0'"]);

    // Mock addresses come from MockDriver.addressFromSecret over the EVM-path key.
    const seed = mnemonicToSeed(ABANDON);
    const mock = [await derive(rig, "mock"), await derive(rig, "mock")];
    expect(mock.map((w) => w.address)).toEqual([1, 2].map((i) => rig.app.chains.mock.addressFromSecret(deriveEvmKey(seed, i))));
    expect(mock.map((w) => w.derivationPath)).toEqual(["m/44'/60'/0'/0/1", "m/44'/60'/0'/0/2"]);

    for (const w of [...evm, ...sol, ...mock]) {
      expect(w.keySource).toBe("seed");
      expect(w.hasKey).toBe(true);
    }
    expect(
      rig
        .wallets()
        .filter((w) => w.chain === "ethereum")
        .map((w) => w.hdIndex),
    ).toEqual([1, 2, 3]);
    expect(
      rig
        .wallets()
        .filter((w) => w.chain === "solana")
        .map((w) => w.hdIndex),
    ).toEqual([1, 2]);
    for (const w of rig.wallets()) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);

    const status = await rig.call<VaultStatus>("GET", "/api/vault");
    expect(status.body).toMatchObject({ initialized: true, unlocked: true, hasSeed: true, derivedWallets: 7, importedWallets: 0 });
  });

  it("steps over an address that already exists as a standalone wallet", async () => {
    const rig = await fresh({ seed: ABANDON });
    await addWallet(rig, { mode: "import", chain: "ethereum", privateKey: EVM1_KEY });
    const w = await derive(rig, "ethereum");
    expect(w.address).toBe(EVM2);
    expect(w.derivationPath).toBe("m/44'/60'/0'/0/2");
  });

  it("needs a recovery phrase and an unlocked vault", async () => {
    const rig = await fresh();
    const none = await rig.call<{ error: string }>("POST", "/api/wallets", { mode: "derive", chain: "mock", label: "w" });
    expect(none).toMatchObject({ status: 409, body: { error: "no_seed" } });

    await importSeed(rig);
    rig.app.vault.lock();
    const locked = await rig.call<{ error: string }>("POST", "/api/wallets", { mode: "derive", chain: "mock", label: "w" });
    expect(locked).toMatchObject({ status: 423, body: { error: "vault_locked" } });
  });

  it("leaves generate, import and watch as standalone / watch wallets outside the phrase", async () => {
    const rig = await fresh({ seed: ABANDON });
    const generated = await addWallet(rig, { mode: "generate", chain: "mock" });
    const imported = await addWallet(rig, { mode: "import", chain: "ethereum", privateKey: EVM0_KEY });
    const watched = await addWallet(rig, { mode: "watch", chain: "mock", address: `0x${"ab".repeat(20)}` });
    expect([generated, imported, watched].map((w) => w.keySource)).toEqual(["standalone", "standalone", "watch"]);
    expect([generated, imported, watched].map((w) => w.derivationPath)).toEqual([null, null, null]);
    expect(imported.address).toBe(EVM0);
    expect(watched.hasKey).toBe(false);
    expect(rig.wallets().map((w) => w.hdIndex)).toEqual([null, null, null]);

    const dup = await rig.call<{ error: string }>("POST", "/api/wallets", { mode: "import", chain: "ethereum", label: "again", privateKey: EVM0_KEY });
    expect(dup).toMatchObject({ status: 409, body: { error: "duplicate" } });

    const status = await rig.call<VaultStatus>("GET", "/api/vault");
    expect(status.body).toMatchObject({ derivedWallets: 0, importedWallets: 2 });
  });

  it("generate mode works without any phrase", async () => {
    const rig = await fresh();
    const w = await addWallet(rig, { mode: "generate", chain: "mock" });
    expect(w).toMatchObject({ keySource: "standalone", hasKey: true });
    expect(await addressOfSealedKey(rig.app, rig.wallets()[0]!)).toBe(w.address);
  });
});

describe("index 0: no wallet at setup, never handed to a strategy, kept where it exists", () => {
  /** The "<Chain> deposits" wallet an older version created at index 0 when the phrase was set up, made the way it did. */
  function legacyDepositWallet(rig: Rig, chain: "ethereum" | "solana"): WalletRow {
    const id = randomUUID();
    const kind = CHAINS[chain].kind;
    const raw = rig.app.vault.deriveSecret(kind, 0);
    try {
      const address = normalizeAsset(chain, rig.app.chains.get(chain).addressFromSecret(raw));
      const secret = rig.app.vault.encrypt(raw, walletAad({ id, chain, address }));
      const label = `${CHAINS[chain].name} deposits`;
      return rig.app.store.insertWallet({
        id,
        chain,
        address,
        label,
        role: "deposit",
        secret,
        keySource: "seed",
        derivationPath: derivationPath(kind, 0),
        hdIndex: 0,
      });
    } finally {
      raw.fill(0);
    }
  }

  it("creating or importing the phrase adds no wallet on any chain, even when an older panel asks for deposit wallets", async () => {
    // Ethereum and Solana are enabled here: an older version gave each of them an index-0 wallet at this point.
    const made = await fresh();
    expect((await made.call("POST", "/api/vault/seed", { mode: "generate", words: 12, createDepositWallets: true })).status).toBe(200);
    const imported = await fresh();
    expect((await imported.call("POST", "/api/vault/seed", { mode: "import", mnemonic: ABANDON, createDepositWallets: true })).status).toBe(200);

    for (const rig of [made, imported]) {
      expect(rig.wallets()).toEqual([]);
      expect((await rig.call<Wallet[]>("GET", "/api/wallets")).body).toEqual([]);
      expect((await rig.call<VaultStatus>("GET", "/api/vault")).body).toMatchObject({ hasSeed: true, derivedWallets: 0 });
    }
  });

  it("gives the first strategy of a fresh vault the address at index 1", async () => {
    const rig = await fresh({ seed: ABANDON });
    // A strategy with a new address, as the panel makes it: derive the wallet, then create the strategy on it.
    const wallet = await derive(rig, "mock");
    const basket = await rig.call<{ id: string }>("POST", "/api/baskets", {
      name: "B",
      chain: "mock",
      items: [{ token: MOCK_TOKENS[1]!.address, weightBps: 10_000 }],
    });
    expect(basket.status, JSON.stringify(basket.body)).toBe(200);
    const strategy = await rig.call<Strategy>("POST", "/api/strategies", {
      name: "First",
      walletId: wallet.id,
      percentBps: 5000,
      allocation: { mode: "basket", basketId: basket.body.id },
    });
    expect(strategy.status, JSON.stringify(strategy.body)).toBe(200);

    const row = rig.app.store.getWallet(strategy.body.walletId)!;
    expect(row).toMatchObject({ hdIndex: 1, derivationPath: "m/44'/60'/0'/0/1" });
    expect(row.address).toBe(rig.app.chains.mock.addressFromSecret(deriveEvmKey(mnemonicToSeed(ABANDON), 1)));
  });

  it("keeps an index-0 wallet made by an older version as it was, and derives after it", async () => {
    const rig = await fresh({ seed: ABANDON });
    const legacy = [legacyDepositWallet(rig, "ethereum"), legacyDepositWallet(rig, "solana")];
    expect(legacy.map((w) => w.address)).toEqual([EVM0, SOL0]);
    const before = rig.wallets();

    const next = [await derive(rig, "ethereum"), await derive(rig, "solana")];
    expect(next.map((w) => w.address)).toEqual([EVM1, SOL1]);
    expect(next.map((w) => w.derivationPath)).toEqual(["m/44'/60'/0'/0/1", "m/44'/501'/1'/0'"]);

    // Same id, address, label, path, index and sealed key; the key still opens, and the wallet is listed with the others.
    const kept = rig.wallets().filter((w) => legacy.some((l) => l.id === w.id));
    expect(kept).toEqual(before);
    for (const w of kept) expect(await addressOfSealedKey(rig.app, w)).toBe(w.address);
    const listed = (await rig.call<Wallet[]>("GET", "/api/wallets")).body.map((w) => `${w.label} ${w.derivationPath}`);
    expect(listed.sort()).toEqual(["Ethereum deposits m/44'/60'/0'/0/0", "Solana deposits m/44'/501'/0'/0'", "w m/44'/501'/1'/0'", "w m/44'/60'/0'/0/1"]);
  });
});

describe("recovery phrase", () => {
  it("generates a phrase once, refuses a second one, and tracks the backup flag", async () => {
    const rig = await fresh();
    const made = await rig.call<SeedPhrase>("POST", "/api/vault/seed", { mode: "generate" });
    expect(made.status).toBe(200);
    expect(made.body.mnemonic.split(" ")).toHaveLength(24);
    expect((await rig.call<VaultStatus>("GET", "/api/vault")).body).toMatchObject({ hasSeed: true, seedBackedUp: false });

    const again = await rig.call<{ error: string }>("POST", "/api/vault/seed", { mode: "generate", words: 12 });
    expect(again).toMatchObject({ status: 409, body: { error: "seed_exists" } });

    const confirmed = await rig.call<VaultStatus>("POST", "/api/vault/seed/confirm-backup", {});
    expect(confirmed.body.seedBackedUp).toBe(true);

    // The generated phrase is the one that derives wallets.
    const w = await derive(rig, "ethereum");
    expect(w.address).toBe(addressFromPhrase(made.body.mnemonic));
  });

  it("generates 12-word phrases on request", async () => {
    const rig = await fresh();
    const made = await rig.call<SeedPhrase>("POST", "/api/vault/seed", { mode: "generate", words: 12 });
    expect(made.body.mnemonic.split(" ")).toHaveLength(12);
  });

  it("imports a valid phrase without echoing it, and rejects a bad checksum", async () => {
    const rig = await fresh();
    const bad = await rig.call<{ error: string }>("POST", "/api/vault/seed", { mode: "import", mnemonic: ABANDON.replace(/about$/, "abandon") });
    expect(bad).toMatchObject({ status: 400, body: { error: "bad_mnemonic" } });
    expect((await rig.call<VaultStatus>("GET", "/api/vault")).body.hasSeed).toBe(false);

    const ok = await rig.call<SeedPhrase>("POST", "/api/vault/seed", { mode: "import", mnemonic: `  ${ABANDON.toUpperCase()}  ` });
    expect(ok).toMatchObject({ status: 200, body: { mnemonic: "" } });
    expect((await rig.call<VaultStatus>("GET", "/api/vault")).body).toMatchObject({ hasSeed: true, seedBackedUp: true });
    expect((await derive(rig, "ethereum")).address).toBe(EVM1);
  });

  it("is stored sealed, never as plaintext", async () => {
    const rig = await fresh({ seed: ABANDON });
    const stored = JSON.stringify(rig.app.store.db.prepare("SELECT key, value FROM settings").all());
    expect(stored).toContain("vault.seed");
    expect(stored).not.toContain("abandon");
  });

  it("needs the vault unlocked, and a phrase to confirm", async () => {
    const rig = await fresh();
    expect(await rig.call("POST", "/api/vault/seed/confirm-backup", {})).toMatchObject({ status: 409, body: { error: "no_seed" } });
    rig.app.vault.lock();
    expect(await rig.call("POST", "/api/vault/seed", { mode: "generate" })).toMatchObject({
      status: 423,
      body: { error: "vault_locked" },
    });
  });
});

describe("reveal", () => {
  it("re-checks the master password even though the vault is unlocked", async () => {
    const rig = await fresh({ seed: ABANDON });
    expect(rig.app.vault.unlocked).toBe(true);

    const wrong = await rig.call<{ error: string }>("POST", "/api/vault/seed/reveal", { password: "definitely not it" });
    expect(wrong).toMatchObject({ status: 401, body: { error: "wrong_password" } });
    const right = await rig.call<SeedPhrase>("POST", "/api/vault/seed/reveal", { password: PASSWORD });
    expect(right).toMatchObject({ status: 200, body: { mnemonic: ABANDON } });
  });

  it("reveals EVM keys as 0x hex and Solana keys as 64-byte base58, only for the right password", async () => {
    const rig = await fresh({ seed: ABANDON });
    const evm = await derive(rig, "ethereum");
    const sol = await derive(rig, "solana");
    const watch = await addWallet(rig, { mode: "watch", chain: "mock", address: `0x${"cd".repeat(20)}` });

    const wrong = await rig.call("POST", `/api/wallets/${evm.id}/reveal`, { password: "definitely not it" });
    expect(wrong).toMatchObject({ status: 401, body: { error: "wrong_password" } });

    const e = await rig.call<RevealedKey>("POST", `/api/wallets/${evm.id}/reveal`, { password: PASSWORD });
    expect(e).toMatchObject({ status: 200, body: { format: "hex", privateKey: EVM1_KEY } });

    const s = await rig.call<RevealedKey>("POST", `/api/wallets/${sol.id}/reveal`, { password: PASSWORD });
    expect(s.body.format).toBe("base58");
    const bytes = Uint8Array.from(getBase58Encoder().encode(s.body.privateKey));
    expect(bytes).toHaveLength(64);
    expect(hex(bytes.slice(0, 32))).toBe(SOL1_SEED);
    expect(rig.app.chains.get("solana").addressFromSecret(bytes)).toBe(SOL1);

    expect(await rig.call("POST", `/api/wallets/${watch.id}/reveal`, { password: PASSWORD })).toMatchObject({ status: 409, body: { error: "watch_only" } });
  });

  it("writes an audit trail without any secret in it", async () => {
    const rig = await fresh({ seed: ABANDON });
    const evm = await derive(rig, "ethereum");
    await rig.call("POST", "/api/vault/seed/reveal", { password: "definitely not it" });
    await rig.call("POST", "/api/vault/seed/reveal", { password: PASSWORD });
    await rig.call("POST", `/api/wallets/${evm.id}/reveal`, { password: "definitely not it" });
    await rig.call("POST", `/api/wallets/${evm.id}/reveal`, { password: PASSWORD });

    const events = audit(rig);
    expect(events.map((e) => e.message).sort()).toEqual(
      [
        "Private key reveal refused: wrong password",
        "Recovery phrase imported",
        "Recovery phrase reveal refused: wrong password",
        "Recovery phrase revealed",
        "Wallet private key revealed",
      ].sort(),
    );
    expect(events.every((e) => e.level === "warn")).toBe(true);

    const everything = JSON.stringify(rig.app.store.listEvents({ limit: 500 }));
    expect(everything).not.toContain("abandon");
    expect(everything).not.toContain(EVM1_KEY.slice(2));
    expect(everything).not.toContain(PASSWORD);
    const revealed = events.find((e) => e.message === "Wallet private key revealed");
    expect(revealed?.data).toMatchObject({ walletId: evm.id, chain: "ethereum", address: EVM1 });
  });

  it("allows five attempts a minute on a sensitive route", async () => {
    const rig = await fresh({ seed: ABANDON });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await rig.call("POST", "/api/vault/seed/reveal", { password: "definitely not it" })).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("is closed to API keys, including read access to the vault status", async () => {
    const rig = await fresh({ seed: ABANDON });
    const w = await derive(rig, "ethereum");
    const key = (await rig.call<{ secret: string }>("POST", "/api/api-keys", { name: "bot", scope: "control" })).body.secret;
    const auth = { authorization: `Bearer ${key}` };

    for (const [method, url, body] of [
      ["POST", `/api/wallets/${w.id}/reveal`, { password: PASSWORD }],
      ["POST", "/api/vault/seed/reveal", { password: PASSWORD }],
      ["POST", "/api/vault/backup", { password: PASSWORD }],
      ["POST", "/api/vault/password", { current: PASSWORD, next: OTHER_PASSWORD }],
      ["GET", "/api/vault", undefined],
    ] as const) {
      expect((await rig.call(method, url, body, auth)).status, url).toBe(403);
    }
  });
});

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

/** Everything a half-finished password change could have touched. */
function snapshotState(rig: Rig) {
  return {
    header: rig.app.store.getKv("vault"),
    seed: rig.app.store.getKv("vault.seed"),
    secrets: rig.wallets().map((w) => [w.id, w.secret ? hex(w.secret) : null]),
  };
}

/** The Ethereum address of the first account a strategy can get from this phrase (index 1; index 0 is reserved). */
function addressFromPhrase(mnemonic: string): string {
  return privateKeyToAddress(`0x${hex(deriveEvmKey(mnemonicToSeed(mnemonic), 1))}`).toLowerCase();
}
