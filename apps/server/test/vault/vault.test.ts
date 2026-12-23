import { randomUUID } from "node:crypto";
import { CHAINS, normalizeAsset, type Strategy, type VaultStatus, type Wallet } from "@diversify/shared";
import { getBase58Encoder } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { MOCK_TOKENS } from "../../src/chains/mock/driver.ts";
import type { WalletRow } from "../../src/db/store.ts";
import { derivationPath, deriveEvmKey, mnemonicToSeed } from "../../src/vault/hd.ts";
import { walletAad } from "../../src/vault/vault.ts";
import { ABANDON, addressOfSealedKey, addWallet, importSeed, OTHER_PASSWORD, PASSWORD, type Rig } from "./helpers.ts";
import {
  EVM0,
  EVM1,
  EVM2,
  EVM3,
  EVM0_KEY,
  EVM1_KEY,
  SOL0,
  SOL1,
  SOL2,
  SOL1_SEED,
  type SeedPhrase,
  type RevealedKey,
  fresh,
  derive,
  audit,
  hex,
  addressFromPhrase,
} from "./vault.setup.ts";

// Password change and backup are in vault-password.test.ts and vault-backup.test.ts: files of their own run side by side.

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
