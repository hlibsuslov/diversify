# Vault fixture written by v0.2.0

**Do not regenerate these files.** They prove that data written before the project was renamed from accrue to
diversify still opens. New files made by the current code would prove nothing. If
`test/vault/legacy-fixture.test.ts` fails, the change broke existing installations: fix the change, not the fixture.

## How it was made

On `main` at `5fc2859383a5a2beb6097e1004e7c368fe6301d5` (v0.2.0 plus one unrelated unreleased change), before any
rename, with `node apps/server/test/fixtures/v0.2.0/generate.ts`. The script uses the real `Vault` and `Store`
classes. It is kept for the record. The test reads only the saved files.

| File | What | How v0.2.0 stores it |
|---|---|---|
| `header.json` | Vault header for the master password `fixture-password-v0.2.0` (scrypt, sealed check constant) | settings key `vault` |
| `seed.json` | Sealed recovery phrase: the BIP-39 test vector `abandon … about` (AAD `seed`) | settings key `vault.seed` |
| `wallet.json` | One wallet, Ethereum account 0 of that phrase (`0x9858effd232b4033e47d90003d41ec34ecaeda94`), key sealed with `walletAad` | `wallets` row |
| `passkey.json` | Master key wrapped for a passkey (`wrapForPasskey`) with fixed `prfOutput`, `prfSalt` (hex) and `credentialId` | `wrapped` of a `vault.passkeys` record |
| `backup.json` | Backup file exported with `exportBackup`, as the panel downloads it. It was made by a second vault with the same phrase and wallet, whose master password is `fixture-backup-v0.2.0` (a backup opens with the password of the vault that exported it) | downloaded file |

These are test values only: the phrase is public, and no real funds are or were ever involved.

## What the test checks

`test/vault/legacy-fixture.test.ts`, against the current code:

- the vault unlocks with the password, and with the passkey wrap;
- the phrase opens to the same mnemonic, and the wallet key to the same address;
- the backup restores into an empty vault;
- a new backup still has `format: "accrue-vault-backup"`.

The frozen identifiers this depends on (`accrue-vault-check-v1`, `accrue/vault-kek/v1`, `accrue-vault-backup`) are
listed in `apps/server/src/vault/vault.ts` and `packages/shared/src/api.ts`.
