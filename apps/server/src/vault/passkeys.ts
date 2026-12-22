import { randomBytes } from "node:crypto";
import type { Store } from "../db/store.ts";
import { PASSKEYS_KEY, VaultError, type Vault } from "./vault.ts";
import {
  authDataFromAttestation,
  b64url,
  checkAuthData,
  checkClientData,
  fromB64url,
  parseAuthData,
  relyingParty,
  sha256,
  SUPPORTED_ALGS,
  verifySignature,
  WebAuthnError,
  type CoseAlg,
  type JsonWebKey,
} from "./webauthn.ts";

/**
 * Vault unlock with a device-bound passkey (WebAuthn + PRF). Design and threat analysis:
 * docs/adr/0001-passkey-unlock.md. The PRF output is used once to open the wrap and never stored.
 */

export interface PasskeyRecord {
  id: string; // credential id, base64url
  name: string;
  rpId: string;
  alg: CoseAlg;
  jwk: JsonWebKey;
  signCount: number;
  prfSalt: string; // base64url, 32 random bytes, not secret
  wrapped: string; // base64, master key sealed under HKDF(PRF output)
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyView {
  id: string;
  name: string;
  rpId: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** Registered for the host this request came from, so usable here. */
  usableHere: boolean;
}

export interface AssertionInput {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
  prf: string;
}

export interface RegistrationInput {
  name: string;
  credentialId: string;
  clientDataJSON: string;
  attestationObject: string;
  transports: string[];
  assertion: Omit<AssertionInput, "credentialId">;
}

const MAX_PASSKEYS = 10;
const CHALLENGE_TTL_MS = 2 * 60_000;
const MAX_CHALLENGES = 64;

interface Pending {
  purpose: "register" | "unlock";
  by: string;
  origin: string;
  rpId: string;
  expires: number;
  /** Vault.lockCount when it was issued: a lock since then ends it. */
  locks: number;
  /** register only: the second challenge (assertion with PRF), the PRF salt and the user handle. */
  assertChallenge?: string;
  prfSalt?: string;
}

/** Passkey refused for a reason the owner can act on; the routes map it to 400/401/404/409. */
export class PasskeyError extends Error {
  status: 400 | 401 | 404 | 409;
  code: string;
  constructor(status: 400 | 401 | 404 | 409, code: string, message: string) {
    super(message);
    this.name = "PasskeyError";
    this.status = status;
    this.code = code;
  }
}

export class Passkeys {
  private store: Store;
  private vault: Vault;
  private pending = new Map<string, Pending>();

  constructor(store: Store, vault: Vault) {
    this.store = store;
    this.vault = vault;
  }

  /** `host`: the page's host name (display only: which passkeys this host can use). */
  list(host: string | null): PasskeyView[] {
    const rpId = host;
    return this.records().map((r) => ({ id: r.id, name: r.name, rpId: r.rpId, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, usableHere: r.rpId === rpId }));
  }

  /**
   * Options for navigator.credentials.create, plus a second challenge for the get() that reads the PRF output.
   * The caller has already re-verified the master password; the vault must be unlocked to wrap its key.
   */
  registrationOptions(by: string, originHeader: string | undefined) {
    if (!this.vault.unlocked) throw new PasskeyError(409, "vault_locked", "Unlock the vault before adding a passkey");
    const records = this.records();
    if (records.length >= MAX_PASSKEYS) throw new PasskeyError(409, "too_many", `At most ${MAX_PASSKEYS} passkeys`);
    const rp = this.rp(originHeader);
    const challenge = this.issue({ purpose: "register", by, ...rp });
    const p = this.pending.get(challenge)!;
    p.assertChallenge = b64url(randomBytes(32));
    p.prfSalt = b64url(randomBytes(32));
    return {
      rpId: rp.rpId,
      challenge,
      assertChallenge: p.assertChallenge,
      prfSalt: p.prfSalt,
      userId: b64url(randomBytes(16)),
      algs: [...SUPPORTED_ALGS],
      excludeCredentials: records.filter((r) => r.rpId === rp.rpId).map((r) => ({ id: r.id, transports: r.transports })),
    };
  }

  /** Verifies the new credential and its first PRF assertion, then stores the wrapped master key. */
  register(by: string, originHeader: string | undefined, input: RegistrationInput): PasskeyView {
    const created = wrap(() => {
      const clientData = fromB64url(input.clientDataJSON, "clientDataJSON");
      const challenge = challengeOf(clientData);
      const p = this.consume(challenge, "register", by, originHeader);
      checkClientData(clientData, { type: "webauthn.create", challenge, origin: p.origin });
      const ad = parseAuthData(authDataFromAttestation(fromB64url(input.attestationObject, "attestationObject")));
      checkAuthData(ad, p.rpId);
      if (!ad.credential) throw new WebAuthnError("No credential in the attestation");
      if (b64url(ad.credential.id) !== input.credentialId) throw new WebAuthnError("Credential id mismatch");
      if (this.records().some((r) => r.id === input.credentialId)) throw new PasskeyError(409, "duplicate", "This passkey is already registered");

      const record: PasskeyRecord = {
        id: input.credentialId,
        name: input.name,
        rpId: p.rpId,
        alg: ad.credential.alg,
        jwk: ad.credential.jwk,
        signCount: ad.signCount,
        prfSalt: p.prfSalt!,
        wrapped: "",
        transports: input.transports.slice(0, 8),
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      };
      // The PRF comes from a get() with the new key: proves it signs, with UV, under the second challenge.
      const { prf, signCount } = this.verifyAssertion(
        record,
        { credentialId: input.credentialId, ...input.assertion },
        { challenge: p.assertChallenge!, origin: p.origin },
      );
      record.signCount = signCount;
      try {
        if (!this.vault.unlocked) throw new PasskeyError(409, "vault_locked", "The vault was locked during registration");
        record.wrapped = this.vault.wrapForPasskey(prf, fromB64url(record.prfSalt, "salt"), record.id).toString("base64");
      } finally {
        prf.fill(0);
      }
      return record;
    });
    const records = this.records();
    if (records.length >= MAX_PASSKEYS) throw new PasskeyError(409, "too_many", `At most ${MAX_PASSKEYS} passkeys`);
    this.save([...records, created]);
    return this.list(created.rpId).find((v) => v.id === created.id)!;
  }

  /** Options for navigator.credentials.get: the passkeys registered for this host and their PRF salts. */
  unlockOptions(by: string, originHeader: string | undefined) {
    if (!this.vault.initialized) throw new PasskeyError(409, "not_initialized", "Vault is not initialized");
    const rp = this.rp(originHeader);
    const usable = this.records().filter((r) => r.rpId === rp.rpId);
    if (usable.length === 0) throw new PasskeyError(404, "no_passkeys", "No passkey is registered for this address");
    return {
      rpId: rp.rpId,
      challenge: this.issue({ purpose: "unlock", by, ...rp }),
      credentials: usable.map((r) => ({ id: r.id, transports: r.transports, prfSalt: r.prfSalt })),
    };
  }

  /** Verifies the assertion, opens the wrap with the PRF output and unlocks. Returns the passkey's name. */
  unlock(by: string, originHeader: string | undefined, input: AssertionInput): string {
    return wrap(() => {
      const clientData = fromB64url(input.clientDataJSON, "clientDataJSON");
      const challenge = challengeOf(clientData);
      const p = this.consume(challenge, "unlock", by, originHeader);
      const record = this.records().find((r) => r.id === input.credentialId && r.rpId === p.rpId);
      if (!record) throw new PasskeyError(401, "unknown_passkey", "This passkey is not registered here");
      const { prf, signCount } = this.verifyAssertion(record, input, { challenge, origin: p.origin });
      try {
        this.vault.unlockWithPasskey(prf, fromB64url(record.prfSalt, "salt"), record.id, Buffer.from(record.wrapped, "base64"));
      } finally {
        prf.fill(0);
      }
      this.touch(record.id, signCount);
      return record.name;
    });
  }

  remove(id: string): PasskeyRecord {
    const records = this.records();
    const found = records.find((r) => r.id === id);
    if (!found) throw new PasskeyError(404, "not_found", "Passkey not found");
    this.save(records.filter((r) => r.id !== id));
    return found;
  }

  // ---------------- internals ----------------

  /** Signature, client data, flags and counter of a get() ceremony; returns the PRF output (caller wipes it) and the new counter. */
  private verifyAssertion(record: PasskeyRecord, input: AssertionInput, expect: { challenge: string; origin: string }): { prf: Buffer; signCount: number } {
    const clientData = fromB64url(input.clientDataJSON, "clientDataJSON");
    checkClientData(clientData, { type: "webauthn.get", ...expect });
    const rawAuthData = fromB64url(input.authenticatorData, "authenticatorData");
    const ad = parseAuthData(rawAuthData);
    checkAuthData(ad, record.rpId);
    const signed = Buffer.concat([rawAuthData, sha256(clientData)]);
    if (!verifySignature(record.alg, record.jwk, signed, fromB64url(input.signature, "signature"))) {
      throw new PasskeyError(401, "bad_signature", "Passkey signature is invalid");
    }
    // A counter that does not move forward means a cloned authenticator (0 = the authenticator keeps none).
    if ((ad.signCount !== 0 || record.signCount !== 0) && ad.signCount <= record.signCount) {
      throw new PasskeyError(401, "counter", "Passkey counter went backwards: the authenticator may be cloned");
    }
    const prf = fromB64url(input.prf, "prf");
    if (prf.length !== 32) throw new PasskeyError(400, "no_prf", "This browser or authenticator does not support the PRF extension");
    return { prf, signCount: ad.signCount };
  }

  private rp(originHeader: string | undefined): { rpId: string; origin: string } {
    try {
      return relyingParty(originHeader);
    } catch (err) {
      throw new PasskeyError(400, "passkeys_unavailable", (err as Error).message);
    }
  }

  private issue(p: Omit<Pending, "expires" | "locks">): string {
    const now = Date.now();
    for (const [k, v] of this.pending) if (v.expires < now) this.pending.delete(k);
    while (this.pending.size >= MAX_CHALLENGES) this.pending.delete(this.pending.keys().next().value!);
    const challenge = b64url(randomBytes(32));
    this.pending.set(challenge, { ...p, expires: now + CHALLENGE_TTL_MS, locks: this.vault.lockCount });
    return challenge;
  }

  /** Single use: the challenge is gone after this, whatever the outcome. */
  private consume(challenge: string, purpose: Pending["purpose"], by: string, originHeader: string | undefined): Pending {
    const p = this.pending.get(challenge);
    this.pending.delete(challenge);
    if (!p || p.expires < Date.now()) throw new PasskeyError(401, "challenge", "Challenge expired or unknown; try again");
    if (p.purpose !== purpose || p.by !== by) throw new PasskeyError(401, "challenge", "Challenge was issued for another request");
    if (p.origin !== this.rp(originHeader).origin) throw new PasskeyError(401, "challenge", "Challenge was issued for another address");
    if (p.locks !== this.vault.lockCount) throw new PasskeyError(401, "challenge", "The vault was locked meanwhile; try again");
    return p;
  }

  private records(): PasskeyRecord[] {
    return this.store.getKv<PasskeyRecord[]>(PASSKEYS_KEY) ?? [];
  }

  private save(records: PasskeyRecord[]): void {
    this.store.setKv(PASSKEYS_KEY, records);
  }

  private touch(id: string, signCount: number): void {
    this.save(this.records().map((r) => (r.id === id ? { ...r, signCount, lastUsedAt: new Date().toISOString() } : r)));
  }
}

function challengeOf(clientData: Buffer): string {
  try {
    const c = (JSON.parse(clientData.toString("utf8")) as { challenge?: unknown }).challenge;
    if (typeof c === "string") return c;
  } catch {
    // fall through
  }
  throw new PasskeyError(400, "bad_request", "Client data has no challenge");
}

/** Protocol violations become 401s; vault and passkey errors pass through. */
function wrap<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof WebAuthnError) throw new PasskeyError(401, "passkey_invalid", err.message);
    if (err instanceof VaultError && err.code === "wrong_passkey") throw new PasskeyError(401, err.code, err.message);
    throw err;
  }
}
