import { findAssociatedTokenPda } from "@solana-program/token";
import { address as solanaAddress, isAddress as isSolanaAddress } from "@solana/kit";
import { bytesToHex, decodeFunctionData, encodeFunctionData, hexToBytes, isAddress, maxUint256, parseAbi, type Hex } from "viem";
import {
  RELAY_CHAIN_INFO,
  RELAY_CHAINS,
  RELAY_EVM_DEPOSITORY,
  RELAY_EVM_ROUTERS,
  RELAY_SOLANA,
  relayStable,
  SOLANA_PROGRAMS,
  type RelayChain,
  type RelayChainInfo,
  type RelayMove,
} from "./contracts.ts";
import { chainOfProtocolId, RelayOrderError, relayOrderId } from "./order.ts";
import { type RelayEvmTx, type RelayQuote, RelayQuoteSchema, type RelayStep } from "./schema.ts";

/**
 * The checks a Relay quote passes before anything in it is signed (docs/CHAIN_LANES.md, "Checks before signing"; AGENTS.md money
 * rule 4). The quote is untrusted input: every field that decides where money goes is compared with what we asked for and with the
 * contracts and programs pinned in contracts.ts, never with another field of the same answer, except where the answer's own hash
 * ties them together.
 *
 * How the pieces bind. The deposit carries the id of Relay's settlement order, and that id is a hash of the whole order (order.ts):
 * recipient, currency, floor of the output, refunds, the contract that fills. We recompute the hash from the order we read and
 * require the deposit to carry it, so the money is committed to the order we checked and to nothing else. The deposit itself must go
 * to the pinned depository, for the exact amount, credited to our own wallet.
 *
 * Refused by default: a quote that does not look exactly like the stablecoin deposits Relay's cross-chain API builds today
 * (EVM: an exact `approve` then `depositErc20` on the depository; Solana: one `deposit_token` instruction) is refused with the reason,
 * and the credits stay owed. The caller simulates the exact transaction afterwards; that is not repeated here.
 *
 * Not carried over from the quote: gas fields (a quote's `maxPriorityFeePerGas` is a way to burn the wallet's coin; the driver
 * sets its own), lookup tables (the one instruction fits without) and every URL.
 */

export type RelayRefusal =
  | "bad_expectation"
  | "unsupported_route"
  | "malformed"
  | "wallet_mismatch"
  | "route_mismatch"
  | "no_order"
  | "order_mismatch"
  | "unexpected_step"
  | "wrong_target"
  | "wrong_spender"
  | "unlimited_approval"
  | "wrong_amount"
  | "bad_calldata"
  | "bad_value"
  | "unexpected_program"
  | "unexpected_instruction"
  | "bad_accounts"
  | "priority_fee"
  | "expired"
  | "fee_over_limit"
  | "slippage_over_limit";

export interface ExpectedRelayMove extends RelayMove {
  /** What the move may cost, network fee included: `amount - quoted output + network fee` is at most this share of the amount. */
  maxFeePct: number;
  /** Our own estimate of the origin network fee, USD (engine/lane-gas.ts). The larger of it and the quote's figure counts. */
  ownGasUsd: number;
  /** What one whole coin of the origin chain is worth, USD: prices the fee a Solana quote's own transaction pays. */
  coinUsd: number;
  /** The floor the order guarantees may sit at most this far under the quoted output (default DEFAULT_MAX_SLIPPAGE_PCT). */
  maxSlippagePct?: number;
  /** Solana only: the most a compute-budget price x limit in the quote may pay (default DEFAULT_MAX_PRIORITY_LAMPORTS). */
  maxPriorityLamports?: number;
  /** Unix seconds (not Date.now()). */
  now: number;
}

export const DEFAULT_MAX_SLIPPAGE_PCT = 0.5;
export const DEFAULT_MAX_PRIORITY_LAMPORTS = 100_000;
/** An order that expires sooner than this after `now` is refused: the deposit might land after it. */
export const ORDER_MIN_TTL_SEC = 60;

export interface VerifiedEvmTx {
  family: "evm";
  id: "approve" | "deposit";
  chainId: number;
  from: string;
  to: string;
  data: Hex;
  value: 0n;
}
export interface VerifiedSolanaInstruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}
export interface VerifiedSolanaTx {
  family: "svm";
  id: "deposit";
  instructions: VerifiedSolanaInstruction[];
}
export type VerifiedStep = VerifiedEvmTx | VerifiedSolanaTx;

export type RelayVerdict =
  | {
      ok: true;
      /** The id to poll status with (Relay's `requestId`). */
      requestId: string;
      /** The recomputed settlement order id the deposit carries. */
      orderId: Hex;
      /** In order; sign each, wait for it to be mined, then the next. */
      steps: VerifiedStep[];
      /** Destination base units: what Relay quotes, and the least the order guarantees. */
      quotedOut: bigint;
      minimumOut: bigint;
      /** Unix seconds: the order's own deadline (an unfilled deposit is refundable after it). */
      orderDeadline: number;
      /** Relay's estimate of the origin network fee, USD, approval included; null when not given. */
      originGasUsd: number | null;
      /** The network fee the limit was held against, USD: the larger of Relay's figure and our own. */
      networkFeeUsd: number;
      /** What the move costs in all, network fee included, and its share of the amount: what the limit was held against. */
      costUsd: number;
      costPct: number;
      /** The most the network fee may be before the move is over the limit, USD. */
      networkFeeRoomUsd: number;
    }
  /** `costUsd` and `costPct`: what the move would cost, when that is what refused it. */
  | { ok: false; code: RelayRefusal; reason: string; costUsd?: number; costPct?: number };

class Refuse extends Error {
  readonly code: RelayRefusal;
  readonly cost: { costUsd: number; costPct: number } | undefined;
  constructor(code: RelayRefusal, reason: string, cost?: { costUsd: number; costPct: number }) {
    super(reason);
    this.code = code;
    this.cost = cost;
  }
}
const refuse = (code: RelayRefusal, reason: string, cost?: { costUsd: number; costPct: number }): never => {
  throw new Refuse(code, reason, cost);
};

const ERC20_APPROVE = parseAbi(["function approve(address spender, uint256 amount) returns (bool)"]);
const DEPOSIT_ERC20 = parseAbi(["function depositErc20(address depositor, address token, uint256 amount, bytes32 id)"]);

/** Anchor discriminator of `deposit_token`: sha256("global:deposit_token")[0..8] (the test recomputes it). */
const DEPOSIT_TOKEN_DISCRIMINATOR: Hex = "0x0b9c60da27a3b413";
const DEPOSIT_TOKEN_DATA_BYTES = 8 + 8 + 32;
const ATA_CREATE = 0;
const ATA_CREATE_IDEMPOTENT = 1;
const CB_SET_LIMIT = 2;
const CB_SET_PRICE = 3;
/** What the runtime gives each instruction when no limit is set, and the most one transaction may have. */
const DEFAULT_COMPUTE_UNITS = 200_000n;
const MAX_COMPUTE_UNITS = 1_400_000n;
const PPM = 1_000_000n;

/**
 * Verifies `quote` (the raw or the parsed answer of `POST /quote/v2`) against what was asked. Async only because Solana token account
 * addresses are derived. It does not throw for a quote it dislikes: it returns the refusal.
 */
export async function verifyRelayQuote(quote: unknown, expected: ExpectedRelayMove): Promise<RelayVerdict> {
  try {
    return await verify(quote, expected);
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, code: err.code, reason: err.message, ...err.cost };
    if (err instanceof RelayOrderError) return { ok: false, code: "order_mismatch", reason: err.message };
    throw err;
  }
}

interface Coin {
  address: string;
  decimals: number;
}

/** `expected`, validated, with the pinned facts of both chains resolved. */
interface Move {
  originChain: RelayChain;
  destChain: RelayChain;
  origin: RelayChainInfo;
  dest: RelayChainInfo;
  originCoin: Coin;
  destCoin: Coin;
  amount: bigint;
  user: string;
  recipient: string;
  refundTo: string;
  maxFeePpm: bigint;
  ownGasUsd: number;
  coinUsd: number;
  maxSlippagePpm: bigint;
  maxPriorityLamports: bigint;
  now: number;
}

type Family = RelayChainInfo["family"];

function pctToPpm(name: string, pct: number): bigint {
  if (!Number.isFinite(pct) || pct < 0 || pct >= 100) return refuse("bad_expectation", `${name} must be a percentage from 0 to under 100`);
  return BigInt(Math.round(pct * 10_000));
}

function isWallet(family: Family, value: string): boolean {
  return family === "evm" ? isAddress(value, { strict: false }) : isSolanaAddress(value);
}

function sameAccount(family: Family, a: string, b: string): boolean {
  return family === "evm" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function readExpected(e: ExpectedRelayMove): Move {
  if (!RELAY_CHAINS.includes(e.originChain) || !RELAY_CHAINS.includes(e.destChain))
    return refuse("unsupported_route", "Relay moves only between Ethereum, BNB Smart Chain and Solana");
  if (e.originChain === e.destChain)
    return refuse("unsupported_route", "A move within one chain is not a Relay transfer (same-chain swaps are not verifiable here)");
  const originCoin = relayStable(e.originChain, e.originCurrency);
  const destCoin = relayStable(e.destChain, e.destCurrency);
  if (!originCoin || !destCoin) return refuse("unsupported_route", "Only the USDT and USDC of CHAIN_STABLES move through Relay");
  if (e.amount <= 0n) return refuse("bad_expectation", "The amount must be positive");
  if (!Number.isFinite(e.now) || e.now <= 0) return refuse("bad_expectation", "now must be Unix seconds");
  const origin = RELAY_CHAIN_INFO[e.originChain];
  const dest = RELAY_CHAIN_INFO[e.destChain];
  if (!isWallet(origin.family, e.user) || !isWallet(origin.family, e.refundTo))
    return refuse("bad_expectation", "user and refundTo must be addresses on the origin chain");
  if (!isWallet(dest.family, e.recipient)) return refuse("bad_expectation", "recipient must be an address on the destination chain");
  if (!Number.isFinite(e.ownGasUsd) || e.ownGasUsd < 0) return refuse("bad_expectation", "ownGasUsd must be a known, non-negative fee");
  if (!Number.isFinite(e.coinUsd) || e.coinUsd <= 0) return refuse("bad_expectation", "coinUsd must be a known price");
  const maxPriority = e.maxPriorityLamports ?? DEFAULT_MAX_PRIORITY_LAMPORTS;
  if (!Number.isInteger(maxPriority) || maxPriority < 0) return refuse("bad_expectation", "maxPriorityLamports must be a non-negative integer");
  return {
    originChain: e.originChain,
    destChain: e.destChain,
    origin,
    dest,
    originCoin,
    destCoin,
    amount: e.amount,
    user: e.user,
    recipient: e.recipient,
    refundTo: e.refundTo,
    maxFeePpm: pctToPpm("maxFeePct", e.maxFeePct),
    ownGasUsd: e.ownGasUsd,
    coinUsd: e.coinUsd,
    maxSlippagePpm: pctToPpm("maxSlippagePct", e.maxSlippagePct ?? DEFAULT_MAX_SLIPPAGE_PCT),
    maxPriorityLamports: BigInt(maxPriority),
    now: e.now,
  };
}

async function verify(raw: unknown, expected: ExpectedRelayMove): Promise<RelayVerdict> {
  const move = readExpected(expected);
  const parsed = RelayQuoteSchema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    return refuse("malformed", `The quote does not have the shape Relay documents (${where.join("; ")})`);
  }
  const quote = parsed.data;

  checkRoute(quote, move);
  const order = checkOrder(quote, move);
  const solana = move.origin.family === "evm" ? null : await checkSolanaSteps(quote.steps, move, order.id);
  const steps = solana?.steps ?? checkEvmSteps(quote.steps, move, order.id);
  // A Solana transaction is signed as quoted, so its fee is known exactly; it counts when it is the largest figure.
  const cost = solana ? checkCost(quote, move, order.expectedOut, (Number(solana.feeLamports) / 1e9) * move.coinUsd) : order.cost;

  const originGas = quotedGasUsd(quote);
  return {
    ok: true,
    requestId: quote.requestId,
    orderId: order.id,
    steps,
    quotedOut: order.expectedOut,
    minimumOut: order.minimumOut,
    orderDeadline: order.deadline,
    originGasUsd: originGas,
    ...cost,
  };
}

function quotedGasUsd(quote: RelayQuote): number | null {
  const usd = quote.fees?.gas?.amountUsd === undefined ? Number.NaN : Number(quote.fees.gas.amountUsd);
  return Number.isFinite(usd) && usd >= 0 ? usd : null;
}

/** The quote's own summary of the move: who, which coins on which chains, how much. */
function checkRoute(quote: RelayQuote, m: Move): void {
  const { sender, recipient, currencyIn, currencyOut } = quote.details;
  if (!sameAccount(m.origin.family, sender, m.user)) refuse("wallet_mismatch", "The quote's sender is not the source wallet");
  if (!sameAccount(m.dest.family, recipient, m.recipient)) refuse("wallet_mismatch", "The quote's recipient is not the destination wallet");
  if (currencyIn.currency.chainId !== m.origin.relayChainId || !sameAccount(m.origin.family, currencyIn.currency.address, m.originCoin.address))
    refuse("route_mismatch", "The quote's input is not the origin coin on the origin chain");
  if (currencyOut.currency.chainId !== m.dest.relayChainId || !sameAccount(m.dest.family, currencyOut.currency.address, m.destCoin.address))
    refuse("route_mismatch", "The quote's output is not the destination coin on the destination chain");
  if (BigInt(currencyIn.amount) !== m.amount) refuse("route_mismatch", `The quote takes ${currencyIn.amount} instead of ${m.amount}`);
}

interface CheckedOrder {
  id: Hex;
  expectedOut: bigint;
  minimumOut: bigint;
  deadline: number;
  cost: Cost;
}

/** The fill or refund contract an order names for a chain: one of Relay's pinned routers on EVM (a padded address), nothing on Solana. */
function extraDataAllowed(chain: RelayChain, extraData: string): boolean {
  if (RELAY_CHAIN_INFO[chain].family === "svm") return extraData === "0x";
  const router = /^0x0{24}([0-9a-fA-F]{40})$/.exec(extraData)?.[1];
  return router !== undefined && (RELAY_EVM_ROUTERS[chain] ?? []).includes(`0x${router.toLowerCase()}`);
}

/** The depository the origin chain's deposit must go to: the pinned EVM contract, or the pinned Solana program. */
function pinnedDepository(m: Move): string {
  const pinned = m.origin.family === "evm" ? RELAY_EVM_DEPOSITORY[m.originChain] : RELAY_SOLANA.depositoryProgram;
  return pinned ?? refuse("unsupported_route", `No Relay depository is pinned for ${m.originChain}, so it cannot be verified`);
}

/** The settlement order: what it pays to whom, what it refunds to whom, and that the id the deposit carries is the hash of exactly this. */
function checkOrder(quote: RelayQuote, m: Move): CheckedOrder {
  const proto = quote.protocol?.v2;
  if (!proto) return refuse("no_order", "The quote carries no settlement order to verify, so the recipient cannot be bound to the deposit");
  const order = proto.orderData;
  if (order.version !== "v1") return refuse("order_mismatch", `Unknown order version ${order.version.slice(0, 16)}`);
  if (order.fees.length > 0) return refuse("order_mismatch", "The order pays fees to third parties");
  if (order.output.calls.length > 0) return refuse("order_mismatch", "The order runs calls on the destination chain");

  const [input, ...otherInputs] = order.inputs;
  if (!input || otherInputs.length > 0) return refuse("order_mismatch", "The order has not exactly one input");
  const pay = input.payment;
  if (pay.chainId !== m.origin.protocolChainId || !sameAccount(m.origin.family, pay.currency, m.originCoin.address) || BigInt(pay.amount) !== m.amount)
    return refuse("order_mismatch", "The order's input is not the amount of the origin coin on the origin chain");

  let originRefunds = 0;
  for (const refund of input.refunds) {
    const chain = chainOfProtocolId(refund.chainId);
    if (chain === null || (chain !== m.originChain && chain !== m.destChain))
      return refuse("order_mismatch", "The order refunds on a chain that is neither of the two");
    const onOrigin = chain === m.originChain;
    const family = RELAY_CHAIN_INFO[chain].family;
    if (!sameAccount(family, refund.recipient, onOrigin ? m.refundTo : m.recipient))
      return refuse("wallet_mismatch", `The order refunds to a wallet that is not ours (${onOrigin ? "origin" : "destination"} chain)`);
    if (!sameAccount(family, refund.currency, onOrigin ? m.originCoin.address : m.destCoin.address))
      return refuse("order_mismatch", "The order refunds in a coin other than the one it takes");
    if (!extraDataAllowed(chain, refund.extraData)) return refuse("order_mismatch", "The order names a refund contract that is not Relay's pinned router");
    if (refund.deadline < m.now + ORDER_MIN_TTL_SEC) return refuse("expired", "The order's refund deadline is too close or past");
    if (onOrigin) originRefunds++;
  }
  if (originRefunds === 0) return refuse("wallet_mismatch", "The order has no refund to the source wallet on the origin chain");

  const out = order.output;
  if (out.chainId !== m.dest.protocolChainId) return refuse("order_mismatch", "The order pays out on a chain other than the destination");
  const [payment, ...otherPayments] = out.payments;
  if (!payment || otherPayments.length > 0) return refuse("order_mismatch", "The order does not have exactly one output payment");
  if (!sameAccount(m.dest.family, payment.recipient, m.recipient))
    return refuse("wallet_mismatch", "The order pays a wallet that is not the destination wallet");
  if (!sameAccount(m.dest.family, payment.currency, m.destCoin.address))
    return refuse("order_mismatch", "The order pays out a coin other than the destination coin");
  if (!extraDataAllowed(m.destChain, out.extraData)) return refuse("order_mismatch", "The order names a fill contract that is not Relay's pinned router");
  if (out.deadline < m.now + ORDER_MIN_TTL_SEC) return refuse("expired", "The quote's order has expired or expires too soon");

  const details = proto.paymentDetails;
  if (
    details.chainId !== m.origin.protocolChainId ||
    !sameAccount(m.origin.family, details.depository, pinnedDepository(m)) ||
    !sameAccount(m.origin.family, details.currency, m.originCoin.address) ||
    BigInt(details.amount) !== m.amount
  )
    return refuse("order_mismatch", "The payment details do not name the pinned depository, the origin coin and the amount");

  const expectedOut = BigInt(payment.expectedAmount);
  const minimumOut = BigInt(payment.minimumAmount);
  const shown = quote.details.currencyOut;
  if (BigInt(shown.amount) !== expectedOut || (shown.minimumAmount !== undefined && BigInt(shown.minimumAmount) !== minimumOut))
    return refuse("order_mismatch", "The output the quote shows is not the output of its order");

  const cost = checkCost(quote, m, expectedOut);
  // The order only guarantees its floor, so the floor is bounded too: the quoted output alone proves nothing.
  if (minimumOut * PPM < expectedOut * (PPM - m.maxSlippagePpm)) {
    const slipPct = Number(((expectedOut - minimumOut) * PPM) / expectedOut) / 10_000;
    return refuse(
      "slippage_over_limit",
      `The order guarantees ${slipPct.toFixed(3)}% less than it quotes, over the ${Number(m.maxSlippagePpm) / 10_000}% allowed`,
    );
  }

  const id = relayOrderId(order);
  if (id.toLowerCase() !== proto.orderId.toLowerCase()) return refuse("order_mismatch", "The quote's order id is not the hash of its order data");
  return { id, expectedOut, minimumOut, deadline: out.deadline, cost };
}

interface Cost {
  networkFeeUsd: number;
  costUsd: number;
  costPct: number;
  networkFeeRoomUsd: number;
}

/**
 * What comes out against what goes in, both as dollars (the price between the coins is part of the cost), and the network fee the source
 * wallet pays on top: the largest of the quote's figure, our estimate and, where it is known, what the transaction itself pays.
 */
function checkCost(quote: RelayQuote, m: Move, expectedOut: bigint, exactGasUsd = 0): Cost {
  const gasUsd = Math.max(quotedGasUsd(quote) ?? 0, m.ownGasUsd, exactGasUsd);
  const scale = Math.max(m.originCoin.decimals, m.destCoin.decimals);
  const inScaled = m.amount * 10n ** BigInt(scale - m.originCoin.decimals);
  const keptScaled = inScaled - expectedOut * 10n ** BigInt(scale - m.destCoin.decimals);
  // Rounded up: a fraction of a unit never lets a quote through.
  const costScaled = keptScaled + BigInt(Math.ceil(gasUsd * 1e6)) * 10n ** BigInt(scale - 6);
  const usd = (scaled: bigint) => Number(scaled) / 10 ** scale;
  const costPct = Number((costScaled * PPM) / inScaled) / 10_000;
  if (costScaled * PPM > inScaled * m.maxFeePpm)
    return refuse(
      "fee_over_limit",
      `The quote costs ${costPct.toFixed(3)}% of the amount with $${gasUsd.toFixed(4)} of network fee, over the ${Number(m.maxFeePpm) / 10_000}% bridge fee limit`,
      { costUsd: usd(costScaled), costPct },
    );
  return { networkFeeUsd: gasUsd, costUsd: usd(costScaled), costPct, networkFeeRoomUsd: usd((inScaled * m.maxFeePpm) / PPM - keptScaled) };
}

// --- EVM -----------------------------------------------------------------------------------------------------------------

function onlyEvmTx(step: RelayStep): RelayEvmTx {
  const [item, ...more] = step.items;
  if (!item || more.length > 0) return refuse("unexpected_step", `Step ${step.id} does not have exactly one transaction`);
  if (step.kind !== "transaction" || !("to" in item.data)) return refuse("unexpected_step", `Step ${step.id} is not an EVM transaction`);
  return item.data;
}

function checkEvmSteps(steps: RelayQuote["steps"], m: Move, orderId: Hex): VerifiedStep[] {
  const depository =
    RELAY_EVM_DEPOSITORY[m.originChain] ?? refuse("unsupported_route", `No Relay depository is pinned for ${m.originChain}, so it cannot be verified`);
  const ids = steps.map((s) => s.id).join(",");
  if (ids !== "deposit" && ids !== "approve,deposit")
    return refuse("unexpected_step", `Unexpected steps (${ids.slice(0, 60)}): only an approval then a deposit are allowed`);

  const common = (tx: RelayEvmTx, to: string, id: "approve" | "deposit") => {
    if (tx.chainId !== m.origin.relayChainId) return refuse("route_mismatch", `The ${id} transaction is for another chain`);
    if (!sameAccount("evm", tx.from, m.user)) return refuse("wallet_mismatch", `The ${id} transaction is not sent by the source wallet`);
    if (!sameAccount("evm", tx.to, to)) return refuse("wrong_target", `The ${id} transaction goes to ${tx.to.slice(0, 42)}, not to ${to}`);
    if (BigInt(tx.value) !== 0n) return refuse("bad_value", `The ${id} transaction sends native coin (a token transfer carries no value)`);
  };
  const verified = (id: "approve" | "deposit", to: string, data: Hex): VerifiedEvmTx => ({
    family: "evm",
    id,
    chainId: m.origin.relayChainId,
    from: m.user.toLowerCase(),
    to,
    data,
    value: 0n,
  });

  const out: VerifiedStep[] = [];
  for (const step of steps) {
    const tx = onlyEvmTx(step);
    if (step.id === "approve") {
      common(tx, m.originCoin.address, "approve");
      const call = decodeApprove(tx.data);
      if (!sameAccount("evm", call.spender, depository))
        return refuse("wrong_spender", `The approval names ${call.spender.slice(0, 42)} as spender, not Relay's depository`);
      if (call.amount > m.amount)
        return refuse(
          "unlimited_approval",
          call.amount === maxUint256 ? "The approval is unlimited" : `The approval is ${call.amount}, more than the ${m.amount} being moved`,
        );
      if (call.amount < m.amount) return refuse("wrong_amount", `The approval is ${call.amount}, less than the ${m.amount} being moved`);
      out.push(verified("approve", m.originCoin.address, call.data));
    } else {
      common(tx, depository, "deposit");
      const call = decodeDeposit(tx.data);
      if (!sameAccount("evm", call.depositor, m.user)) return refuse("wallet_mismatch", "The deposit credits a depositor that is not the source wallet");
      if (!sameAccount("evm", call.token, m.originCoin.address)) return refuse("bad_calldata", "The deposit is of a token other than the origin coin");
      if (call.amount !== m.amount) return refuse("wrong_amount", `The deposit is ${call.amount}, not the ${m.amount} being moved`);
      if (call.id.toLowerCase() !== orderId.toLowerCase()) return refuse("order_mismatch", "The deposit does not carry the id of the verified order");
      out.push(verified("deposit", depository, call.data));
    }
  }
  return out;
}

/** Calldata is accepted only when it is exactly the canonical encoding of what it decodes to: no trailing bytes, no dirty padding. */
function decodeApprove(data: Hex): { spender: string; amount: bigint; data: Hex } {
  try {
    const { args } = decodeFunctionData({ abi: ERC20_APPROVE, data });
    const [spender, amount] = args;
    const again = encodeFunctionData({ abi: ERC20_APPROVE, functionName: "approve", args: [spender, amount] });
    if (again === data.toLowerCase()) return { spender, amount, data: again };
  } catch {
    // refused below
  }
  return refuse("bad_calldata", "The calldata is not exactly approve(address,uint256)");
}

function decodeDeposit(data: Hex): { depositor: string; token: string; amount: bigint; id: string; data: Hex } {
  try {
    const { args } = decodeFunctionData({ abi: DEPOSIT_ERC20, data });
    const [depositor, token, amount, id] = args;
    const again = encodeFunctionData({ abi: DEPOSIT_ERC20, functionName: "depositErc20", args: [depositor, token, amount, id] });
    if (again === data.toLowerCase()) return { depositor, token, amount, id, data: again };
  } catch {
    // refused below
  }
  return refuse("bad_calldata", "The calldata is not exactly depositErc20(address,address,uint256,bytes32)");
}

// --- Solana ----------------------------------------------------------------------------------------------------------------

/** What the network takes for the one signature of a transaction, before any priority fee. */
const SIGNATURE_LAMPORTS = 5_000n;

/** The accounts of Relay's `deposit_token` in the program's order, with their flags (docs.relay.link/references/protocol/contracts/solana-depository; flags as the live quotes carry them). */
const DEPOSIT_KEYS = [
  { role: "relay_depository", signer: false, writable: false },
  { role: "sender", signer: true, writable: true },
  { role: "depositor", signer: false, writable: false },
  { role: "vault", signer: false, writable: false },
  { role: "mint", signer: false, writable: false },
  { role: "sender_token_account", signer: false, writable: true },
  { role: "vault_token_account", signer: false, writable: true },
  { role: "token_program", signer: false, writable: false },
  { role: "associated_token_program", signer: false, writable: false },
  { role: "system_program", signer: false, writable: false },
] as const;

function u32le(data: Uint8Array, offset: number): bigint {
  return BigInt(new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(offset, true));
}
function u64le(data: Uint8Array, offset: number): bigint {
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(offset, true);
}

async function checkSolanaSteps(steps: RelayQuote["steps"], m: Move, orderId: Hex): Promise<{ steps: VerifiedStep[]; feeLamports: bigint }> {
  const [step, ...moreSteps] = steps;
  if (!step || moreSteps.length > 0 || step.id !== "deposit") return refuse("unexpected_step", "A Solana quote must be exactly one deposit step");
  const [item, ...moreItems] = step.items;
  if (!item || moreItems.length > 0) return refuse("unexpected_step", "The deposit step does not have exactly one transaction");
  if (step.kind !== "transaction" || !("instructions" in item.data)) return refuse("unexpected_step", "The deposit step is not a Solana transaction");

  // Both coins are classic SPL Token mints (owner checked on-chain 2026-12-18), so the wallet's and the vault's accounts are associated accounts under that program.
  const tokenProgram = solanaAddress(SOLANA_PROGRAMS.token);
  const mint = solanaAddress(m.originCoin.address);
  const [userAta] = await findAssociatedTokenPda({ owner: solanaAddress(m.user), mint, tokenProgram });
  const [vaultAta] = await findAssociatedTokenPda({ owner: solanaAddress(RELAY_SOLANA.vault), mint, tokenProgram });
  const depositAccounts: Record<(typeof DEPOSIT_KEYS)[number]["role"], string | null> = {
    relay_depository: null, // Anchor checks its owner and type; see RELAY_SOLANA
    sender: m.user,
    depositor: m.user,
    vault: RELAY_SOLANA.vault,
    mint: m.originCoin.address,
    sender_token_account: userAta,
    vault_token_account: vaultAta,
    token_program: SOLANA_PROGRAMS.token,
    associated_token_program: SOLANA_PROGRAMS.associatedToken,
    system_program: SOLANA_PROGRAMS.system,
  };

  // The units the priority fee is priced on: the limit the transaction names, else what the runtime gives it (200,000 per instruction
  // that is not a budget one, at most 1,400,000), so a price can't hide behind a limit that was left out.
  let limit: bigint | null = null;
  let microLamports = 0n;
  let deposits = 0;
  let creates = 0;
  let work = 0n;
  const once = (count: number, what: string) => {
    if (count > 1) refuse("unexpected_instruction", `The transaction has more than one ${what}`);
  };
  let limits = 0;
  let prices = 0;
  const instructions: VerifiedSolanaInstruction[] = [];
  for (const ix of item.data.instructions) {
    const data = hexToBytes(`0x${ix.data}`);
    const keys = ix.keys.map((k) => k.pubkey);
    if (ix.keys.some((k) => k.isSigner && k.pubkey !== m.user))
      return refuse("bad_accounts", "An instruction needs a signature other than the source wallet's");
    switch (ix.programId) {
      case SOLANA_PROGRAMS.computeBudget:
        if (keys.length !== 0) return refuse("unexpected_instruction", "A compute-budget instruction names accounts");
        if (data[0] === CB_SET_LIMIT && data.length === 5) {
          once(++limits, "compute-budget limit");
          limit = u32le(data, 1);
        } else if (data[0] === CB_SET_PRICE && data.length === 9) {
          once(++prices, "compute-budget price");
          microLamports = u64le(data, 1);
        } else return refuse("unexpected_instruction", `Unexpected compute-budget instruction ${data[0] ?? "(empty)"}: only a limit and a price are allowed`);
        break;
      case SOLANA_PROGRAMS.associatedToken: {
        // Opening the wallet's own account for the coin it spends: nothing else is a reason for this program to appear.
        const create = data.length === 0 || (data.length === 1 && (data[0] === ATA_CREATE || data[0] === ATA_CREATE_IDEMPOTENT));
        const own = [m.user, userAta, m.user, m.originCoin.address, SOLANA_PROGRAMS.system, SOLANA_PROGRAMS.token];
        if (!create || keys.length !== own.length || own.some((key, i) => keys[i] !== key))
          return refuse("unexpected_instruction", "An associated-token instruction does anything but open the source wallet's own account for the origin coin");
        once(++creates, "associated-token instruction");
        work++;
        break;
      }
      case SOLANA_PROGRAMS.relayDepository: {
        deposits++;
        work++;
        if (keys.length !== DEPOSIT_KEYS.length) return refuse("bad_accounts", "The Relay instruction does not have the accounts of deposit_token");
        for (const [i, want] of DEPOSIT_KEYS.entries()) {
          const key = ix.keys[i];
          const pinned = depositAccounts[want.role];
          if (!key || key.isSigner !== want.signer || key.isWritable !== want.writable)
            return refuse("bad_accounts", `The Relay instruction's ${want.role} has the wrong flags`);
          if (pinned !== null && key.pubkey !== pinned) return refuse("bad_accounts", `The Relay instruction's ${want.role} is not the expected account`);
        }
        if (data.length !== DEPOSIT_TOKEN_DATA_BYTES || bytesToHex(data.subarray(0, 8)) !== DEPOSIT_TOKEN_DISCRIMINATOR)
          return refuse("bad_calldata", "The Relay instruction is not deposit_token(amount, id)");
        if (u64le(data, 8) !== m.amount) return refuse("wrong_amount", `The deposit is ${u64le(data, 8)}, not the ${m.amount} being moved`);
        if (bytesToHex(data.subarray(16)) !== orderId.toLowerCase()) return refuse("order_mismatch", "The deposit does not carry the id of the verified order");
        break;
      }
      default:
        return refuse("unexpected_program", `The transaction calls ${ix.programId.slice(0, 44)}, which is not on the allowlist`);
    }
    instructions.push({ programId: ix.programId, keys: ix.keys.map((k) => ({ ...k })), data });
  }
  if (deposits !== 1) return refuse("unexpected_instruction", `Expected exactly one Relay deposit instruction, found ${deposits}`);
  const units = limit ?? (work * DEFAULT_COMPUTE_UNITS < MAX_COMPUTE_UNITS ? work * DEFAULT_COMPUTE_UNITS : MAX_COMPUTE_UNITS);
  const priorityLamports = (microLamports * units + PPM - 1n) / PPM; // the network rounds it up
  if (priorityLamports > m.maxPriorityLamports)
    return refuse("priority_fee", "The compute-budget price and limit pay a priority fee above the allowed maximum");
  return { steps: [{ family: "svm", id: "deposit", instructions }], feeLamports: SIGNATURE_LAMPORTS + priorityLamports };
}
