import { ed25519 } from "@noble/curves/ed25519.js";
import { getAddressDecoder, getBase58Encoder, isAddress } from "@solana/kit";
import type { SecretKey } from "../types.ts";

const SEED_LENGTH = 32;
const SECRET_LENGTH = 64;

export function isValidSolanaAddress(address: string): boolean {
  return isAddress(address);
}

/**
 * Accepts a 64-byte secret key as base58 (Phantom export), a JSON byte array (solana-keygen file) or
 * 128 hex characters. 32-byte values are refused: a 32-byte base58 string is just as likely a pasted
 * public address as a seed, and silently deriving a different wallet from it would be worse than an error.
 * Error messages never echo the input.
 */
export function parseSolanaSecret(input: string): SecretKey {
  const text = input.trim();
  if (!text) throw new Error("Secret key is empty");

  let bytes: Uint8Array;
  if (text.startsWith("[")) bytes = decodeJsonBytes(text);
  else if (/^(0x)?[0-9a-fA-F]{128}$/.test(text)) bytes = Uint8Array.from(Buffer.from(text.replace(/^0x/, ""), "hex"));
  else bytes = decodeBase58(text);

  if (bytes.length === SEED_LENGTH) {
    throw new Error("Got 32 bytes (a seed or a public address). Provide the 64-byte Solana secret key as base58 or a JSON byte array");
  }
  if (bytes.length !== SECRET_LENGTH) throw new Error(`Solana secret key must be 64 bytes, got ${bytes.length}`);
  addressFromSolanaSecret(bytes);
  return bytes;
}

/** The public key is the last 32 bytes of a Solana secret key; it is re-derived from the seed and compared. */
export function addressFromSolanaSecret(secret: SecretKey): string {
  if (secret.length !== SECRET_LENGTH) throw new Error(`Solana secret key must be 64 bytes, got ${secret.length}`);
  const derived = ed25519.getPublicKey(secret.slice(0, SEED_LENGTH));
  if (!sameBytes(derived, secret.subarray(SEED_LENGTH))) {
    throw new Error("Secret key is corrupt: its public half does not match its private seed");
  }
  return getAddressDecoder().decode(derived);
}

export function generateSolanaKey(): { address: string; secret: SecretKey } {
  const seed = crypto.getRandomValues(new Uint8Array(SEED_LENGTH));
  const publicKey = ed25519.getPublicKey(seed);
  const secret = new Uint8Array(SECRET_LENGTH);
  secret.set(seed, 0);
  secret.set(publicKey, SEED_LENGTH);
  seed.fill(0);
  return { address: getAddressDecoder().decode(publicKey), secret };
}

function decodeJsonBytes(text: string): Uint8Array {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Secret key is not a valid JSON byte array");
  }
  if (!Array.isArray(parsed) || !parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    throw new Error("Secret key JSON must be an array of byte values (0-255)");
  }
  return Uint8Array.from(parsed as number[]);
}

function decodeBase58(text: string): Uint8Array {
  try {
    return Uint8Array.from(getBase58Encoder().encode(text));
  } catch {
    throw new Error("Secret key is not valid base58, a JSON byte array or hex");
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
