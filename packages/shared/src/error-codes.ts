import { z } from "zod";
import { redactSecrets } from "./redact.ts";

/**
 * The public error codes (docs/design/error-codes.md): one short, stable name for every kind of failure the owner can meet, with
 * what it means and what to do, the same in the panel, Telegram and MCP. Display only: the engine's own decisions (retries, holds)
 * come from engine/failure.ts and never read these.
 *
 * API, kept small on purpose: ERROR_CODES, errorCodeInfo(code), classifyError(input), redactSecrets(text).
 * A code, once shipped, keeps its meaning; a new case gets a new number.
 */

export const ErrorKind = z.enum(["asset", "market", "funds", "infrastructure", "config", "safety", "unknown"]);
export type ErrorKind = z.infer<typeof ErrorKind>;
export const ErrorStage = z.enum(["quote", "check", "simulation", "signing", "sending", "transfer", "network"]);
export type ErrorStage = z.infer<typeof ErrorStage>;

/** What kind of trouble an error is, as the owner sees it: one icon each in the panel. */
export const ErrorFamily = z.enum([
  "route",
  "liquidity",
  "market",
  "reverted",
  "safety",
  "funds",
  "fees",
  "limit",
  "access",
  "bridge",
  "network",
  "rate_limit",
  "provider",
  "unknown",
]);
export type ErrorFamily = z.infer<typeof ErrorFamily>;

/**
 * What happens next, as the owner reads it: the engine tries again by itself, the attempt is over (nothing more happens to it),
 * or it waits for the owner. Not the engine's own retry flag: a locked vault is retried, but only the owner unlocks it.
 */
export const ErrorNext = z.enum(["retries", "stopped", "needs_you"]);
export type ErrorNext = z.infer<typeof ErrorNext>;

/** The place in the panel where an error is fixed. */
export const ErrorFix = z.enum(["rpc", "connections", "cross_chain", "trading_mode", "strategy", "basket", "wallets", "vault"]);
export type ErrorFix = z.infer<typeof ErrorFix>;

export const DvfCode = z.string().regex(/^DVF-[A-Z]{2,3}-\d{3}$/);
export type DvfCode = z.infer<typeof DvfCode>;

export const ErrorCodeInfo = z.object({
  code: DvfCode,
  kind: ErrorKind,
  stage: ErrorStage,
  /** Whether the engine tries again by itself. */
  retryable: z.boolean(),
  /** A few words. */
  title: z.string(),
  /** One sentence: what happened. */
  meaning: z.string(),
  /** One sentence: what the owner can do. */
  action: z.string(),
  /** What kind of trouble it is, in the owner's words: the panel's icon for it (docs/design/error-display.md). */
  family: ErrorFamily,
  /** Where the owner fixes it; null when there is nothing to change. */
  fixIn: ErrorFix.nullable(),
  /** What happens next, in the owner's terms. */
  next: ErrorNext,
});
export type ErrorCodeInfo = z.infer<typeof ErrorCodeInfo>;

/** Each code's family, the place it is fixed and what comes next, kept apart so the entries below read as text. */
const PLACE: Record<string, readonly [ErrorFamily, ErrorFix | null, ErrorNext]> = {
  "DVF-BUY-001": ["route", "basket", "retries"],
  "DVF-BUY-002": ["route", "basket", "needs_you"],
  "DVF-BUY-003": ["route", "strategy", "retries"],
  "DVF-BUY-004": ["liquidity", "strategy", "retries"],
  "DVF-BUY-005": ["liquidity", null, "retries"],
  "DVF-BUY-006": ["reverted", null, "retries"],
  "DVF-BUY-007": ["reverted", "basket", "retries"],
  "DVF-BUY-008": ["liquidity", "strategy", "retries"],
  "DVF-BUY-009": ["liquidity", "basket", "retries"],
  "DVF-BUY-010": ["market", null, "retries"],
  "DVF-BUY-011": ["liquidity", "strategy", "retries"],
  "DVF-BUY-012": ["market", null, "retries"],
  "DVF-BUY-013": ["liquidity", null, "retries"],
  "DVF-BUY-014": ["reverted", null, "retries"],
  "DVF-BUY-015": ["safety", null, "stopped"],
  "DVF-FND-001": ["funds", "wallets", "needs_you"],
  "DVF-FND-002": ["fees", "wallets", "needs_you"],
  "DVF-FND-003": ["fees", "strategy", "retries"],
  "DVF-FND-004": ["limit", "strategy", "retries"],
  "DVF-TX-001": ["access", "vault", "needs_you"],
  "DVF-TX-002": ["access", "wallets", "needs_you"],
  "DVF-TX-003": ["access", "trading_mode", "needs_you"],
  "DVF-TX-004": ["network", null, "retries"],
  "DVF-TX-005": ["network", "wallets", "retries"],
  "DVF-TX-006": ["reverted", null, "stopped"],
  "DVF-TX-007": ["network", null, "retries"],
  "DVF-BRG-001": ["bridge", "cross_chain", "needs_you"],
  "DVF-BRG-002": ["bridge", null, "retries"],
  "DVF-BRG-003": ["access", "cross_chain", "needs_you"],
  "DVF-BRG-004": ["bridge", null, "retries"],
  "DVF-BRG-005": ["bridge", null, "needs_you"],
  "DVF-BRG-006": ["safety", null, "stopped"],
  "DVF-BRG-007": ["reverted", null, "stopped"],
  "DVF-BRG-008": ["bridge", null, "retries"],
  "DVF-RPC-001": ["rate_limit", "rpc", "retries"],
  "DVF-RPC-002": ["access", "rpc", "needs_you"],
  "DVF-RPC-003": ["network", "rpc", "retries"],
  "DVF-RPC-004": ["network", "rpc", "retries"],
  "DVF-RPC-005": ["network", "rpc", "stopped"],
  "DVF-PRV-001": ["rate_limit", "connections", "retries"],
  "DVF-PRV-002": ["provider", null, "retries"],
  "DVF-PRV-003": ["access", "connections", "needs_you"],
  "DVF-PRV-004": ["provider", null, "retries"],
  "DVF-GEN-000": ["unknown", null, "needs_you"],
};

const e = (code: string, kind: ErrorKind, stage: ErrorStage, retryable: boolean, title: string, meaning: string, action: string): ErrorCodeInfo => {
  const place = PLACE[code];
  if (!place) throw new Error(`${code} has no family`);
  return { code, kind, stage, retryable, title, meaning, action, family: place[0], fixIn: place[1], next: place[2] };
};

export const UNKNOWN_ERROR_CODE = "DVF-GEN-000";

/** Every code, in code order. */
export const ERROR_CODES: readonly ErrorCodeInfo[] = Object.freeze([
  e(
    "DVF-BUY-001",
    "asset",
    "quote",
    false,
    "No route for this token",
    "No venue on this chain trades this token for the strategy's coin.",
    "The token waits and is checked again. If it stays, remove it from the basket or pick an issuer on another chain.",
  ),
  e(
    "DVF-BUY-002",
    "asset",
    "quote",
    false,
    "Token not tradable",
    "The aggregator does not trade this token at all.",
    "Remove it from the basket or pick another issuer of the asset.",
  ),
  e(
    "DVF-BUY-003",
    "asset",
    "quote",
    false,
    "Quote refused",
    "The aggregator refused this exact request (often an amount below its minimum).",
    "Nothing to do for one buy; if it repeats, raise the buy size or the strategy's minimum.",
  ),
  e(
    "DVF-BUY-004",
    "market",
    "simulation",
    true,
    "Price moved (slippage)",
    "The price moved past the quote's minimum before the swap.",
    "A fresh quote is tried; the slippage limit stays as you set it. Raise it only if this repeats on a thin token.",
  ),
  e(
    "DVF-BUY-005",
    "market",
    "simulation",
    true,
    "A venue in the route failed",
    "A pool inside the route changed since the quote.",
    "A fresh quote is tried. Nothing to do unless it repeats for hours.",
  ),
  e(
    "DVF-BUY-006",
    "asset",
    "simulation",
    false,
    "Token account not ready",
    "A token account is not what the swap expects (token program, not opened).",
    "The token waits. If it repeats, report it with this code.",
  ),
  e(
    "DVF-BUY-007",
    "asset",
    "simulation",
    false,
    "Swap fails in simulation",
    "The swap reverted when simulated; nothing was signed or sent.",
    "The token waits. If it repeats, the token may block transfers: check it before buying more.",
  ),
  e(
    "DVF-BUY-008",
    "market",
    "check",
    true,
    "Price impact too high",
    "The buy would move the price more than the strategy allows.",
    "Wait for liquidity, buy smaller slices, or raise the impact limit.",
  ),
  e(
    "DVF-BUY-009",
    "market",
    "check",
    true,
    "Not enough liquidity",
    "The token's measured depth is too thin, or not measured yet, for this buy.",
    "The buy is cut or waits for a measurement. Pick a deeper issuer or chain if it stays.",
  ),
  e(
    "DVF-BUY-010",
    "market",
    "check",
    true,
    "Market closed",
    "The stock's market session is closed and its pricing policy waits for it.",
    "Nothing to do: the buy runs when the session opens.",
  ),
  e(
    "DVF-BUY-011",
    "market",
    "check",
    true,
    "Premium over the share price",
    "The token trades above its share's price by more than the limit.",
    "Wait, or raise the premium limit in the pricing policy.",
  ),
  e(
    "DVF-BUY-012",
    "market",
    "check",
    true,
    "Trading halted",
    "The issuer or the market halted this token.",
    "Nothing to do: it is checked again until the halt ends.",
  ),
  e(
    "DVF-BUY-013",
    "market",
    "check",
    true,
    "No reference price",
    "There is no independent price to check the quote against.",
    "Wait; on a small buy, a larger one may pass.",
  ),
  e(
    "DVF-BUY-014",
    "unknown",
    "simulation",
    true,
    "Swap failed, cause unknown",
    "The swap failed in simulation for a reason no rule knows.",
    "A fresh quote is tried a few times. If it repeats, report it with this code.",
  ),
  e(
    "DVF-BUY-015",
    "safety",
    "signing",
    false,
    "Unsafe transaction refused",
    "The provider's transaction differs from what was asked (recipient, amount, contract), so it was not signed.",
    "Nothing was sent. Report it with this code; do not switch the check off.",
  ),
  e(
    "DVF-FND-001",
    "funds",
    "simulation",
    false,
    "Not enough funds",
    "The wallet can't pay the amount, the network fee or the account deposit.",
    "Top up the wallet's coin or the network's gas coin.",
  ),
  e("DVF-FND-002", "funds", "check", true, "Waiting for gas", "The wallet's gas coin is at its reserve.", "Send a little of the network's coin to the wallet."),
  e(
    "DVF-FND-003",
    "funds",
    "check",
    true,
    "Fee over the limit",
    "The network or venue fee is above the strategy's fee limit.",
    "Wait for cheaper fees, buy less often, or raise the fee limit.",
  ),
  e(
    "DVF-FND-004",
    "funds",
    "check",
    true,
    "Strategy limit reached",
    "A limit of the strategy (daily cap, per-trade cap) holds the buy.",
    "Nothing to do, or raise the limit in the strategy.",
  ),
  e("DVF-TX-001", "config", "signing", true, "Key vault is locked", "The key vault is locked, so nothing can be signed.", "Unlock the vault in the panel."),
  e(
    "DVF-TX-002",
    "config",
    "signing",
    false,
    "No key for this wallet",
    "The wallet is watch-only or its key is missing.",
    "Import the wallet's key, or use another wallet.",
  ),
  e(
    "DVF-TX-003",
    "config",
    "signing",
    false,
    "Live trading is off",
    "Live trading or this kind of operation is switched off.",
    "Switch it on in Settings if you mean to trade live.",
  ),
  e(
    "DVF-TX-004",
    "infrastructure",
    "sending",
    true,
    "Transaction expired",
    "The transaction was not included before its blockhash or deadline expired.",
    "Nothing to do: the same buy is quoted again.",
  ),
  e(
    "DVF-TX-005",
    "infrastructure",
    "sending",
    true,
    "Another transaction got in first",
    "Another transaction of the wallet took the same nonce, or replaced it.",
    "Nothing to do unless it repeats; then check the wallet's pending transactions.",
  ),
  e(
    "DVF-TX-006",
    "asset",
    "sending",
    false,
    "Failed on chain",
    "The transaction was included and reverted; the network fee was spent.",
    "Check the transaction in the explorer; the money stayed in the wallet.",
  ),
  e(
    "DVF-TX-007",
    "infrastructure",
    "sending",
    true,
    "Transaction not found yet",
    "No node returns the transaction yet.",
    "Nothing to do: it is checked again.",
  ),
  e(
    "DVF-BRG-001",
    "asset",
    "transfer",
    false,
    "No route between chains",
    "No bridge route moves this coin between these chains.",
    "Keep the basket on the deposit's chain, or deposit on the lane's chain.",
  ),
  e(
    "DVF-BRG-002",
    "funds",
    "transfer",
    true,
    "Transfer amount too low",
    "The bridge's minimum is above the amount to move.",
    "Nothing to do: it moves when more money is owed to the lane.",
  ),
  e(
    "DVF-BRG-003",
    "config",
    "transfer",
    false,
    "Transfers between chains are off",
    "Cross-chain transfers are switched off.",
    "Switch them on in Settings › Cross-chain if you want them.",
  ),
  e("DVF-BRG-004", "infrastructure", "transfer", true, "No bridge quote", "The bridge did not quote this transfer.", "Nothing to do: it is asked again."),
  e(
    "DVF-BRG-005",
    "safety",
    "transfer",
    false,
    "Transfer needs recovery",
    "A transfer with money in transit stopped and waits for you.",
    "Open the transfer and resume or recover it.",
  ),
  e(
    "DVF-BRG-006",
    "safety",
    "transfer",
    false,
    "Bridge order refused",
    "The bridge's order differs from what was asked, so it was not signed.",
    "Nothing was sent. Report it with this code.",
  ),
  e(
    "DVF-BRG-007",
    "unknown",
    "transfer",
    false,
    "Transfer fails in simulation",
    "A step of the transfer reverted when simulated; nothing was signed or sent.",
    "The transfer stops before any money moves. If it repeats, report it with this code.",
  ),
  e(
    "DVF-BRG-008",
    "infrastructure",
    "transfer",
    true,
    "Transfer order expired",
    "The bridge order expired before its deposit was sent; nothing was deposited.",
    "Nothing to do: the money stays owed to the lane and a new transfer follows.",
  ),
  e(
    "DVF-RPC-001",
    "infrastructure",
    "network",
    true,
    "Network node is busy",
    "The chain's RPC node is rate limiting requests.",
    "Nothing to do for now; add your own RPC in Settings › Connections if it lasts.",
  ),
  e(
    "DVF-RPC-002",
    "config",
    "network",
    false,
    "Network node refused access",
    "The RPC node refused access (key missing, wrong or out of credit).",
    "Check the RPC and its key in Settings › Connections.",
  ),
  e(
    "DVF-RPC-003",
    "infrastructure",
    "network",
    true,
    "Network node unreachable",
    "The chain's RPC node can't be reached or answers with errors.",
    "Nothing to do: another node is tried. Add a second RPC if it lasts.",
  ),
  e(
    "DVF-RPC-004",
    "infrastructure",
    "network",
    true,
    "Network node too slow",
    "The chain's RPC node didn't answer in time.",
    "Nothing to do: it is tried again.",
  ),
  e(
    "DVF-RPC-005",
    "infrastructure",
    "network",
    false,
    "Network node rejected a request",
    "The RPC node rejected the request.",
    "If it repeats, try another RPC in Settings › Connections.",
  ),
  e(
    "DVF-PRV-001",
    "infrastructure",
    "quote",
    true,
    "Outside service is busy",
    "An outside service (aggregator, bridge, price source) is rate limiting requests.",
    "Nothing to do; a provider key in Settings › Connections raises the limit.",
  ),
  e(
    "DVF-PRV-002",
    "infrastructure",
    "quote",
    true,
    "Outside service is down",
    "An outside service is down, slow or unreachable.",
    "Nothing to do: it is tried again.",
  ),
  e(
    "DVF-PRV-003",
    "config",
    "quote",
    false,
    "Outside service refused the key",
    "An outside service refused the request (key missing or wrong).",
    "Check the provider's key in Settings › Connections.",
  ),
  e(
    "DVF-PRV-004",
    "infrastructure",
    "quote",
    true,
    "Outside service answered oddly",
    "An outside service answered in a shape the engine doesn't accept.",
    "Nothing to do: it is tried again. Report it if it lasts.",
  ),
  e(
    UNKNOWN_ERROR_CODE,
    "unknown",
    "network",
    true,
    "Unrecognised error",
    "No rule recognises this error; the text next to it is the original.",
    "If it repeats, report it with its text.",
  ),
]);

const BY_CODE = new Map(ERROR_CODES.map((info) => [info.code, info]));

/** One code's entry; an unknown code reads as DVF-GEN-000. */
export function errorCodeInfo(code: string | null | undefined): ErrorCodeInfo {
  return (code ? BY_CODE.get(code) : undefined) ?? (BY_CODE.get(UNKNOWN_ERROR_CODE) as ErrorCodeInfo);
}

export interface ClassifyInput {
  /** The recorded error text (any source; redacted again here). */
  text?: string | null;
  /** The engine's own code, when one was recorded: no_route, swap_slippage, price_impact, RPC_RATE_LIMITED, … */
  hint?: string | null;
  /** A transfer between chains reads "no route" and "no quote" as the bridge's. */
  area?: "buy" | "transfer";
}

export interface Classified {
  code: DvfCode;
  /** The text with secrets redacted, at most 300 characters. */
  detail: string;
}

type Rule = readonly [RegExp, DvfCode];

/** An HTTP status in its context ("HTTP 503", "Status: 429", "answered 403", "(429)"), never a bare number such as an amount. */
const S = String.raw`(?:HTTP(?: error)?|status(?: code)?|answered|code)\W{0,3}`;
const status = (codes: string) => String.raw`(?:${S}(?:${codes})\b|\((?:${codes})\))`;

/** Program-specific and route texts: matched before anything else. */
const SPECIFIC: readonly Rule[] = [
  // Safety checks of a provider's transaction (swap-guard, kyber-guard, uniswap-guard, relay order) and the executor's recipient check.
  // An order that expired before its deposit went out (engine/bridge.ts) is not a refused one.
  [/Relay order (?:has )?expired|Relay's quote no longer passes \(expired\)/i, "DVF-BRG-008"],
  [/Relay's quote (?:no longer passes|was not used)[^\n]*\bfee_over_limit\b/i, "DVF-FND-003"],
  // The order or quote differs from what was asked (chains/relay/order.ts, relay/checks.ts).
  [/RelayOrderError|Relay's quote (?:no longer passes|was not used)/i, "DVF-BRG-006"],
  [
    /safety check|SwapGuard|KyberGuard|UniswapGuard|the swap would pay|doesn't say who it pays|pays someone other than|not (?:a|the) pinned|not one of the transaction's signers/i,
    "DVF-BUY-015",
  ],
  // Jupiter Swap program errors (program-error.ts) and their hex forms; 6001 / 0x1771 and 6017 / 0x1781 are slippage.
  [
    /SlippageToleranceExceeded|ExactOutAmountNotMatched|custom program error: (?:0x1771|0x1781)\b|\bCustom"?:\s*(?:6001|6017)\b|\berror 60(?:01|17)\b|Error Number: 60(?:01|17)\b/i,
    "DVF-BUY-004",
  ],
  [/A venue inside the route failed|venue in the route kept failing/i, "DVF-BUY-005"],
  [/The cause isn't known; a fresh quote|swap kept failing in simulation/i, "DVF-BUY-014"],
  [/IncorrectTokenProgramID|InvalidTokenAccount|token account is not what the swap expects/i, "DVF-BUY-006"],
  [/InsufficientFunds|insufficient (?:funds|lamports)|exceeds balance|not enough for this transfer/i, "DVF-FND-001"],
  [/Too little received|INSUFFICIENT_OUTPUT_AMOUNT|price kept moving past the quote|returned \d+ below the minimum/i, "DVF-BUY-004"],
  [/TOKEN_NOT_TRADABLE|token is not tradable|token not found|\bcode 4011\b/i, "DVF-BUY-002"],
  [/AMOUNT_TOO_LOW|amount (?:is )?too low/i, "DVF-BRG-002"],
  [/No routes? found|NO_ROUTES_FOUND|COULD_NOT_FIND_ANY_ROUTE|could not find any route|route not found|\bcode 40(?:08|09|10)\b|no route/i, "DVF-BUY-001"],
];

/**
 * Outside services named in the text: their HTTP failures are the provider's, not the RPC's. After the engine's own code (a
 * recorded no_route says more than "Jupiter … failed (HTTP 400)"), before its RPC reading of the same error.
 */
const PROVIDER: readonly Rule[] = [
  [
    new RegExp(
      String.raw`(?:Jupiter|KyberSwap|Kyber|Uniswap API|Relay|dexscreener|coingecko|jupiter-price|Iris)\b[^\n]{0,80}(?:${status("429")}|rate limit)`,
      "i",
    ),
    "DVF-PRV-001",
  ],
  [new RegExp(String.raw`(?:Jupiter|KyberSwap|Uniswap API|Relay)\b[^\n]{0,80}(?:${status("40[13]")}|refused the request)`, "i"), "DVF-PRV-003"],
  [/(?:Jupiter|KyberSwap|Uniswap API|Relay)\b[^\n]{0,80}(?:unexpected shape|not JSON|invalid JSON|documented shape)/i, "DVF-PRV-004"],
  [
    new RegExp(
      String.raw`(?:Jupiter|KyberSwap|Uniswap API|Relay|dexscreener|coingecko|jupiter-price|Iris)\b[^\n]{0,80}(?:${status(String.raw`5\d\d`)}|timed? ?out|took longer|request failed|fetch failed|could not be read|unavailable)`,
      "i",
    ),
    "DVF-PRV-002",
  ],
  [/(?:Jupiter|KyberSwap|Uniswap API) \S+ failed \(HTTP 4\d\d/i, "DVF-BUY-003"],
];

/**
 * The engine's own codes (engine/failure.ts, lib/errors.ts, buy-checks, asset health, bridge). failure.ts's rate_limited,
 * forbidden and unreachable are left out: they read the RPC and the providers alike, so the text decides. The RPC_* and
 * TX_NOT_FOUND codes (RPC_HINTS) come after the providers' texts: lib/errors.ts reads a provider's 429 as RPC_RATE_LIMITED too.
 */
const HINTS: Record<string, DvfCode> = {
  no_route: "DVF-BUY-001",
  not_tradable: "DVF-BUY-002",
  quote_rejected: "DVF-BUY-003",
  swap_slippage: "DVF-BUY-004",
  swap_route: "DVF-BUY-005",
  token_account: "DVF-BUY-006",
  simulation_failed: "DVF-BUY-007",
  swap_unknown: "DVF-BUY-014",
  price_impact: "DVF-BUY-008",
  low_liquidity: "DVF-BUY-009",
  liquidity_unknown: "DVF-BUY-009",
  session_closed: "DVF-BUY-010",
  session_wait: "DVF-BUY-010",
  session: "DVF-BUY-010",
  premium: "DVF-BUY-011",
  halted: "DVF-BUY-012",
  no_reference_price: "DVF-BUY-013",
  independent_price: "DVF-BUY-013",
  insufficient_funds: "DVF-FND-001",
  fee_limit: "DVF-FND-003",
  aggregator_unavailable: "DVF-PRV-002",
  venue_unavailable: "DVF-PRV-002",
  cross_chain_disabled: "DVF-BRG-003",
};

/** Engine codes whose meaning depends on the area: a swap's refused quote is read by its text first, then as a refused quote. */
const AREA_HINTS: Record<"buy" | "transfer", Record<string, DvfCode>> = {
  transfer: { no_quote: "DVF-BRG-004" },
  buy: {},
};
const BUY_FALLBACK: Record<string, DvfCode> = { no_quote: "DVF-BUY-003" };

const RPC_HINTS: Record<string, DvfCode> = {
  RPC_RATE_LIMITED: "DVF-RPC-001",
  RPC_FORBIDDEN: "DVF-RPC-002",
  RPC_UNAVAILABLE: "DVF-RPC-003",
  RPC_TIMEOUT: "DVF-RPC-004",
  RPC_REFUSED: "DVF-RPC-005",
  TX_NOT_FOUND: "DVF-TX-007",
};

/** Generic texts, after the engine's code. */
const GENERIC: readonly Rule[] = [
  [/vault is locked|unlock the vault/i, "DVF-TX-001"],
  [/watch-only|holds no key/i, "DVF-TX-002"],
  [/live trading is not enabled|cross-chain execution is off/i, "DVF-TX-003"],
  [/expired before inclusion|blockhash not found|block height exceeded|blockhash expired/i, "DVF-TX-004"],
  [/nonce too low|replacement transaction underpriced|nonce has already been used/i, "DVF-TX-005"],
  [/On-chain failure/i, "DVF-TX-006"],
  [/Simulation failed|execution reverted|\bSTF\b|TRANSFER_FROM_FAILED/i, "DVF-BUY-007"],
  [/within the gas reserve|needs \S+ for network fees|Waiting for gas|top up gas/i, "DVF-FND-002"],
  [/fee limit|maxFeePct|fee is above/i, "DVF-FND-003"],
  [/price impact/i, "DVF-BUY-008"],
  [/session (?:is )?closed|market (?:is )?closed|waits for (?:a|the) session/i, "DVF-BUY-010"],
  [/premium/i, "DVF-BUY-011"],
  [/\bhalted\b/i, "DVF-BUY-012"],
  [/liquidity|too thin|depth/i, "DVF-BUY-009"],
  [/transaction .* not found|listed but not retrievable/i, "DVF-TX-007"],
  [new RegExp(`${status("429")}|too many requests|rate.?limit`, "i"), "DVF-RPC-001"],
  [new RegExp(`${status("40[13]")}|forbidden|access denied|unauthori[sz]ed`, "i"), "DVF-RPC-002"],
  [/timed? ?out|timeout/i, "DVF-RPC-004"],
  [new RegExp(`${status("50[0-4]")}|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket hang up|network can't be reached`, "i"), "DVF-RPC-003"],
];

/** Codes whose meaning changes for a transfer between chains. */
const TRANSFER: Partial<Record<DvfCode, DvfCode>> = {
  "DVF-BUY-001": "DVF-BRG-001",
  "DVF-BUY-003": "DVF-BRG-004",
  "DVF-BUY-007": "DVF-BRG-007",
};

const MAX_DETAIL = 300;

/**
 * What was recorded, read as one public code. First match wins: program- and route-specific texts, the engine's own code, the
 * providers' texts, the engine's RPC code, generic texts, else DVF-GEN-000. The input text is never returned unredacted.
 */
export function classifyError(input: ClassifyInput): Classified {
  const redacted = redactSecrets(input.text ?? "").trim();
  const detail = redacted.length > MAX_DETAIL ? `${redacted.slice(0, MAX_DETAIL)}…` : redacted;
  const code =
    SPECIFIC.find(([re]) => re.test(redacted))?.[1] ??
    (input.hint ? (HINTS[input.hint] ?? AREA_HINTS[input.area ?? "buy"][input.hint]) : undefined) ??
    PROVIDER.find(([re]) => re.test(redacted))?.[1] ??
    (input.hint ? RPC_HINTS[input.hint] : undefined) ??
    GENERIC.find(([re]) => re.test(redacted))?.[1] ??
    (input.hint && input.area !== "transfer" ? BUY_FALLBACK[input.hint] : undefined) ??
    UNKNOWN_ERROR_CODE;
  return { code: (input.area === "transfer" && TRANSFER[code]) || code, detail };
}

/** The code of a recorded failure, or null when nothing failed. */
export function errorCodeOf(text: string | null | undefined, hint?: string | null, area?: "buy" | "transfer"): DvfCode | null {
  if (!text && !hint) return null;
  return classifyError({ text: text ?? null, hint: hint ?? null, area: area ?? "buy" }).code;
}
