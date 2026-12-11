import { createHash, createHmac, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** A software WebAuthn authenticator with the PRF (hmac-secret) extension, for tests. */

type Cbor = number | string | Uint8Array | Map<number | string, Cbor>;

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 0xff]);
  const b = Buffer.alloc(5);
  b[0] = (major << 5) | 26;
  b.writeUInt32BE(n, 1);
  return b;
}

export function encodeCbor(v: Cbor): Buffer {
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const b = Buffer.from(v, "utf8");
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), v]);
  const parts = [head(5, v.size)];
  for (const [k, val] of v) parts.push(encodeCbor(k), encodeCbor(val));
  return Buffer.concat(parts);
}

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest();

export interface AuthenticatorOptions {
  alg?: "ES256" | "EdDSA";
  /** Backup eligible (a synced passkey). */
  backupEligible?: boolean;
  userVerified?: boolean;
}

export class SoftAuthenticator {
  readonly credentialId = randomBytes(32);
  private keys: { privateKey: KeyObject; publicKey: KeyObject };
  private prfSecret = randomBytes(32);
  private alg: "ES256" | "EdDSA";
  counter = 0;
  opts: AuthenticatorOptions;

  constructor(opts: AuthenticatorOptions = {}) {
    this.opts = opts;
    this.alg = opts.alg ?? "ES256";
    this.keys = this.alg === "ES256" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : generateKeyPairSync("ed25519");
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  private cose(): Map<number, Cbor> {
    const jwk = this.keys.publicKey.export({ format: "jwk" });
    if (this.alg === "ES256") {
      return new Map<number, Cbor>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x!, "base64url")],
        [-3, Buffer.from(jwk.y!, "base64url")],
      ]);
    }
    return new Map<number, Cbor>([
      [1, 1],
      [3, -8],
      [-1, 6],
      [-2, Buffer.from(jwk.x!, "base64url")],
    ]);
  }

  private authData(rpId: string, attested: boolean): Buffer {
    let flags = 0x01;
    if (this.opts.userVerified !== false) flags |= 0x04;
    if (this.opts.backupEligible) flags |= 0x08;
    if (attested) flags |= 0x40;
    this.counter++;
    const count = Buffer.alloc(4);
    count.writeUInt32BE(this.counter);
    const parts: Buffer[] = [sha256(Buffer.from(rpId)), Buffer.from([flags]), count];
    if (attested) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), len, this.credentialId, encodeCbor(this.cose()));
    }
    return Buffer.concat(parts);
  }

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  /** PRF as the WebAuthn spec defines it on top of CTAP2 hmac-secret. */
  prf(saltB64: string): Buffer {
    const salt = sha256(Buffer.concat([Buffer.from("WebAuthn PRF"), Buffer.from([0]), Buffer.from(saltB64, "base64url")]));
    return createHmac("sha256", this.prfSecret).update(salt).digest();
  }

  create(rpId: string, challenge: string, origin: string) {
    const attestationObject = encodeCbor(
      new Map<string, Cbor>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", this.authData(rpId, true)],
      ]),
    );
    return { credentialId: this.id, clientDataJSON: b64u(this.clientData("webauthn.create", challenge, origin)), attestationObject: b64u(attestationObject) };
  }

  get(rpId: string, challenge: string, origin: string, prfSalt: string) {
    const authenticatorData = this.authData(rpId, false);
    const clientDataJSON = this.clientData("webauthn.get", challenge, origin);
    const data = Buffer.concat([authenticatorData, sha256(clientDataJSON)]);
    const signature = this.alg === "ES256" ? sign("sha256", data, this.keys.privateKey) : sign(null, data, this.keys.privateKey);
    return {
      credentialId: this.id,
      clientDataJSON: b64u(clientDataJSON),
      authenticatorData: b64u(authenticatorData),
      signature: b64u(signature),
      prf: b64u(this.prf(prfSalt)),
    };
  }
}
