import { createHash, createPublicKey, verify as cryptoVerify } from "node:crypto";
import { isIP } from "node:net";

/**
 * The minimum of WebAuthn the vault needs, over node:crypto: CBOR (attestation object, COSE key), the
 * authenticator data layout, client data checks and one signature verification. Attestation statements are
 * not verified (`attestation: "none"`): trust comes from the master password re-entered at registration.
 */

export class WebAuthnError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebAuthnError";
  }
}

// A declaration, not an arrow: TypeScript only ends a branch at a call to a `never` function declared this way.
function fail(message: string): never {
  throw new WebAuthnError(message);
}

// ---------------- base64url ----------------

export const b64url = (b: Uint8Array): string => Buffer.from(b).toString("base64url");
export function fromB64url(s: string, what: string): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) fail(`${what} is not base64url`);
  return Buffer.from(s, "base64url");
}

// ---------------- CBOR (RFC 8949), the subset authenticators emit ----------------

type Cbor = number | bigint | Uint8Array | string | boolean | null | Cbor[] | Map<Cbor, Cbor>;
const MAX_DEPTH = 8;

/** Decodes one item; returns it and the offset right after it. Definite lengths only. */
export function decodeCbor(buf: Uint8Array, start = 0, depth = 0): [Cbor, number] {
  if (depth > MAX_DEPTH) fail("CBOR nested too deeply");
  let pos = start;
  const byte = (): number => (pos < buf.length ? buf[pos++]! : fail("CBOR truncated"));
  const initial = byte();
  const major = initial >> 5;
  const info = initial & 0x1f;
  let len: number;
  if (info < 24) len = info;
  else if (info === 24) len = byte();
  else if (info === 25) len = (byte() << 8) | byte();
  else if (info === 26) len = ((byte() << 24) >>> 0) + (byte() << 16) + (byte() << 8) + byte();
  else len = fail("Unsupported CBOR length");
  const take = (n: number): Uint8Array => {
    if (pos + n > buf.length) fail("CBOR truncated");
    const out = buf.subarray(pos, pos + n);
    pos += n;
    return out;
  };
  switch (major) {
    case 0:
      return [len, pos];
    case 1:
      return [-1 - len, pos];
    case 2:
      return [Uint8Array.from(take(len)), pos];
    case 3:
      return [new TextDecoder("utf-8", { fatal: true }).decode(take(len)), pos];
    case 4: {
      if (len > 64) fail("CBOR array too long");
      const out: Cbor[] = [];
      for (let i = 0; i < len; i++) {
        const [v, next] = decodeCbor(buf, pos, depth + 1);
        out.push(v);
        pos = next;
      }
      return [out, pos];
    }
    case 5: {
      if (len > 64) fail("CBOR map too long");
      const out = new Map<Cbor, Cbor>();
      for (let i = 0; i < len; i++) {
        const [k, afterKey] = decodeCbor(buf, pos, depth + 1);
        const [v, afterValue] = decodeCbor(buf, afterKey, depth + 1);
        if (typeof k !== "number" && typeof k !== "string") fail("Unsupported CBOR map key");
        if (out.has(k)) fail("Duplicate CBOR map key");
        out.set(k, v);
        pos = afterValue;
      }
      return [out, pos];
    }
    case 7:
      if (info === 20) return [false, pos];
      if (info === 21) return [true, pos];
      if (info === 22) return [null, pos];
      return fail("Unsupported CBOR simple value");
    default:
      return fail("Unsupported CBOR type");
  }
}

// ---------------- COSE public keys ----------------

/** Public JWK as node:crypto imports it (EC, OKP or RSA members only). */
export type JsonWebKey = Record<string, string>;

export type CoseAlg = -7 | -8 | -257;
export const SUPPORTED_ALGS: CoseAlg[] = [-7, -8, -257];

/** COSE_Key (EC2 P-256 / OKP Ed25519 / RSA) to a JWK node:crypto can import. */
export function coseToJwk(cose: Cbor): { alg: CoseAlg; jwk: JsonWebKey } {
  if (!(cose instanceof Map)) return fail("Public key is not a COSE map");
  const bytes = (label: number): string => {
    const v = cose.get(label);
    return v instanceof Uint8Array ? b64url(v) : fail("COSE key is missing a parameter");
  };
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (alg === -7 && kty === 2 && cose.get(-1) === 1) {
    const jwk = { kty: "EC", crv: "P-256", x: bytes(-2), y: bytes(-3) };
    if (Buffer.from(jwk.x, "base64url").length !== 32 || Buffer.from(jwk.y, "base64url").length !== 32) fail("Bad P-256 key");
    return { alg, jwk };
  }
  if (alg === -8 && kty === 1 && cose.get(-1) === 6) {
    const jwk = { kty: "OKP", crv: "Ed25519", x: bytes(-2) };
    if (Buffer.from(jwk.x, "base64url").length !== 32) fail("Bad Ed25519 key");
    return { alg, jwk };
  }
  if (alg === -257 && kty === 3) {
    const n = bytes(-1);
    // Bits, not bytes: leading zero bytes would let a short modulus pass as a long one.
    const modulus = Buffer.from(n, "base64url");
    const bits = modulus.length ? BigInt(`0x${modulus.toString("hex")}`).toString(2).length : 0;
    if (bits < 2048) fail("RSA key shorter than 2048 bits");
    return { alg, jwk: { kty: "RSA", n, e: bytes(-2) } };
  }
  return fail("Unsupported public key algorithm");
}

/** Signature over authenticatorData || SHA-256(clientDataJSON). ES256 signatures are DER, as WebAuthn sends them. */
export function verifySignature(alg: CoseAlg, jwk: JsonWebKey, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    if (alg === -8) return cryptoVerify(null, data, key, signature);
    if (alg === -7) return cryptoVerify("sha256", data, { key, dsaEncoding: "der" }, signature);
    return cryptoVerify("sha256", data, key, signature);
  } catch {
    return false;
  }
}

// ---------------- authenticator data ----------------

export const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 } as const;

export interface AuthData {
  rpIdHash: Buffer;
  flags: number;
  signCount: number;
  credential: { id: Buffer; alg: CoseAlg; jwk: JsonWebKey } | null;
}

export function parseAuthData(raw: Uint8Array): AuthData {
  const buf = Buffer.from(raw);
  if (buf.length < 37) fail("Authenticator data too short");
  const flags = buf[32]!;
  const out: AuthData = { rpIdHash: buf.subarray(0, 32), flags, signCount: buf.readUInt32BE(33), credential: null };
  let pos = 37;
  if (flags & FLAG.AT) {
    if (buf.length < pos + 18) fail("Attested credential data truncated");
    pos += 16; // AAGUID
    const idLen = buf.readUInt16BE(pos);
    pos += 2;
    if (idLen < 16 || idLen > 1023 || buf.length < pos + idLen) fail("Bad credential id");
    const id = Buffer.from(buf.subarray(pos, pos + idLen));
    pos += idLen;
    const [cose, next] = decodeCbor(buf, pos);
    pos = next;
    out.credential = { id, ...coseToJwk(cose) };
  }
  if (flags & FLAG.ED) pos = decodeCbor(buf, pos)[1];
  if (pos !== buf.length) fail("Trailing bytes in authenticator data");
  return out;
}

/** The attestation object's authData; the statement itself is ignored (no attestation trust store). */
export function authDataFromAttestation(attestationObject: Uint8Array): Uint8Array {
  const [obj, end] = decodeCbor(attestationObject);
  if (!(obj instanceof Map) || end !== attestationObject.length) return fail("Bad attestation object");
  const authData = obj.get("authData");
  return authData instanceof Uint8Array ? authData : fail("Attestation object has no authData");
}

// ---------------- relying party ----------------

/**
 * RP ID and origin from the browser's Origin header. WebAuthn needs a host name (not an IP) and a secure
 * context: https, or http on localhost.
 */
export function relyingParty(origin: string | undefined): { rpId: string; origin: string } {
  if (!origin) return fail("Passkeys need a browser request (no Origin header)");
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return fail("Bad Origin header");
  }
  const host = url.hostname;
  if (isIP(host.replace(/^\[|\]$/g, ""))) fail("Passkeys need the panel to be opened by its host name, not an IP address");
  const local = host === "localhost" || host.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) fail("Passkeys need HTTPS (or localhost)");
  return { rpId: host, origin: url.origin };
}

/** Checks the client data of a ceremony against what we issued. */
export function checkClientData(clientDataJSON: Uint8Array, expect: { type: "webauthn.create" | "webauthn.get"; challenge: string; origin: string }): void {
  let cd: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    cd = JSON.parse(Buffer.from(clientDataJSON).toString("utf8"));
  } catch {
    fail("Client data is not JSON");
  }
  if (cd.type !== expect.type) fail("Wrong ceremony type");
  if (cd.challenge !== expect.challenge) fail("Challenge mismatch");
  if (cd.origin !== expect.origin) fail("Origin mismatch");
  if (cd.crossOrigin === true) fail("Cross-origin ceremony refused");
}

/** Flags and RP every ceremony must satisfy: this RP, user present and verified, not a synced (backup-eligible) credential. */
export function checkAuthData(ad: AuthData, rpId: string): void {
  if (!ad.rpIdHash.equals(sha256(Buffer.from(rpId)))) fail("Passkey belongs to another site");
  if (!(ad.flags & FLAG.UP)) fail("User presence was not confirmed");
  if (!(ad.flags & FLAG.UV)) fail("User verification (PIN or biometric) is required");
  if (ad.flags & FLAG.BE) fail("Synced passkeys are not accepted: use a security key or a device-bound passkey");
}

export const sha256 = (b: Uint8Array): Buffer => createHash("sha256").update(b).digest();
