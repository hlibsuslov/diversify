# ADR 0001: Unlocking the vault without typing the master password

- Status: accepted (option B, device-bound passkeys only); option A rejected; option C deferred
- Date: 2026-12-10
- Scope: `apps/server/src/vault/**`, `apps/server/src/api/routes-passkeys.ts`, the unlock screen and the Security page

## Context

After every restart the vault is locked: the master key is `scrypt(password, salt)` and lives only in memory
(`vault.ts`). The owner already signs in with a wallet signature (session cookie), and then has to type the
master password to unlock. The owner asked whether a passkey or a wallet proof could replace typing the
password, **on the condition that it adds no security threat**. If it does, it must not be added.

What the password protects today:

- **Database theft (offline).** The sealed keys plus the header are useless without the password; the only
  attack is scrypt brute force against the password (N=2^17, r=8: costly, but bounded by password entropy).
- **Panel access (online).** Unlock needs an owner session (wallet signature) *and* the password; unlock is
  rate limited (20/min) and failures are logged.
- **Secret-revealing actions** (phrase, private keys, backup, password change) re-check the password itself,
  so an unlocked vault plus a stolen session still cannot exfiltrate keys.

Any new unlock path is an *alternative* to the password (OR, not AND), so the vault becomes as weak as the
weakest path. A new path is acceptable only if, against each threat above, it is at least as strong as a
good password and it never leaves the secret that opens the vault anywhere the password would not be.

## Options

### A. Unlock by wallet signature (signature used as key material)

Idea: the owner signs a fixed message with the sign-in wallet; `KDF(signature)` wraps the master key.

- **A signature is not a secret.** Its whole purpose is to be shown to others. Any site, dApp or
  phishing page that gets the owner to sign the same bytes obtains the vault key. EIP-4361 text can be
  displayed by a malicious page; a wallet does not know which signature is "the vault key".
- **Determinism is not guaranteed.** ECDSA (secp256k1) is deterministic only under RFC 6979; hardware and
  MPC/smart-contract wallets (ERC-1271, Safe, passkey wallets) produce non-deterministic or non-reproducible
  signatures, so the owner could lose the vault. Ed25519 (Solana) is deterministic, but the first point still
  applies, and wallets increasingly refuse or rewrite raw `signMessage` payloads.
- **No user verification and no origin binding.** A wallet signature carries no proof of origin; the
  message text can claim any domain. Replay of the exact message gives the exact key, forever, with no
  revocation short of changing the password.
- **It merges two factors into one.** Today sign-in (wallet) and unlock (password) are independent. Making
  the wallet also unlock the vault means one compromised wallet (or one signature phished from it) yields
  both the session and the keys.

**Rejected.** It strictly weakens the vault.

### B. WebAuthn passkey with the PRF extension wrapping the master key

The authenticator holds a per-credential secret and computes `PRF(salt)` (HMAC, CTAP2 `hmac-secret`) only
after user verification and only for the RP ID the credential was created for. The server stores a random
32-byte salt per credential and the master key sealed under `HKDF(prf_output)`; the PRF output itself is
never stored.

Threat analysis:

| Threat | Password | Passkey + PRF (as implemented) |
|---|---|---|
| DB theft, offline | scrypt brute force, bounded by password entropy | the wrap key is 256 bits from the authenticator: no brute force. Without the authenticator, the DB alone is useless |
| Phishing | a fake panel can capture a typed password | credential is scoped to the RP ID by the browser; another origin cannot ask for it. The server also checks the origin in `clientDataJSON` and the RP ID hash in `authenticatorData` |
| Replay of a captured unlock request | a captured password works forever | each unlock needs a fresh signature over a single-use server challenge (2 min TTL); a replayed assertion is refused |
| Stolen device | — | needs the authenticator **and** its user verification (PIN/biometric; security-key PINs lock after a few tries) **and** an owner wallet session **and** network reach to the panel |
| Malicious script in the panel (XSS) | reads the typed password | reads the PRF output during the ceremony: equivalent, not worse. Mitigated by the existing no-inline/same-origin posture |
| Server compromise | sees the password | sees the PRF output: equivalent (the server holds the master key in memory while unlocked anyway) |
| Cloned authenticator | — | signature counter is checked; a counter that goes backwards is refused |

Specific points from the brief:

- **PRF output never stored server-side.** It arrives in the unlock request, is expanded with HKDF, used to
  open the wrap, and wiped. It is not logged (Fastify does not log bodies; the audit log records only the
  credential name/id).
- **User verification required.** `userVerification: "required"` in the ceremony *and* the UV flag in the
  signed `authenticatorData` is enforced server-side; UP is enforced too.
- **RP ID = the panel's host name.** Derived from the request's `Origin` (already forced equal to `Host` by
  the CSRF check). Consequences: a passkey registered on `localhost` works only on `localhost`; one registered
  on `box.tailnet.ts.net` works only there. Each host needs its own passkey. IP addresses (127.0.0.1,
  100.x.y.z) cannot be RP IDs: WebAuthn is unavailable there, the UI says so and the password remains.
  Non-localhost origins must be HTTPS (Tailscale HTTPS / `tailscale serve` gives that).
- **Binding to the vault.** The wrap's AES-GCM AAD contains the credential id and the vault header salt, and
  the unwrapped key must open the header's check value before the vault accepts it. A wrap cannot be moved
  to another credential or survive a header change.
- **Password change.** The master key changes, and the server cannot re-wrap without each authenticator's
  PRF output. All passkeys are removed in the same transaction as the re-seal (fail closed, audited); the
  owner registers them again. Restore into an empty vault adopts a new header, so stale wraps fail the AAD.
- **Loss and revocation.** Losing the authenticator loses nothing: the password still unlocks. Removing a
  passkey deletes its wrap immediately. Removing all passkeys returns to password-only.
- **Downgrade.** If the browser or authenticator does not support PRF, registration fails with a clear
  message; there is no non-PRF fallback (no "passkey says yes, server unlocks" mode, which would require the
  server to keep the master key or the password at rest).
- **Registration** requires an unlocked vault **and** the master password re-entered (same rule as revealing
  secrets), plus two authenticator touches: `create()` and then `get()` with PRF, which also proves the new
  key signs. At most 10 passkeys.
- **Support in 2026.** PRF is available in current Chrome/Edge, Safari (iCloud Keychain) and Firefox, and on
  FIDO2 security keys with `hmac-secret` (YubiKey 5 and similar). Windows Hello PRF support depends on the
  Windows build. Where it is missing the feature is simply unavailable.

**Synced passkeys (iCloud Keychain, Google Password Manager, password-manager vaults).** A synced passkey's
PRF secret lives in a cloud account. Anyone who takes over that account (SIM swap, phished account
recovery, a compromised device in the sync circle) gets a working authenticator for the panel's RP ID, and
with a copy of the database can unwrap the master key without any knowledge factor of ours. That *moves*
the vault secret into a third-party account the operator does not control and adds an attack path the
typed password does not have (a typed password in a head is not synced anywhere by us). This violates the
"no new threat" condition. Therefore the server **refuses credentials whose authenticator data has the
Backup Eligible (BE) flag set**, at registration and on every unlock. Accepted: hardware security keys and
device-bound platform authenticators. The BE flag is self-reported (no attestation is required, to avoid an
attestation trust store); it protects the owner against accidentally choosing a synced passkey, not
against the owner deliberately registering a lying software authenticator — which only the owner, with the
master password, can do.

**Accepted**, with: PRF required, UV required, device-bound only, password always still works, password
change revokes all passkeys.

### C. Passkey as an additional sign-in factor (no unlock)

Requiring a passkey in addition to the wallet signature would harden the session. It adds no new path to
the keys, so it is not a threat; but it adds a lockout risk (lost passkey = no session, and there is no
recovery channel other than editing `DIVERSIFY_ADMIN_ADDRESSES` on the host), and the sensitive actions
already require the master password. Passkey *instead of* the wallet would add a second, independent way
to obtain a session, i.e. a new path: not acceptable without a reason.

**Deferred.** Not implemented now; revisit with a recovery story.

## Implementation notes (option B)

- **No new dependency.** WebAuthn needs: CBOR decoding of the attestation object and the COSE public key,
  parsing `authenticatorData`, and one signature check. That is ~150 lines over `node:crypto` (JWK import,
  ES256 with DER signatures, Ed25519, RS256), all in `vault/webauthn.ts` with unit tests against a software
  authenticator. `@simplewebauthn/server` would add several transitive packages (ASN.1, CBOR, base64) for
  attestation formats we deliberately do not verify (`attestation: "none"`).
- **KEK** = `HKDF-SHA256(ikm = prf_output, salt = per-credential salt, info = "accrue/vault-kek/v1")`. The `info`
  string keeps the project's former name: it is a frozen identifier (changing it would make every registered passkey
  unusable), see `PASSKEY_KEK_INFO` in `apps/server/src/vault/vault.ts`.
  Wrap = the vault's normal AES-256-GCM seal of the 32-byte master key with
  AAD `passkey:v1:<credentialId>:<header.salt>`.
- **Storage**: `settings` key `vault.passkeys` (credential id, name, RP ID, public JWK, alg, counter, PRF salt,
  wrap, timestamps). No schema migration.
- **Routes** (all under `/api/vault/`, which is already in `OWNER_ONLY`: API keys can never reach them):
  `GET passkeys`, `POST passkeys/register/options` (password), `POST passkeys/register`,
  `POST passkeys/unlock/options`, `POST passkeys/unlock`, `DELETE passkeys/:id`. Challenges are random 32
  bytes, single use, 2-minute TTL, bound to the session principal, the purpose and the origin, in a bounded
  in-memory map. Rate limits: 5/min for registration and unlock, 20/min for options. Every registration,
  removal, successful unlock and failed attempt is written to the `vault.audit` log.

## Consequences

- An owner with a security key (or a device-bound platform passkey) unlocks with one touch and PIN instead
  of typing the password. iPhone/Mac/Android synced passkeys are refused, by design.
- The password remains the root: needed to register passkeys, for every secret-revealing action, and after
  a password change (which revokes all passkeys).
- Each panel host (localhost, Tailscale name) needs its own registration.
