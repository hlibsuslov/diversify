import { createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openDb } from "../../src/db/db.ts";
import { Store } from "../../src/db/store.ts";
import { PasskeyError, Passkeys } from "../../src/vault/passkeys.ts";
import { Vault } from "../../src/vault/vault.ts";
import {
  authDataFromAttestation,
  checkClientData,
  coseToJwk,
  decodeCbor,
  FLAG,
  fromB64url,
  parseAuthData,
  relyingParty,
  sha256,
  verifySignature,
} from "../../src/vault/webauthn.ts";
import { encodeCbor } from "./authenticator.ts";

/**
 * Passkey verification failures: every check in webauthn.ts, and the ceremony checks of passkeys.ts that use them,
 * must refuse, and a refused unlock must leave the vault locked. Ceremonies go through Passkeys (what the routes
 * call) with an authenticator whose every byte can be bent; parser limits are tested on webauthn.ts directly.
 */

type Cbor = Parameters<typeof encodeCbor>[0];
const { UP, UV, BE, AT, ED } = FLAG;
const PASSWORD = "correct horse battery staple";
const ORIGIN = "https://vault.example";
const BY = "owner:";
const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");

/** What a ceremony may get wrong, on purpose. */
interface Bend {
  flags?: number;
  /** The RP ID the authenticator hashes into its data. */
  rpId?: string;
  counter?: number;
  clientData?: Record<string, unknown>;
  /** Raw client data bytes, instead of the JSON the authenticator would write. */
  rawClientData?: Buffer;
  /** Replaces the authenticator data after it was signed. */
  afterSigning?: (authData: Buffer) => Buffer;
  signature?: Buffer;
  prf?: Buffer;
}

/** An ES256 authenticator with PRF, like ./authenticator.ts, but every field of its answers can be bent. */
class Device {
  readonly rawId = randomBytes(32);
  readonly keys = generateKeyPairSync("ec", { namedCurve: "P-256" });
  private readonly prfSecret = randomBytes(32);
  counter = 0;

  get id(): string {
    return b64u(this.rawId);
  }

  cose(): Map<number, Cbor> {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    return new Map<number, Cbor>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x!, "base64url")],
      [-3, Buffer.from(jwk.y!, "base64url")],
    ]);
  }

  prf(saltB64: string): Buffer {
    const salt = sha256(Buffer.concat([Buffer.from("WebAuthn PRF"), Buffer.from([0]), Buffer.from(saltB64, "base64url")]));
    return createHmac("sha256", this.prfSecret).update(salt).digest();
  }

  private authData(rpId: string, flags: number, bend: Bend): Buffer {
    this.counter = bend.counter ?? this.counter + 1;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    const parts = [sha256(Buffer.from(bend.rpId ?? rpId)), Buffer.from([flags]), count];
    if (flags & AT) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.rawId.length);
      parts.push(Buffer.alloc(16), len, this.rawId, encodeCbor(this.cose()));
    }
    return Buffer.concat(parts);
  }

  private clientData(type: string, challenge: string, origin: string, bend: Bend): Buffer {
    return bend.rawClientData ?? Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...bend.clientData }));
  }

  create(rpId: string, challenge: string, origin: string, bend: Bend = {}) {
    const authData = this.authData(rpId, bend.flags ?? UP | UV | AT, bend);
    const attestationObject = encodeCbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    return {
      credentialId: this.id,
      clientDataJSON: b64u(this.clientData("webauthn.create", challenge, origin, bend)),
      attestationObject: b64u(attestationObject),
    };
  }

  get(rpId: string, challenge: string, origin: string, prfSalt: string, bend: Bend = {}) {
    const authenticatorData = this.authData(rpId, bend.flags ?? UP | UV, bend);
    const clientData = this.clientData("webauthn.get", challenge, origin, bend);
    const signature = bend.signature ?? sign("sha256", Buffer.concat([authenticatorData, sha256(clientData)]), this.keys.privateKey);
    return {
      credentialId: this.id,
      clientDataJSON: b64u(clientData),
      authenticatorData: b64u(bend.afterSigning ? bend.afterSigning(authenticatorData) : authenticatorData),
      signature: b64u(signature),
      prf: b64u(bend.prf ?? this.prf(prfSalt)),
    };
  }
}

/** The PasskeyError a call is refused with; fails the test when it is not refused. */
function refusal(fn: () => unknown): { status: number; code: string; message: string } {
  try {
    fn();
  } catch (err) {
    if (err instanceof PasskeyError) return { status: err.status, code: err.code, message: err.message };
    throw err;
  }
  throw new Error("expected the passkey to be refused");
}
const invalid = (message: string) => ({ status: 401, code: "passkey_invalid", message });
const challengeRefused = (message: string) => ({ status: 401, code: "challenge", message });

let vault: Vault;
let store: Store;
let passkeys: Passkeys;

beforeAll(async () => {
  vault = new Vault(null);
  await vault.init(PASSWORD);
});
beforeEach(() => {
  store = new Store(openDb(":memory:"));
  passkeys = new Passkeys(store, vault);
});
afterEach(async () => {
  vi.useRealTimers();
  // Tests that lock the vault normally reopen it with a genuine passkey; a test that failed half way may not have.
  if (!vault.unlocked) await vault.unlock(PASSWORD);
  store.db.close();
});

interface RegisterBend {
  create?: Bend;
  assertion?: Bend;
  credentialId?: string;
}

function register(device: Device, bend: RegisterBend = {}) {
  const o = passkeys.registrationOptions(BY, ORIGIN);
  const created = device.create(o.rpId, o.challenge, ORIGIN, bend.create);
  const { credentialId: _, ...assertion } = device.get(o.rpId, o.assertChallenge, ORIGIN, o.prfSalt, bend.assertion);
  return passkeys.register(BY, ORIGIN, { name: "Key", ...created, credentialId: bend.credentialId ?? created.credentialId, transports: ["usb"], assertion });
}

/** One get() ceremony against fresh unlock options. */
function unlockWith(device: Device, bend: Bend = {}, originHeader = ORIGIN): string {
  const o = passkeys.unlockOptions(BY, ORIGIN);
  const salt = o.credentials.find((c) => c.id === device.id)!.prfSalt;
  return passkeys.unlock(BY, originHeader, device.get(o.rpId, o.challenge, ORIGIN, salt, bend));
}

/** A registered device and a locked vault. */
function lockedWith(): Device {
  const device = new Device();
  register(device);
  vault.lock();
  return device;
}

describe("passkey registration refuses", () => {
  const nothingStored = () => expect(passkeys.list(null)).toEqual([]);

  it("an attestation made for another site", () => {
    expect(refusal(() => register(new Device(), { create: { rpId: "evil.example" } }))).toEqual(invalid("Passkey belongs to another site"));
    nothingStored();
  });

  it("client data of a get() offered as the create() ceremony", () => {
    expect(refusal(() => register(new Device(), { create: { clientData: { type: "webauthn.get" } } }))).toEqual(invalid("Wrong ceremony type"));
    nothingStored();
  });

  it("client data from another origin", () => {
    expect(refusal(() => register(new Device(), { create: { clientData: { origin: "https://evil.example" } } }))).toEqual(invalid("Origin mismatch"));
    nothingStored();
  });

  it("a cross-origin ceremony", () => {
    expect(refusal(() => register(new Device(), { create: { clientData: { crossOrigin: true } } }))).toEqual(invalid("Cross-origin ceremony refused"));
    nothingStored();
  });

  it("a PRF assertion that answers another challenge than the one issued for it", () => {
    const bend = { assertion: { clientData: { challenge: b64u(randomBytes(32)) } } };
    expect(refusal(() => register(new Device(), bend))).toEqual(invalid("Challenge mismatch"));
    nothingStored();
  });

  it("an attestation without user presence", () => {
    expect(refusal(() => register(new Device(), { create: { flags: UV | AT } }))).toEqual(invalid("User presence was not confirmed"));
    nothingStored();
  });

  it("an attestation without a credential", () => {
    expect(refusal(() => register(new Device(), { create: { flags: UP | UV } }))).toEqual(invalid("No credential in the attestation"));
    nothingStored();
  });

  it("a credential id other than the attested one", () => {
    expect(refusal(() => register(new Device(), { credentialId: new Device().id }))).toEqual(invalid("Credential id mismatch"));
    nothingStored();
  });

  it.each([
    ["no PRF output", Buffer.alloc(0)],
    ["a 16-byte PRF output", randomBytes(16)],
  ])("an authenticator that gives %s", (_, prf) => {
    expect(refusal(() => register(new Device(), { assertion: { prf } }))).toMatchObject({ status: 400, code: "no_prf" });
    nothingStored();
  });

  it("a PRF assertion whose signature does not match the attested key", () => {
    expect(
      refusal(() => register(new Device(), { assertion: { signature: sign("sha256", Buffer.from("other data"), new Device().keys.privateKey) } })),
    ).toMatchObject({
      status: 401,
      code: "bad_signature",
    });
    nothingStored();
  });
});

describe("passkey unlock refuses, and the vault stays locked", () => {
  /** After a refusal: still locked, and the genuine passkey still opens it (which also reopens it for the next test). */
  const stillLockedThenGenuineWorks = (device: Device) => {
    expect(vault.unlocked).toBe(false);
    expect(unlockWith(device)).toBe("Key");
    expect(vault.unlocked).toBe(true);
  };

  it("an assertion for another site, as a phishing relay would produce", () => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { rpId: "vault.example.evil.example" }))).toEqual(invalid("Passkey belongs to another site"));
    stillLockedThenGenuineWorks(device);
  });

  it("client data from another origin", () => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { clientData: { origin: "https://vault.example:8443" } }))).toEqual(invalid("Origin mismatch"));
    stillLockedThenGenuineWorks(device);
  });

  it("client data of a create() ceremony", () => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { clientData: { type: "webauthn.create" } }))).toEqual(invalid("Wrong ceremony type"));
    stillLockedThenGenuineWorks(device);
  });

  it("a cross-origin ceremony", () => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { clientData: { crossOrigin: true } }))).toEqual(invalid("Cross-origin ceremony refused"));
    stillLockedThenGenuineWorks(device);
  });

  it.each([
    ["without user presence", UV, "User presence was not confirmed"],
    ["without user verification", UP, "User verification (PIN or biometric) is required"],
    ["from a credential that became synced", UP | UV | BE, "Synced passkeys are not accepted: use a security key or a device-bound passkey"],
  ])("an assertion %s", (_, flags, message) => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { flags }))).toEqual(invalid(message));
    stillLockedThenGenuineWorks(device);
  });

  it("authenticator data changed after it was signed", () => {
    const device = lockedWith();
    const raiseCounter = (ad: Buffer) => {
      const out = Buffer.from(ad);
      out.writeUInt32BE(ad.readUInt32BE(33) + 1000, 33);
      return out;
    };
    expect(refusal(() => unlockWith(device, { afterSigning: raiseCounter }))).toMatchObject({ status: 401, code: "bad_signature" });
    stillLockedThenGenuineWorks(device);
  });

  it.each([
    ["in raw r||s form instead of DER", (data: Buffer, d: Device) => sign("sha256", data, { key: d.keys.privateKey, dsaEncoding: "ieee-p1363" })],
    ["that is random bytes", () => randomBytes(72)],
    ["that is empty", () => Buffer.alloc(0)],
  ])("a signature %s", (_, make) => {
    const device = lockedWith();
    const o = passkeys.unlockOptions(BY, ORIGIN);
    const honest = device.get(o.rpId, o.challenge, ORIGIN, o.credentials[0]!.prfSalt);
    const signed = Buffer.concat([Buffer.from(honest.authenticatorData, "base64url"), sha256(Buffer.from(honest.clientDataJSON, "base64url"))]);
    const forged = { ...honest, signature: b64u(make(signed, device)) };
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, forged))).toMatchObject({ status: 401, code: "bad_signature" });
    stillLockedThenGenuineWorks(device);
  });

  it("a counter that did not move forward (a cloned authenticator)", () => {
    const device = lockedWith();
    const last = device.counter;
    expect(refusal(() => unlockWith(device, { counter: last }))).toMatchObject({ status: 401, code: "counter" });
    expect(refusal(() => unlockWith(device, { counter: 1 }))).toMatchObject({ status: 401, code: "counter" });
    device.counter = last;
    stillLockedThenGenuineWorks(device);
  });

  it("but accepts an authenticator that keeps no counter at all", () => {
    const device = new Device();
    register(device, { create: { counter: 0 }, assertion: { counter: 0 } });
    vault.lock();
    expect(unlockWith(device, { counter: 0 })).toBe("Key");
    vault.lock();
    expect(unlockWith(device, { counter: 0 })).toBe("Key");
  });

  it.each([
    ["no PRF output", Buffer.alloc(0)],
    ["a 31-byte PRF output", randomBytes(31)],
  ])("an assertion with %s", (_, prf) => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, { prf }))).toMatchObject({ status: 400, code: "no_prf" });
    stillLockedThenGenuineWorks(device);
  });

  it("a challenge that was never issued", () => {
    const device = lockedWith();
    const o = passkeys.unlockOptions(BY, ORIGIN);
    const made = device.get(o.rpId, b64u(randomBytes(32)), ORIGIN, o.credentials[0]!.prfSalt);
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, made))).toEqual(challengeRefused("Challenge expired or unknown; try again"));
    stillLockedThenGenuineWorks(device);
  });

  it("a challenge older than two minutes", () => {
    const device = lockedWith();
    vi.useFakeTimers({ toFake: ["Date"] });
    const o = passkeys.unlockOptions(BY, ORIGIN);
    const made = device.get(o.rpId, o.challenge, ORIGIN, o.credentials[0]!.prfSalt);
    vi.setSystemTime(Date.now() + 2 * 60_000 + 1);
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, made))).toEqual(challengeRefused("Challenge expired or unknown; try again"));
    vi.useRealTimers();
    stillLockedThenGenuineWorks(device);
  });

  it("a challenge issued for registering a passkey", () => {
    const device = new Device();
    register(device);
    const o = passkeys.registrationOptions(BY, ORIGIN);
    vault.lock();
    const salt = store.getKv<{ prfSalt: string }[]>("vault.passkeys")![0]!.prfSalt;
    const made = device.get(o.rpId, o.challenge, ORIGIN, salt);
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, made))).toEqual(challengeRefused("Challenge was issued for another request"));
    stillLockedThenGenuineWorks(device);
  });

  it("a challenge issued to another session", () => {
    const device = lockedWith();
    const o = passkeys.unlockOptions("owner:someone-else", ORIGIN);
    const made = device.get(o.rpId, o.challenge, ORIGIN, o.credentials[0]!.prfSalt);
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, made))).toEqual(challengeRefused("Challenge was issued for another request"));
    stillLockedThenGenuineWorks(device);
  });

  it("a challenge issued for another address", () => {
    const device = lockedWith();
    expect(refusal(() => unlockWith(device, {}, "https://other.example"))).toEqual(challengeRefused("Challenge was issued for another address"));
    stillLockedThenGenuineWorks(device);
  });

  it("the retry of a refused attempt: the challenge is burnt whatever the outcome", () => {
    const device = lockedWith();
    const o = passkeys.unlockOptions(BY, ORIGIN);
    const salt = o.credentials[0]!.prfSalt;
    const bad = device.get(o.rpId, o.challenge, ORIGIN, salt, { prf: Buffer.alloc(0) });
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, bad))).toMatchObject({ code: "no_prf" });
    const retry = device.get(o.rpId, o.challenge, ORIGIN, salt);
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, retry))).toEqual(challengeRefused("Challenge expired or unknown; try again"));
    stillLockedThenGenuineWorks(device);
  });

  it("a passkey registered for another host name", () => {
    const here = new Device();
    register(here);
    // A second host with its own passkey, so that it issues unlock challenges at all.
    const elsewhere = "https://other.example";
    const o = passkeys.registrationOptions(BY, elsewhere);
    const other = new Device();
    const created = other.create(o.rpId, o.challenge, elsewhere);
    const { credentialId: _, ...assertion } = other.get(o.rpId, o.assertChallenge, elsewhere, o.prfSalt);
    passkeys.register(BY, elsewhere, { name: "Other", ...created, transports: [], assertion });
    vault.lock();

    const u = passkeys.unlockOptions(BY, elsewhere);
    const salt = store.getKv<{ id: string; prfSalt: string }[]>("vault.passkeys")!.find((r) => r.id === here.id)!.prfSalt;
    const made = here.get("vault.example", u.challenge, elsewhere, salt);
    expect(refusal(() => passkeys.unlock(BY, elsewhere, made))).toMatchObject({ status: 401, code: "unknown_passkey" });
    stillLockedThenGenuineWorks(here);
  });

  it("client data that is not base64url, not JSON or has no challenge", () => {
    const device = lockedWith();
    const o = passkeys.unlockOptions(BY, ORIGIN);
    const honest = device.get(o.rpId, o.challenge, ORIGIN, o.credentials[0]!.prfSalt);
    const raw = Buffer.from(honest.clientDataJSON, "base64url");
    const asBase64 = raw.toString("base64").replace(/=*$/, "==").replace(/^./, "+");
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, { ...honest, clientDataJSON: asBase64 }))).toEqual(invalid("clientDataJSON is not base64url"));
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, { ...honest, clientDataJSON: b64u(Buffer.from("{not json")) }))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    expect(refusal(() => passkeys.unlock(BY, ORIGIN, { ...honest, clientDataJSON: b64u(Buffer.from('{"challenge":42}')) }))).toMatchObject({
      status: 400,
      code: "bad_request",
    });
    stillLockedThenGenuineWorks(device);
  });
});

// ---------------- the parsers and checks, directly ----------------

describe("base64url input", () => {
  it.each(["YQ==", "a+b", "a/b", "a b", "YWJj\n"])("refuses %j", (s) => {
    expect(() => fromB64url(s, "signature")).toThrow("signature is not base64url");
  });

  it("accepts the url-safe alphabet, unpadded", () => {
    expect(fromB64url("-_8", "x")).toEqual(Buffer.from([0xfb, 0xff]));
    expect(fromB64url("", "x")).toEqual(Buffer.alloc(0));
  });
});

describe("CBOR decoder", () => {
  const cbor = (...bytes: number[]) => Uint8Array.from(bytes);
  const nested = (levels: number) => cbor(...Array<number>(levels).fill(0x81), 0x00);

  it("decodes the simple values, negative integers and every definite length form", () => {
    expect(decodeCbor(cbor(0xf4))[0]).toBe(false);
    expect(decodeCbor(cbor(0xf5))[0]).toBe(true);
    expect(decodeCbor(cbor(0xf6))[0]).toBeNull();
    expect(decodeCbor(cbor(0x38, 0x63))[0]).toBe(-100);
    expect(decodeCbor(cbor(0x19, 0x01, 0x00))[0]).toBe(256);
    expect(decodeCbor(cbor(0x1a, 0x80, 0x00, 0x00, 0x01))[0]).toBe(2 ** 31 + 1);
    expect(decodeCbor(cbor(0x5a, 0, 0, 0, 3, 1, 2, 3))).toEqual([Uint8Array.from([1, 2, 3]), 8]);
    expect(decodeCbor(cbor(0x82, 0x01, 0x62, 0x68, 0x69))[0]).toEqual([1, "hi"]);
  });

  it("allows eight levels of nesting and refuses nine", () => {
    expect(() => decodeCbor(nested(8))).not.toThrow();
    expect(() => decodeCbor(nested(9))).toThrow("CBOR nested too deeply");
  });

  it("refuses arrays and maps of more than 64 entries", () => {
    expect((decodeCbor(cbor(0x98, 64, ...Array<number>(64).fill(0)))[0] as unknown[]).length).toBe(64);
    expect(() => decodeCbor(cbor(0x98, 65, ...Array<number>(65).fill(0)))).toThrow("CBOR array too long");
    const pairs = (n: number) => Array.from({ length: n }, (_, i) => [0x18, i, 0x00]).flat();
    expect((decodeCbor(cbor(0xb8, 64, ...pairs(64)))[0] as Map<unknown, unknown>).size).toBe(64);
    expect(() => decodeCbor(cbor(0xb8, 65, ...pairs(65)))).toThrow("CBOR map too long");
  });

  it("refuses map keys that are neither integers nor text, and duplicate keys", () => {
    expect(() => decodeCbor(cbor(0xa1, 0x41, 0x01, 0x00))).toThrow("Unsupported CBOR map key");
    expect(() => decodeCbor(cbor(0xa2, 0x01, 0x00, 0x01, 0x01))).toThrow("Duplicate CBOR map key");
    // Two authData entries: the decoder must not pick one silently.
    expect(() => decodeCbor(encodeDuplicateAuthData())).toThrow("Duplicate CBOR map key");
  });

  it("refuses text that is not UTF-8", () => {
    expect(() => decodeCbor(cbor(0x62, 0xc3, 0x28))).toThrow();
  });

  it.each([
    ["an 8-byte length", [0x1b, 0, 0, 0, 0, 0, 0, 0, 1], "Unsupported CBOR length"],
    ["an indefinite length", [0x5f, 0x41, 0x00, 0xff], "Unsupported CBOR length"],
    ["undefined", [0xf7], "Unsupported CBOR simple value"],
    ["a half-precision float", [0xf9, 0x3c, 0x00], "Unsupported CBOR simple value"],
    ["a tag", [0xc0, 0x60], "Unsupported CBOR type"],
    ["a length that runs past the end", [0x19, 0x01], "CBOR truncated"],
    ["a byte string that runs past the end", [0x45, 1, 2], "CBOR truncated"],
    ["nothing at all", [], "CBOR truncated"],
  ])("refuses %s", (_, bytes, message) => {
    expect(() => decodeCbor(cbor(...bytes))).toThrow(message);
  });
});

function encodeDuplicateAuthData(): Uint8Array {
  const entry = Buffer.concat([encodeCbor("authData"), encodeCbor(Buffer.alloc(37))]);
  return Buffer.concat([Buffer.from([0xa2]), entry, entry]);
}

describe("COSE keys", () => {
  const p256 = () => new Device().cose();

  it("refuses anything that is not a COSE map", () => {
    expect(() => coseToJwk([1, 2] as never)).toThrow("Public key is not a COSE map");
    expect(() => coseToJwk(7)).toThrow("Public key is not a COSE map");
  });

  it("refuses a P-256 key with a missing or short coordinate", () => {
    const missing = p256();
    missing.delete(-3);
    expect(() => coseToJwk(missing)).toThrow("COSE key is missing a parameter");
    const text = p256();
    text.set(-2, "not bytes");
    expect(() => coseToJwk(text)).toThrow("COSE key is missing a parameter");
    const short = p256();
    short.set(-2, Buffer.alloc(31, 1));
    expect(() => coseToJwk(short)).toThrow("Bad P-256 key");
  });

  it.each([
    ["ES256 on another curve", [1, 2, 3, -7, -1, 2]],
    ["ES256 with an OKP key type", [1, 1, 3, -7, -1, 1]],
    ["ES384", [1, 2, 3, -35, -1, 2]],
    ["EdDSA on X25519", [1, 1, 3, -8, -1, 4]],
    ["RS256 with an EC key type", [1, 2, 3, -257]],
    ["no algorithm", [1, 2, -1, 1]],
  ])("refuses %s", (_, params) => {
    const key = new Map<number, Cbor>();
    for (let i = 0; i < params.length; i += 2) key.set(params[i]!, params[i + 1]!);
    key.set(-2, Buffer.alloc(32, 1)).set(-3, Buffer.alloc(32, 2));
    expect(() => coseToJwk(key)).toThrow("Unsupported public key algorithm");
  });

  it("refuses an Ed25519 key of the wrong length", () => {
    const key = new Map<number, Cbor>([
      [1, 1],
      [3, -8],
      [-1, 6],
      [-2, Buffer.alloc(33, 1)],
    ]);
    expect(() => coseToJwk(key)).toThrow("Bad Ed25519 key");
  });

  it("refuses an RSA key shorter than 2048 bits and verifies RS256 with a 2048-bit one", () => {
    const short = new Map<number, Cbor>([
      [1, 3],
      [3, -257],
      [-1, Buffer.alloc(255, 0xff)],
      [-2, Buffer.from([1, 0, 1])],
    ]);
    expect(() => coseToJwk(short)).toThrow("RSA key shorter than 2048 bits");

    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = publicKey.export({ format: "jwk" });
    const { alg, jwk: imported } = coseToJwk(
      new Map<number, Cbor>([
        [1, 3],
        [3, -257],
        [-1, Buffer.from(jwk.n!, "base64url")],
        [-2, Buffer.from(jwk.e!, "base64url")],
      ]),
    );
    const data = Buffer.from("authenticator data || client data hash");
    const signature = sign("sha256", data, privateKey);
    expect(alg).toBe(-257);
    expect(verifySignature(alg, imported, data, signature)).toBe(true);
    expect(verifySignature(alg, imported, Buffer.concat([data, Buffer.from([0])]), signature)).toBe(false);
  });

  // BUG: webauthn.ts:125 counts the bytes of n, so a 1024-bit modulus with leading zero bytes passes as 2048 bits.
  it.fails("refuses a short RSA modulus padded with leading zero bytes", () => {
    const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 1024 });
    const n = Buffer.from(publicKey.export({ format: "jwk" }).n!, "base64url");
    const padded = new Map<number, Cbor>([
      [1, 3],
      [3, -257],
      [-1, Buffer.concat([Buffer.alloc(256 - n.length), n])],
      [-2, Buffer.from([1, 0, 1])],
    ]);
    expect(() => coseToJwk(padded)).toThrow("RSA key shorter than 2048 bits");
  });
});

describe("signature verification", () => {
  it("answers false, never throws, for a key node:crypto cannot import", () => {
    const offCurve = { kty: "EC", crv: "P-256", x: b64u(Buffer.alloc(32)), y: b64u(Buffer.alloc(32)) };
    expect(verifySignature(-7, offCurve, Buffer.from("data"), Buffer.alloc(72))).toBe(false);
    expect(verifySignature(-8, { kty: "OKP", crv: "Ed25519", x: "" }, Buffer.from("data"), Buffer.alloc(64))).toBe(false);
  });
});

describe("authenticator data", () => {
  const RP = sha256(Buffer.from("vault.example"));
  const head = (flags: number, counter = 1) => {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(counter);
    return Buffer.concat([RP, Buffer.from([flags]), c]);
  };
  const attested = (idLen: number, cose: Buffer = encodeCbor(new Device().cose())) => {
    const len = Buffer.alloc(2);
    len.writeUInt16BE(idLen);
    return Buffer.concat([head(UP | UV | AT), Buffer.alloc(16), len, Buffer.alloc(idLen, 9), cose]);
  };

  it("reads the RP hash, flags, counter and attested credential", () => {
    const ad = parseAuthData(attested(16));
    expect(ad.rpIdHash.equals(RP)).toBe(true);
    expect(ad).toMatchObject({ flags: UP | UV | AT, signCount: 1, credential: { alg: -7 } });
    expect(ad.credential!.id).toEqual(Buffer.alloc(16, 9));
  });

  it("refuses data shorter than its fixed 37-byte header", () => {
    expect(() => parseAuthData(head(UP | UV).subarray(0, 36))).toThrow("Authenticator data too short");
  });

  it("refuses attested credential data cut short", () => {
    expect(() => parseAuthData(Buffer.concat([head(UP | UV | AT), Buffer.alloc(17)]))).toThrow("Attested credential data truncated");
  });

  it.each([
    ["shorter than 16 bytes", attested(15)],
    ["longer than 1023 bytes", attested(1024)],
    ["longer than what follows", Buffer.concat([head(UP | UV | AT), Buffer.alloc(16), Buffer.from([0, 200]), Buffer.alloc(100)])],
  ])("refuses a credential id %s", (_, raw) => {
    expect(() => parseAuthData(raw)).toThrow("Bad credential id");
  });

  it("skips extension data flagged as present and refuses it when not flagged", () => {
    const extensions = encodeCbor(new Map<string, Cbor>([["credProtect", 2]]));
    expect(parseAuthData(Buffer.concat([head(UP | UV | ED), extensions])).flags).toBe(UP | UV | ED);
    expect(() => parseAuthData(Buffer.concat([head(UP | UV), extensions]))).toThrow("Trailing bytes in authenticator data");
    expect(() => parseAuthData(head(UP | UV | ED))).toThrow("CBOR truncated");
  });

  it("refuses bytes after the attested credential", () => {
    expect(() => parseAuthData(Buffer.concat([attested(16), Buffer.from([0])]))).toThrow("Trailing bytes in authenticator data");
  });

  it("refuses an attested credential whose key is not supported", () => {
    const rsa1024 = encodeCbor(
      new Map<number, Cbor>([
        [1, 3],
        [3, -257],
        [-1, Buffer.alloc(128, 0xff)],
        [-2, Buffer.from([1, 0, 1])],
      ]),
    );
    expect(() => parseAuthData(attested(16, rsa1024))).toThrow("RSA key shorter than 2048 bits");
  });
});

describe("attestation object", () => {
  const authData = Buffer.concat([sha256(Buffer.from("vault.example")), Buffer.from([UP | UV, 0, 0, 0, 1])]);

  it("yields the authData of a well-formed object", () => {
    const obj = encodeCbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]),
    );
    expect(Buffer.from(authDataFromAttestation(obj)).equals(authData)).toBe(true);
  });

  it("refuses bytes after the object, and an object that is not a map", () => {
    const obj = encodeCbor(new Map<string, Cbor>([["authData", authData]]));
    expect(() => authDataFromAttestation(Buffer.concat([obj, Buffer.from([0])]))).toThrow("Bad attestation object");
    expect(() => authDataFromAttestation(encodeCbor("authData"))).toThrow("Bad attestation object");
  });

  it("refuses an object whose authData is missing or not a byte string", () => {
    expect(() => authDataFromAttestation(encodeCbor(new Map<string, Cbor>([["fmt", "none"]])))).toThrow("Attestation object has no authData");
    expect(() => authDataFromAttestation(encodeCbor(new Map<string, Cbor>([["authData", "text"]])))).toThrow("Attestation object has no authData");
  });
});

describe("relying party from the Origin header", () => {
  it.each([
    ["http://localhost:5173", "localhost"],
    ["http://panel.localhost:8787", "panel.localhost"],
    ["https://VAULT.Example", "vault.example"],
    ["https://vault.example:8443", "vault.example"],
  ])("accepts %s as RP %s", (origin, rpId) => {
    expect(relyingParty(origin).rpId).toBe(rpId);
  });

  it.each([
    ["not a URL", "vault.example", "Bad Origin header"],
    ["the opaque origin", "null", "Bad Origin header"],
    ["an IPv6 literal", "https://[::1]:8787", "not an IP address"],
    ["an IPv4 literal in short form", "https://127.1", "not an IP address"],
    ["plain http on a name that only starts with localhost", "http://localhost.evil.example", "Passkeys need HTTPS (or localhost)"],
    ["plain http on a name that only ends in localhost", "http://evillocalhost", "Passkeys need HTTPS (or localhost)"],
    ["another scheme on localhost", "ftp://localhost", "Passkeys need HTTPS (or localhost)"],
  ])("refuses %s", (_, origin, message) => {
    expect(() => relyingParty(origin)).toThrow(message);
  });
});

describe("client data", () => {
  const expected = { type: "webauthn.get" as const, challenge: "abc", origin: ORIGIN };

  it("refuses bytes that are not JSON", () => {
    expect(() => checkClientData(Buffer.from("{"), expected)).toThrow("Client data is not JSON");
    expect(() => checkClientData(Buffer.from([0xff, 0xfe]), expected)).toThrow("Client data is not JSON");
  });

  it("accepts crossOrigin false or absent, and fields it does not know", () => {
    expect(() => checkClientData(Buffer.from(JSON.stringify({ ...expected, crossOrigin: false })), expected)).not.toThrow();
    expect(() => checkClientData(Buffer.from(JSON.stringify({ ...expected, topOrigin: ORIGIN, other_keys_can_be_added_here: "x" })), expected)).not.toThrow();
  });
});
