import { parseUnits, type ChainKey, type ConvertRecipient, type ConvertResult, type ConvertResultLeg } from "@diversify/shared";
import type { Mood } from "@diversify/shared/mascot";
import { batchMood, underWay } from "@/features/activity/batch-mood";
import { checkAddress } from "@/lib/address-check";
import { normalizeDecimal } from "@/lib/format";
import { fateUnknown } from "./send-model";

/** An input counted as failed whose transfer was signed and is not settled: it may have arrived. */
export const legInDoubt = (leg: Pick<ConvertResultLeg, "status" | "execution" | "forward">): boolean =>
  leg.status === "failed" && (fateUnknown(leg.execution) || (leg.forward !== null && fateUnknown(leg.forward)));

/** What the mascot does over a conversion: the step of its transactions the engine took last, then what came of all the inputs. */
export function convertMood({ total, done, failed, legs }: Pick<ConvertResult, "total" | "done" | "failed" | "legs">): Mood {
  if (legs.some(legInDoubt)) return "check";
  if (done + failed >= total) return done === total ? "glad" : done > 0 ? "partial" : "sad";
  const transactions = legs.flatMap((leg) => (leg.forward ? [leg.execution, leg.forward] : [leg.execution]));
  // Between a swap and the transfer that sends it on, nothing is under way.
  return underWay(transactions) ? batchMood(transactions) : "wait";
}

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
