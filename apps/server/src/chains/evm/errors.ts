import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, HttpRequestError, RpcRequestError, decodeErrorResult, parseAbi } from "viem";
import type { Abi } from "viem";
import type { ProgramFailure } from "../solana/program-error.ts";
import { diversifyVaultAbi, diversifyVaultFactoryAbi } from "./vault-abi.ts";

/** The Universal Router's own words for a price that moved past the floor. */
const routerErrorsAbi = parseAbi(["error V3TooLittleReceived()", "error V2TooLittleReceived()", "error V4TooLittleReceived(uint256, uint256)"]);
/** Custom errors of the vault, its factory and the router, so a revert reads "ExceedsMaxPerTrade(10, 5)" instead of a selector. */
const KNOWN_ERRORS = [...diversifyVaultAbi, ...diversifyVaultFactoryAbi, ...routerErrorsAbi] as unknown as Abi;

/**
 * A swap that reverted because it would pay less than its floor, by the pinned routers' own reasons: V3 routers "Too little received", V2
 * routers "INSUFFICIENT_OUTPUT_AMOUNT", the Universal Router V*TooLittleReceived, KyberSwap "Return amount is not enough". Only these are a
 * market condition; any other revert stays a failed simulation.
 */
export function slippageRevert(reason: string | null): ProgramFailure | undefined {
  if (!reason || !/too ?little ?received|INSUFFICIENT_OUTPUT_AMOUNT|Return amount is not enough/i.test(reason)) return undefined;
  return { programId: null, code: null, instruction: null, name: null, kind: "slippage" };
}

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

/** A contract chooses the text it reverts with, and a node repeats it: stored and shown as one short line without control or invisible characters. */
const shown = (text: string): string => [...text.replace(/[\p{C}\p{Z}]+/gu, " ")].slice(0, 300).join("");

/**
 * One line for an RPC failure: the node's own words (viem's `details`) with viem's summary after them. viem's summary alone
 * names a JSON-RPC error by its code: every -32000 reads "Missing or invalid parameters", whether the node refused a stale
 * nonce, an underpriced replacement or a transaction it can't pay for.
 */
export function rpcReason(err: unknown): string {
  if (!(err instanceof BaseError)) return err instanceof Error ? err.message : String(err);
  return shown(nodeWords(err));
}

function nodeWords(err: BaseError): string {
  const summary = (err.shortMessage.split("\n")[0] ?? "").trim();
  const said = (err.details?.split("\n")[0] ?? "").trim();
  if (!said || said === summary) return summary;
  return summary ? `${said} (${summary.replace(/\.$/, "")})` : said;
}

/** `err` and its causes, through viem errors, plain Errors and the raw JSON-RPC error object; at most 9 (a chain can loop). */
function causeChain(err: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let e = err; e !== null && e !== undefined && chain.length < 9; e = (e as { cause?: unknown }).cause) chain.push(e);
  return chain;
}

/**
 * The call ran and failed deterministically (revert, no data from a missing contract, no funds), not an RPC outage.
 * Judged on what the node answered, never on viem's own wording: viem calls any JSON-RPC -32603 from a contract read
 * "reverted" (ContractFunctionRevertedError, with the node's message as its reason), an overloaded node's internal
 * error included. Anything the node did not say failed in execution is an outage, to retry.
 */
export function isExecutionFailure(err: unknown): boolean {
  const chain = causeChain(err);
  // An HTTP error status is a failing node or the proxy in front of it, whatever its body says (viem retries it too).
  if (chain.some((e) => (e instanceof HttpRequestError || e instanceof RpcRequestError) && (e.status === 429 || (e.status ?? 0) >= 500))) return false;
  // Revert bytes come only from the EVM: on the node's error, or in a provider's { data } wrapper (Hardhat, MetaMask).
  if (chain.some((e) => revertDataOf(e) !== null || revertDataOf((e as { data?: unknown } | null)?.data) !== null)) return true;
  // A read that returned "0x": no contract at the address.
  if (chain.some((e) => e instanceof ContractFunctionZeroDataError)) return true;
  // The node's message (`details` of viem errors, the message of plain ones), not viem's summaries ("… reverted.").
  const said = chain.map((e) => (e instanceof BaseError ? e.details : e instanceof Error ? e.message : typeof e === "string" ? e : ""));
  return /revert|insufficient funds|gas required exceeds|out of gas|invalid opcode/.test(said.join(" | ").toLowerCase());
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
  return shown(reasonOf(err));
}

function reasonOf(err: unknown): string {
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
  return message.split("\n")[0] ?? "unknown error";
}
