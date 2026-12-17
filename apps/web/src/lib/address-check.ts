import { keccak_256 } from "@noble/hashes/sha3.js";
import { CHAINS, type ChainKey } from "@diversify/shared";
import { tNow } from "./i18n";
import { base58Decode } from "./base58";

export interface AddressCheck {
  /** error blocks adding; warn allows it with a caution; ok is fully verified. */
  level: "ok" | "warn" | "error";
  message: string;
}

/** EIP-55: the mixed-case spelling of an address that proves it was copied without a typo. */
export function eip55(address: string): string {
  const lower = address.slice(2).toLowerCase();
  const hash = Array.from(keccak_256(new TextEncoder().encode(lower)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `0x${[...lower].map((c, i) => (parseInt(hash[i] ?? "0", 16) >= 8 ? c.toUpperCase() : c)).join("")}`;
}

/**
 * An address cut into groups of four for comparing it with the one expected, start, middle and end; a "0x" prefix is a group
 * of its own. Joined back, the groups are the address exactly as given.
 */
export function addressGroups(address: string, size = 4): string[] {
  const prefix = /^0x/i.test(address) ? address.slice(0, 2) : "";
  const body = address.slice(prefix.length);
  const groups: string[] = prefix ? [prefix] : [];
  for (let i = 0; i < body.length; i += size) groups.push(body.slice(i, i + size));
  return groups;
}

/** Format and checksum check, run locally as the user types. The server still validates on its own. */
export function checkAddress(chain: ChainKey, raw: string): AddressCheck | null {
  const value = raw.trim();
  if (!value) return null;
  const kind = CHAINS[chain].kind;
  if (kind === "evm") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return { level: "error", message: tNow("addressCheck.evmFormat") };
    const body = value.slice(2);
    const mixed = /[a-f]/.test(body) && /[A-F]/.test(body);
    if (!mixed) return { level: "warn", message: tNow("addressCheck.noChecksum") };
    return eip55(value) === value ? { level: "ok", message: tNow("addressCheck.checksumOk") } : { level: "error", message: tNow("addressCheck.checksumBad") };
  }
  if (kind === "solana") {
    const bytes = base58Decode(value);
    if (!bytes) return { level: "error", message: tNow("addressCheck.solanaChars") };
    return bytes.length === 32 ? { level: "ok", message: tNow("addressCheck.solanaOk") } : { level: "error", message: tNow("addressCheck.solanaLength") };
  }
  return value.length >= 20 ? { level: "ok", message: tNow("addressCheck.simulatorOk") } : { level: "error", message: tNow("addressCheck.tooShort") };
}
