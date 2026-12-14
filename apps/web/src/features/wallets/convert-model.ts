import { parseUnits, type ChainKey, type ConvertRecipient } from "@diversify/shared";
import { checkAddress } from "@/lib/address-check";
import { normalizeDecimal } from "@/lib/format";

/** An address the owner types: confirmed with the master password and saved to the address book under a name. */
export interface FreshAddress {
  address: string;
  password: string;
  saveAs: string;
}
export const NO_FRESH_ADDRESS: FreshAddress = { address: "", password: "", saveAs: "" };

/** "self", "primary", "wallet:<id>", "address:<address>" or "new" (the typed address). */
export type RecipientChoice = string;

/** The recipient a choice stands for, as the API takes it; null while it isn't complete. */
export function recipientOf(choice: RecipientChoice | null, fresh: FreshAddress): ConvertRecipient | null {
  if (choice === null) return null;
  if (choice === "self" || choice === "primary") return { kind: choice };
  if (choice === "new") return fresh.address.trim() ? { kind: "address", address: fresh.address.trim() } : null;
  if (choice.startsWith("wallet:")) return { kind: "wallet", walletId: choice.slice("wallet:".length) };
  if (choice.startsWith("address:")) return { kind: "address", address: choice.slice("address:".length) };
  return null;
}

/** Whether the typed address can be used: a valid address for the chain, a password and a name for the address book. */
export function freshReady(chain: ChainKey, fresh: FreshAddress): boolean {
  const check = checkAddress(chain, fresh.address);
  return check !== null && check.level !== "error" && fresh.password !== "" && fresh.saveAs.trim() !== "";
}

/** The typed amount as base units; null when it doesn't parse or isn't above zero. Empty means "max" (everything free). */
export function amountOf(text: string, decimals: number): string | "max" | null {
  if (text.trim() === "") return "max";
  try {
    const v = parseUnits(normalizeDecimal(text), decimals);
    return v > 0n ? v.toString() : null;
  } catch {
    return null;
  }
}
