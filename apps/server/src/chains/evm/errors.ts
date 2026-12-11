import { BaseError, ContractFunctionRevertedError, decodeErrorResult } from "viem";
import type { Abi } from "viem";
import { diversifyVaultAbi, diversifyVaultFactoryAbi } from "./vault-abi.ts";

/** Custom errors of the vault and its factory, so a revert reads "ExceedsMaxPerTrade(10, 5)" instead of a selector. */
const KNOWN_ERRORS = [...diversifyVaultAbi, ...diversifyVaultFactoryAbi] as unknown as Abi;

function formatDecoded(errorName: string, args: readonly unknown[] | undefined): string {
  const text = args?.map(String).join(", ") ?? "";
  return errorName === "Error" ? text : `${errorName}(${text})`;
}

/** Thrown by quote() when no DEX has a usable route (as opposed to an RPC failure, which is rethrown). */
export class NoRouteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoRouteError";
  }
}

/** Vault mode: no route exists through pools the owner allowlisted. The owner has to sign a `setPools` update. */
export class VaultPoolsNotAllowedError extends Error {
  /** Pools the routes would cross that are not allowlisted. */
  readonly pools: string[];
  constructor(message: string, pools: string[]) {
    super(message);
    this.name = "VaultPoolsNotAllowedError";
    this.pools = pools;
  }
}

/** Vault mode: the pool pays less than the vault's TWAP floor allows, so the swap would revert. Skip the trade. */
export class MarketOffTwapError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketOffTwapError";
  }
}

/** The address has no readable ERC-20 interface (missing code or decimals()). */
export class NotTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotTokenError";
  }
}

/** Every message in the error chain (short message, details, causes), lowercased, for pattern matching. */
export function errorText(err: unknown): string {
  const parts: string[] = [];
  const visit = (e: unknown, depth: number): void => {
    if (e === null || e === undefined || depth > 8) return;
    if (e instanceof BaseError) {
      parts.push(e.shortMessage, e.details);
      visit(e.cause, depth + 1);
    } else if (e instanceof Error) {
      parts.push(e.message);
      visit(e.cause, depth + 1);
    } else {
      parts.push(String(e));
    }
  };
  visit(err, 0);
  return parts.join(" | ").toLowerCase();
}

/** The call ran and failed deterministically (revert, no data from a missing contract, no funds), not an RPC outage. */
export function isExecutionFailure(err: unknown): boolean {
  if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)) return true;
  return /revert|returned no data|insufficient funds|gas required exceeds|out of gas|invalid opcode/.test(errorText(err));
}

function revertDataOf(e: unknown): string | null {
  const data = (e as { data?: unknown } | null)?.data;
  return typeof data === "string" && /^0x[0-9a-fA-F]{8,}$/.test(data) ? data : null;
}

function findRevertData(err: unknown): string | null {
  if (!(err instanceof BaseError)) return null;
  return revertDataOf(err.walk((e) => revertDataOf(e) !== null));
}

/** Human-readable revert reason: Error(string), Panic(uint256), a custom error selector, or the RPC message. */
export function revertReason(err: unknown): string {
  if (err instanceof BaseError) {
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      if (reverted.reason) return reverted.reason;
      if (reverted.data) return formatDecoded(reverted.data.errorName, reverted.data.args);
    }
  }
  const data = findRevertData(err);
  if (data) {
    try {
      const decoded = decodeErrorResult({ abi: KNOWN_ERRORS, data: data as `0x${string}` });
      return formatDecoded(decoded.errorName, decoded.args);
    } catch {
      return `reverted with custom error ${data.slice(0, 10)}`;
    }
  }
  const message = err instanceof BaseError ? err.shortMessage : err instanceof Error ? err.message : String(err);
  return message.split("\n")[0]?.slice(0, 300) ?? "unknown error";
}
