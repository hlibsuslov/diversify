import { createHash } from "node:crypto";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { privateKeyToAddress } from "viem/accounts";
import { addressFromSolanaSecret } from "../chains/solana/keys.ts";

/**
 * The address a wallet secret controls on `chain`, in the form the wallet table stores (EVM lowercase, Solana base58).
 * Mirrors each driver's `addressFromSecret`; the vault can't reach the drivers, so a restore uses this to prove that
 * an untrusted backup's key belongs to the address it is filed under. Throws when the secret is malformed.
 */
export function addressOfSecret(chain: ChainKey, secret: Uint8Array): string {
  const kind = CHAINS[chain].kind;
  if (kind === "solana") return addressFromSolanaSecret(secret);
  if (secret.length !== 32) throw new Error("Expected a 32-byte secret");
  // The simulator's "address" is a hash of the key (see MockDriver.addressFromSecret); the keys themselves are EVM-style.
  if (kind === "mock") return `0x${createHash("sha256").update(secret).digest("hex").slice(0, 40)}`;
  return privateKeyToAddress(`0x${Buffer.from(secret).toString("hex")}`).toLowerCase();
}
