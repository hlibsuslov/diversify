import { VAULT_BACKUP_FORMAT } from "@diversify/shared";
import { describe, expect, it } from "vitest";
import { readBackupFile } from "../src/features/wallets/security/backup-file.ts";
import { credentialTail, sharedNameIds } from "../src/features/wallets/security/passkey-model.ts";

const backup = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: VAULT_BACKUP_FORMAT,
    version: 1,
    createdAt: "2026-12-01T10:00:00.000Z",
    header: { kdf: "scrypt" },
    seed: "c2VhbGVk",
    wallets: [
      { id: "w1", chain: "ethereum", address: "0xabc", label: "Main", role: "deposit", secret: "c2Vj", derivationPath: "m/44'/60'/0'/0/0" },
      { id: "w2", chain: "ethereum", address: "0xdef", label: "Watch", role: "deposit", secret: null, derivationPath: null },
    ],
    ...extra,
  });

describe("readBackupFile", () => {
  it("accepts a version 1 backup and summarises it without decrypting anything", () => {
    const check = readBackupFile(backup());
    expect(check.ok).toBe(true);
    if (check.ok) expect(check.summary).toEqual({ createdAt: "2026-12-01T10:00:00.000Z", wallets: 2, withKeys: 1, hasPhrase: true });
  });

  it("says when a backup has no recovery phrase", () => {
    const check = readBackupFile(backup({ seed: null }));
    expect(check.ok && check.summary.hasPhrase).toBe(false);
  });

  it("tells a broken file, a foreign file and a newer version apart", () => {
    expect(readBackupFile("{not json")).toEqual({ ok: false, problem: "json" });
    expect(readBackupFile(JSON.stringify({ hello: "world" }))).toEqual({ ok: false, problem: "format" });
    expect(readBackupFile("null")).toEqual({ ok: false, problem: "format" });
    expect(readBackupFile(backup({ version: 2 }))).toEqual({ ok: false, problem: "version" });
    expect(readBackupFile(backup({ wallets: "nope" }))).toEqual({ ok: false, problem: "format" });
  });
});

describe("passkeys with the same name", () => {
  it("marks every passkey whose name another one shares, ignoring case and spaces", () => {
    const list = [
      { id: "a", name: "YubiKey" },
      { id: "b", name: " yubikey " },
      { id: "c", name: "Laptop" },
    ];
    expect([...sharedNameIds(list)].sort()).toEqual(["a", "b"]);
    expect(sharedNameIds([{ id: "x", name: "One" }]).size).toBe(0);
    expect(sharedNameIds([]).size).toBe(0);
  });

  it("shows the last six characters of the credential id", () => {
    expect(credentialTail("mK3vT9qXc1Yb7LpA2dZr")).toBe("pA2dZr");
    expect(credentialTail("abc")).toBe("abc");
  });
});
