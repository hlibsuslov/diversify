import type { ChainKind } from "@diversify/shared";
import { ed25519 } from "@noble/curves/ed25519.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { HDKey } from "@scure/bip32";
import { generateMnemonic as bip39Generate, mnemonicToSeedSync, validateMnemonic as bip39Validate } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";

/**
 * Recovery-phrase key derivation. One BIP-39 phrase yields every deposit wallet:
 *   EVM (and the mock chain): m/44'/60'/0'/0/{i}   BIP-32 secp256k1, the MetaMask / Ledger default
 *   Solana:                   m/44'/501'/{i}'/0'    SLIP-0010 ed25519, the Phantom / Solflare default
 * Every function wipes its intermediate key material; only the returned secret is the caller's to wipe.
 */

const HARDENED = 0x8000_0000;
const MAX_INDEX = HARDENED - 1;
const ED25519_SEED_KEY = new TextEncoder().encode("ed25519 seed");

export function generateMnemonic(words: 12 | 24): string {
  return bip39Generate(wordlist, words === 12 ? 128 : 256);
}

/** Lowercases and collapses whitespace so pasted phrases compare equal. */
export function normalizeMnemonic(mnemonic: string): string {
  return mnemonic.normalize("NFKD").trim().toLowerCase().split(/\s+/).join(" ");
}

/** English wordlist and checksum. */
export function validateMnemonic(mnemonic: string): boolean {
  return bip39Validate(normalizeMnemonic(mnemonic), wordlist);
}

/** BIP-39 seed (PBKDF2-HMAC-SHA512, 2048 rounds, empty passphrase): 64 bytes. Synchronous on purpose. */
export function mnemonicToSeed(mnemonic: string): Uint8Array {
  return Uint8Array.from(mnemonicToSeedSync(normalizeMnemonic(mnemonic)));
}

export function derivationPath(kind: ChainKind, index: number): string {
  assertIndex(index);
  return kind === "solana" ? `m/44'/501'/${index}'/0'` : `m/44'/60'/0'/0/${index}`;
}

/** Inverse of derivationPath: the account index, or null for a path this module did not produce. */
export function indexFromPath(path: string): number | null {
  const m = /^m\/44'\/(?:60'\/0'\/0\/(\d+)|501'\/(\d+)'\/0')$/.exec(path);
  const raw = m?.[1] ?? m?.[2];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n <= MAX_INDEX ? n : null;
}

/** 32-byte secp256k1 private key at m/44'/60'/0'/0/{index}. */
export function deriveEvmKey(seed: Uint8Array, index: number): Uint8Array {
  assertIndex(index);
  const root = HDKey.fromMasterSeed(seed);
  const child = root.derive(derivationPath("evm", index));
  try {
    const key = child.privateKey;
    if (!key || key.length !== 32) throw new Error("Derivation produced no private key");
    return key;
  } finally {
    root.wipePrivateData();
    child.wipePrivateData();
  }
}

/** 64-byte Solana secret (private seed || public key) at m/44'/501'/{index}'/0'. */
export function deriveSolanaKey(seed: Uint8Array, index: number): Uint8Array {
  assertIndex(index);
  const node = slip10Ed25519(
    seed,
    [44, 501, index, 0].map((i) => i + HARDENED),
  );
  try {
    const secret = new Uint8Array(64);
    secret.set(node.key, 0);
    secret.set(ed25519.getPublicKey(node.key), 32);
    return secret;
  } finally {
    node.key.fill(0);
    node.chainCode.fill(0);
  }
}

/** The key a chain family signs with at `index`: 32 bytes for EVM and mock, 64 bytes for Solana. */
export function deriveKey(kind: ChainKind, seed: Uint8Array, index: number): Uint8Array {
  return kind === "solana" ? deriveSolanaKey(seed, index) : deriveEvmKey(seed, index);
}

/**
 * SLIP-0010 for ed25519: master = HMAC-SHA512("ed25519 seed", seed); only hardened children exist,
 * child = HMAC-SHA512(chainCode, 0x00 || key || ser32(index)). `path` holds full indexes (hardened bit set).
 * Caller wipes the returned buffers.
 */
export function slip10Ed25519(seed: Uint8Array, path: number[]): { key: Uint8Array; chainCode: Uint8Array } {
  if (path.some((index) => index < HARDENED || index > 0xffff_ffff)) throw new Error("ed25519 derivation supports hardened indexes only");
  let i = hmac(sha512, ED25519_SEED_KEY, seed);
  for (const index of path) {
    const data = new Uint8Array(37);
    data.set(i.subarray(0, 32), 1);
    new DataView(data.buffer).setUint32(33, index, false);
    const next = hmac(sha512, i.subarray(32), data);
    data.fill(0);
    i.fill(0);
    i = next;
  }
  const key = Uint8Array.from(i.subarray(0, 32));
  const chainCode = Uint8Array.from(i.subarray(32));
  i.fill(0);
  return { key, chainCode };
}

function assertIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) throw new RangeError("Account index out of range");
}
