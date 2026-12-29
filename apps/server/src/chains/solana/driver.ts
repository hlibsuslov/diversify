import { CHAIN_STABLES, CHAINS, minBuyOf, NATIVE, TOKEN_ACCOUNT_BLOCK_TEXT, type ChainKey, type MinBuy, type Token } from "@diversify/shared";
import { programFailure, SwapSimulationError, type ProgramFailure } from "./program-error.ts";
import {
  TOKEN_PROGRAM_ADDRESS,
  findAssociatedTokenPda,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
} from "@solana-program/token";
import { getTransferSolInstruction } from "@solana-program/system";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createKeyPairSignerFromBytes,
  createNoopSigner,
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  type RpcTransport,
  createTransactionMessage,
  getBase58Decoder,
  getBase64Encoder,
  isAddress,
  getBase64EncodedWireTransaction,
  getCompiledTransactionMessageDecoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  partiallySignTransaction,
  pipe,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageComputeUnitPrice,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
  isSignature,
  isSolanaError,
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED,
  signature,
  type Address,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Commitment,
  type Instruction,
  type Rpc,
  type SolanaRpcApi,
  type TransactionMessageBytesBase64,
} from "@solana/kit";
import { DepositLook, MULTIPLE_ACCOUNTS_MAX } from "./deposit-look.ts";
import { readMintControls } from "./mint-controls.ts";
import { z } from "zod";
import {
  DirectUnsupportedError,
  QUOTE_ONLY_WALLET,
  type BroadcastResult,
  type ChainDriver,
  type DetectedDeposit,
  type BroadcastOptions,
  type FeeLevel,
  type FeeOptions,
  type MintControls,
  type PreparedTx,
  type ProgramInstruction,
  type ReadOnlyQuote,
  type RiskFlag,
  type ScanResult,
  type SecretKey,
  type SignOptions,
  type SignedTx,
  type SimulationResult,
  type SwapQuote,
  type SwapQuoteRequest,
  type Sweep,
  type SweepItem,
  type TokenAccountInfo,
  type TokenAccountStaticBlock,
  type TokenMeta,
  type UiMultiplier,
  type TransferFacts,
  type TransferFee,
  type TxStatus,
} from "../types.ts";
import {
  WSOL_MINT,
  exactSpendError,
  extractDeposits,
  lamportDelta,
  openedRent,
  receivedAmount,
  receivedAsset,
  type BalanceMeta,
  type ParsedTransaction,
} from "./balances.ts";
import { decodeCursor, encodeCursor, type ScanCursor } from "./cursor.ts";
import { isPublicRpc } from "../../lib/public-rpc.ts";
import { asScan, currentRpcPriority, inScan, withRpcPriority, type RpcPriority } from "../../lib/rpc-priority.ts";
import { normalizeError } from "../../lib/errors.ts";
import {
  assertDeliverableMint,
  classifyRecipientAccount,
  inspectSignedTransaction,
  measureRecipientDelivery,
  parseTokenAccountBase,
  proveDirectDelivery,
  recipientAccountSize,
  staticAccountKeys,
  type AccountSnapshot,
  type RpcAccountValue,
} from "./direct.ts";
import {
  SwapGuardError,
  assertSafeCloseAccountsTx,
  assertSafeRecipientAccountTx,
  assertSafeSwap,
  assertSafeSweepTx,
  assertSafeSwapTransaction,
  messageFeeLamports,
  PROGRAMS,
  type DirectSwapIntent,
} from "./swap-guard.ts";
import type { ProviderStatus } from "@diversify/shared";
import { noteWait } from "../../lib/wait-meter.ts";
import { Breaker, backoffMs } from "../../lib/backoff.ts";
import { redactSecrets } from "../../lib/redact.ts";
import { JupiterClient, JupiterError, type JupiterPriorityLevel, type JupiterToken } from "./jupiter.ts";
import { VERIFIED_ORDER_ROUTERS, assertSafeOrderTransaction, proveOrderSwap, type VerifiedOrder } from "./order-guard.ts";
import { ORDER_VENUE, OrderTxPayload, OrderVenue, SIGN_TIME_MIN_TTL_SEC, isOrderPayload } from "./order-venue.ts";
import { VENUE_OFF, chooseAmong, type VenueLog, type VenueSetting } from "../venue.ts";
import { addressFromSolanaSecret, generateSolanaKey, isValidSolanaAddress, parseSolanaSecret } from "./keys.ts";

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const TOKEN_PROGRAM_IDS: Record<TokenAccountInfo["program"], Address> = { token: TOKEN_PROGRAM_ADDRESS, "token-2022": address(TOKEN_2022_PROGRAM) };

/** Jupiter's word on a token (its name, holders, "suspicious") changes over a token's life: asked again when it is this old. */
const JUPITER_TOKEN_TTL_MS = 6 * 3_600_000;
const RPC_TIMEOUT_MS = 30_000;
const QUOTE_MAX_AGE_MS = 30_000;
const BASE_FEE_LAMPORTS = 5000n;
const FEE_LEVELS: readonly FeeLevel[] = ["economy", "standard", "fast"];
const FEE_ESTIMATE_TTL_MS = 30_000;
/** When a fresh estimate can't be had (Jupiter slow or rate-limited), the last one serves this long, marked stale. */
const FEE_ESTIMATE_STALE_MS = 30 * 60_000;
/**
 * Swap priority fees. Jupiter's levels are percentiles of the local fee market (medium 25th, high 50th,
 * veryHigh 75th; nothing lower exists), and the fee is price x compute-unit limit, capped by `maxLamports`.
 * Measured on mainnet while writing this, for medium / high / veryHigh: a calm market priced 19k / 38k /
 * 85k micro-lamports per CU (about 1.2k / 2.3k / 5.2k lamports on a 61k-CU single-hop swap), a hot one
 * 65-153k / 240-278k / 276k-1.5M (6.5-15k / 24-28k / 28k-148k lamports at 100k CU), swinging between calls.
 * - economy: the 25th percentile, capped at 10k lamports (0.00001 SOL, about 0.006% of a $10 trade). That
 *   covers a calm market in full; in a hot one it bids roughly the 25th percentile and may take longer.
 * - standard: the 50th percentile, capped at `priorityFeeMaxLamports` (default 200k).
 * - fast: the 75th percentile, capped at 5x that.
 */
const DEFAULT_PRIORITY_FEE_MAX_LAMPORTS = 200_000;
const ECONOMY_PRIORITY_CAP_LAMPORTS = 10_000;
const FAST_PRIORITY_CAP_FACTOR = 5;
const SWAP_PRIORITY_LEVEL: Record<FeeLevel, JupiterPriorityLevel> = { economy: "medium", standard: "high", fast: "veryHigh" };
/** A typical Jupiter swap, for fee estimates: single hop is 50-60k CU, so this leaves room for a second hop. */
const TYPICAL_SWAP_COMPUTE_UNITS = 100_000n;
const ESTIMATE_QUOTE_AMOUNT = 100_000_000n; // 0.1 SOL -> USDC, only to read the fee market
/** Not a real wallet: Jupiter prices priority fees from the route's accounts, so any valid key works and none of ours is sent. */
const ESTIMATE_WALLET = QUOTE_ONLY_WALLET.solana;
/**
 * Transfers: economy adds no priority fee. The others set an explicit compute-unit limit (so the fee is
 * price x a small, known limit) and a price in micro-lamports per CU. A plain transfer touches accounts
 * nobody else writes, so even these tiny prices put it ahead of zero-fee traffic; the cost stays below
 * 200 lamports (native, fast) and 8k lamports (SPL, fast), versus the 5000 base fee. Measured on mainnet:
 * a transfer into a new token account (ATA creation + transferChecked) uses about 15.5k CU, so 80k leaves
 * room for Token-2022 extensions.
 */
const TRANSFER_CU_PRICE: Record<Exclude<FeeLevel, "economy">, bigint> = { standard: 10_000n, fast: 100_000n };
const TRANSFER_CU_LIMIT = { native: 2_000, token: 80_000 };
/** The recipient's token account is created by a transaction priced like a token transfer: at most this priority fee, whichever level signs it. */
const RECIPIENT_ACCOUNT_MAX_PRIORITY_LAMPORTS = Number((TRANSFER_CU_PRICE.fast * BigInt(TRANSFER_CU_LIMIT.token)) / 1_000_000n);
/**
 * Closing accounts. One CloseAccount costs about 3k compute units on the Token program and a little more on Token-2022, so each
 * gets 6k and the transaction 5k on top. What bounds a transaction is its size (1232 bytes): the wallet, the compute-budget and
 * token programs and the signature take about 330, every account adds 32 bytes of key and 7 of instruction. 20 accounts is about
 * 1030 bytes, which leaves room for both token programs and a lookup-free message (checked in the tests).
 */
const CLOSE_ACCOUNTS_PER_TX = 20;
const CLOSE_CU_BASE = 5_000;
const CLOSE_CU_PER_ACCOUNT = 6_000;
/** Token-2022 account extensions that never stop an account from being closed; any other (confidential transfers…) is left alone. */
const HARMLESS_ACCOUNT_EXTENSIONS: ReadonlySet<string> = new Set([
  "immutableOwner",
  "memoTransfer",
  "cpiGuard",
  "nonTransferableAccount",
  "transferHookAccount",
  "pausableAccount",
  "transferFeeAmount",
]);
const SIGNATURE_PAGE = 1000;
/** A cursor further back than this (about 5 h of slots) may be older than a node's history: public ones keep two or three days (2026-12-18). */
const HISTORY_CHECK_SLOTS = 50_000n;
/** Looking for one of our own transactions among the wallet's: this many per page, and at most this many pages back. */
const LANDED_LOOKUP_LIMIT = 100;
const LANDED_LOOKUP_PAGES = 20;
/** At most this many transactions are opened to find an order among them; more than that is "unknown". */
const ORDER_LOOKUP_MAX = 200;
const LEGACY_ORDER_SLACK_SEC = 86_400;
/** Two minutes: a blockhash known at signing is finalized long before, so a finalized node that calls it invalid means it is over. */
const ORDER_SETTLED_SLOTS = 300n;
const BLOCKHASH_LIFE_BLOCKS = 150n;
/** All single-endpoint questions of one proof or one look for lost history. */
const SINGLE_ENDPOINTS_MS = 30_000;
/** Blocks the nodes may have pruned are looked for on every endpoint this many times, this far apart, before they are given up. */
const GAP_TRIES = 6;
const GAP_SILENT_MS = 3 * 60 * 60_000;
const FIRST_BLOCK_SAMPLES = 3;
const GAP_RETRY_MS = 10 * 60_000;

type SolanaRpc = Rpc<SolanaRpcApi>;
interface LandedEntry {
  signature: string;
  slot: bigint;
  blockTime: number | null;
}
/** Two lists of one address, newest first, each signature once. */
const mergeEntries = (a: SignatureEntry[], b: SignatureEntry[]): SignatureEntry[] =>
  [...new Map([...a, ...b].map((e) => [e.signature, e])).values()].sort((x, y) => (x.slot === y.slot ? 0 : x.slot > y.slot ? -1 : 1));
const TX_FETCH_CONCURRENCY = 6;
const TX_NOT_YET_MS = 500;
/** A listed transaction no node returns yet is asked for again after 30 s, doubling, at most every 6 hours. */
const TX_RETRY_BASE_MS = 30_000;
const TX_RETRY_MAX_MS = 6 * 3_600_000;
const TX_RETRY_MAX_QUEUE = 500;
/** From the read of a wallet's balances to the last question about them (a funding asks coin by coin). */
const BALANCE_SLOT_MEMORY_MS = 60_000;

/** getTransaction answered null for a signature getSignaturesForAddress listed: not served yet (indexing, a pruned node). */
class TxNotReturnedError extends Error {
  constructor(sig: string) {
    super(`Transaction ${sig} is listed but not retrievable yet`);
    this.name = "TxNotReturnedError";
  }
}
/** A blockhash is only declared dead this many blocks after its last valid height, to ride out lagging RPC nodes. */
const EXPIRY_MARGIN_BLOCKS = 5n;
/**
 * A pending transaction is sent again when it is looked at and this long has passed since the last send. The RPC node hands it to the
 * current leader once (maxRetries is 0 on purpose: the engine owns the retries) and a leader under load drops it, so a transaction
 * sent once and again 15 s later often never landed before its blockhash died (60 to 90 s). The engine looks at a pending
 * transaction every tick, about 2 s, and a leader's turn is four slots, 1.6 s: this makes it every look, about one send per turn.
 */
const REBROADCAST_MS = 1_500;
/** Buys of one batch in flight on one wallet together (ADR 0015). More would not help while Jupiter's builds are the limit. */
const PARALLEL_BUYS = 4;
/** Tokens one transaction forwards at most; how many fit is measured (1232 bytes: each brings 3 account keys and 2 instructions). */
const SWEEP_MAX = 6;
const TX_MAX_BYTES = 1232;
const COMMITMENT_RANK: Record<Commitment, number> = { processed: 0, confirmed: 1, finalized: 2 };

export interface SolanaDriverOptions {
  chain: ChainKey;
  rpcUrl: string;
  /** More endpoints to fall back to when one rate-limits (HTTP 429) or fails. */
  fallbackRpcUrls?: string[];
  commitment: "confirmed" | "finalized";
  /** Jupiter Metis Swap API root (default https://api.jup.ag/swap/v1). */
  jupiterBaseUrl?: string;
  jupiterApiKey?: string;
  /**
   * Gap between Jupiter requests while its answers name no limit (jupiter-pace.ts). Default 2100 ms without an API key and 1100 ms with
   * one; 0 disables pacing.
   */
  jupiterMinIntervalMs?: number;
  /** Cap on the priority fee of a "standard" swap (default 200_000 lamports); economy is capped at 10k, fast at 5x this. */
  priorityFeeMaxLamports?: number;
  /** The owner's `venues.jupiterOrder` setting, read at every quote so a change applies at once. Default: off. */
  jupiterOrder?: () => VenueSetting;
  /** The engine's log: why the order venue did not use a route, and that a node refuses requests somebody waits for. */
  onVenue?: VenueLog;
}

/**
 * What a direct-delivery swap was approved to do, persisted with the transaction (amounts as decimal strings). simulate()
 * and sign() check the transaction against it again, so what is signed is what was approved even after a restart.
 */
const DirectPayload = z.object({
  recipient: z.string(),
  destinationAta: z.string(),
  inputMint: z.string(),
  inputTokenProgram: z.string(),
  outputMint: z.string(),
  outputTokenProgram: z.string(),
  amountIn: z.string().regex(/^\d+$/),
  minOut: z.string().regex(/^\d+$/),
  maxPriorityLamports: z.number().int().nonnegative(),
});
type DirectPayload = z.infer<typeof DirectPayload>;
/** The transaction that creates the recipient's token account (built here, never by the aggregator). */
const PrepPayload = z.object({ recipient: z.string(), mint: z.string(), tokenProgram: z.string(), ata: z.string() });

/** Payload of every PreparedTx this driver builds: an unsigned wire transaction. */
/**
 * Rent a program call that spends a coin may pay from the wallet beyond its fee: two token accounts of this size at the rent the node
 * names now, and a margin. 179 bytes: a Token-2022 account with the immutable-owner, transfer-hook and pausable extensions (165 + 1 + 4
 * + 5 + 4). Read on 2026-12-24 (getMinimumBalanceForRentExemption, api.mainnet-beta.solana.com): 754,475 lamports for 165 bytes,
 * 767,350 for 170, 790,525 for 179, so 1,681,050 in all where a fixed 5,000,000 stood.
 */
const SPEND_ACCOUNT_SIZE = 179;
const SPEND_RENT_MARGIN_LAMPORTS = 100_000n;
/** The balances of a simulation, as far as the node returned them. */
type SpendBalances = { readonly [K in keyof BalanceMeta]?: BalanceMeta[K] | null | undefined };

const TxPayload = z.object({
  txBase64: z.string().min(1),
  lastValidBlockHeight: z.coerce.number().int().nonnegative(),
  /** Swaps only: the asset the wallet should receive, so simulate() can report the amount. */
  outAsset: z.string().optional(),
  /** Transfers and recipient-account creation: the same transaction with a priority fee, which sign() picks by fee level. */
  variants: z.object({ standard: z.string().min(1), fast: z.string().min(1) }).optional(),
  /** Direct-delivery swaps only. */
  direct: DirectPayload.optional(),
  /** Recipient-account creation only. */
  prep: PrepPayload.optional(),
  /** Account closing only: the accounts the owner approved; sign() and simulate() check the transaction closes exactly these. */
  close: z.object({ accounts: z.array(z.string()).min(1) }).optional(),
  /** Several forwards in one transaction: what was planned; sign() and simulate() check the transaction holds exactly this. */
  sweep: z
    .object({
      recipient: z.string(),
      items: z.array(z.object({ mint: z.string(), tokenProgram: z.string(), amount: z.string().regex(/^\d+$/), decimals: z.number().int() })).min(1),
    })
    .optional(),
  /** Jupiter /order swaps only: what was approved and verified, and the request /execute needs. */
  order: OrderTxPayload.optional(),
  /**
   * Transactions of a provider that move a coin: simulate() proves the wallet gives exactly `amount` of `mint` (a Relay deposit), or
   * `atMost` that (a swap to the wallet itself), and nothing else.
   */
  spend: z.object({ mint: z.string().min(1), amount: z.string().regex(/^\d+$/), atMost: z.boolean().optional() }).optional(),
});
type TxPayload = z.infer<typeof TxPayload>;

const Int = z.union([z.number(), z.bigint()]).transform(Number);
const MintInfo = z.object({
  parsed: z.object({
    type: z.literal("mint"),
    info: z.looseObject({
      decimals: Int,
      mintAuthority: z.string().nullable(),
      freezeAuthority: z.string().nullable(),
      extensions: z.array(z.looseObject({ extension: z.string(), state: z.unknown().optional() })).optional(),
    }),
  }),
});
/** Multipliers are decimal strings in the parsed answer; zero, a negative or no number is unreadable. */
const Multiplier = z
  .union([z.string().min(1), z.number()])
  .transform(Number)
  .pipe(z.number().positive());
const ScaledUiAmount = z.looseObject({ multiplier: Multiplier, newMultiplier: Multiplier, newMultiplierEffectiveTimestamp: Int });
const TransferFeeState = z.looseObject({
  newerTransferFee: z.looseObject({ transferFeeBasisPoints: Int }),
  olderTransferFee: z.looseObject({ transferFeeBasisPoints: Int }),
});
const FeeRate = z.looseObject({ transferFeeBasisPoints: Int, maximumFee: z.union([z.number(), z.bigint()]).transform(BigInt) });
const WithheldFee = z.looseObject({ newerTransferFee: FeeRate, olderTransferFee: FeeRate });
const OwnedTokenAccount = z.object({
  parsed: z.object({ info: z.object({ mint: z.string(), tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }) }) }),
});
const HeldTokens = z.object({
  parsed: z.object({ info: z.object({ state: z.string(), tokenAmount: z.object({ amount: z.string().regex(/^\d+$/) }) }) }),
});
const TokenAccountData = z.object({
  parsed: z.object({ info: z.object({ tokenAmount: z.object({ amount: z.string() }) }) }),
});
/** One entry of getTokenAccountsByOwner (jsonParsed). Integers arrive as numbers or bigints. */
const ParsedTokenAccount = z.object({
  pubkey: z.string(),
  account: z.object({
    lamports: z.union([z.number(), z.bigint()]).transform(BigInt),
    owner: z.string(),
    data: z.object({
      parsed: z.object({
        info: z.looseObject({
          mint: z.string(),
          owner: z.string(),
          isNative: z.boolean().optional(),
          tokenAmount: z.object({ amount: z.string() }),
          closeAuthority: z.string().nullish(),
          delegate: z.string().nullish(),
          extensions: z.array(z.looseObject({ extension: z.string(), state: z.unknown().optional() })).optional(),
        }),
      }),
    }),
  }),
});
const WithheldFees = z.looseObject({ withheldAmount: z.union([z.number(), z.bigint(), z.string()]) });

interface MintDetails {
  programId: Address;
  decimals: number;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: Map<string, unknown>;
}

type Signature = ReturnType<typeof signature>;
type SignatureStatus = Awaited<ReturnType<ReturnType<SolanaRpc["getSignatureStatuses"]>["send"]>>["value"][number];

interface SignatureEntry {
  signature: string;
  slot: bigint;
  failed: boolean;
}

/**
 * A transaction confirms in about 1 to 4 s. A look is one signature status (all wallets' in one request, see statusOf), so two looks a
 * second make at most 20 requests in 10 s; a public endpoint allows 40 of one method and 100 in all (solana.com/docs/references/clusters, 2026-12-22).
 */
const POLL_MS = 500;
/** Looks that start within this time share one getSignatureStatuses request; the RPC takes 256 signatures in one. */
const STATUS_GATHER_MS = 5;
const STATUS_MAX = 256;
/** No chain makes blocks faster than this (a slot is 400 ms today): how long a block height read before proves a blockhash is not over. */
const FASTEST_BLOCK_MS = 100;
/** A pinned quote in hand stands for a new one this long: as long as the engine signs on a quote without asking again (FRESH_QUOTE_MS). */
const PINNED_REUSE_MS = 5_000;
/** Whether a pinned quote answers this very request, and is still fresh. */
const samePinned = (q: SwapQuote, req: SwapQuoteRequest): boolean =>
  q.dex === "jupiter" &&
  q.venue === undefined &&
  q.assetIn === req.assetIn &&
  q.assetOut === req.assetOut &&
  q.amountIn === req.amountIn &&
  (q.payload as { slippageBps?: unknown } | null)?.slippageBps === req.slippageBps &&
  !q.venues?.some((v) => req.excludeVenues?.includes(v)) &&
  Date.now() - q.quotedAt <= PINNED_REUSE_MS;

/** A transaction that several transfers share: what each delivered, and the rent of the account it opened. */
function sharedOutcome(meta: BalanceMeta, watch?: { owner: string; asset: string; also?: readonly string[] }): { alsoOut?: bigint[]; rents?: bigint[] } {
  if (!watch?.also) return {};
  return {
    alsoOut: watch.also.map((asset) => receivedAmount(meta, watch.owner, asset, null, 0n)),
    rents: [watch.asset, ...watch.also].map((asset) => openedRent(meta, watch.owner, asset)),
  };
}

export class SolanaDriver implements ChainDriver {
  readonly chain: ChainKey;
  readonly kind = "solana" as const;
  readonly rebroadcastMs = REBROADCAST_MS;
  readonly looksTogether = true; // statusOf
  /** Quick looks only while no endpoint is rate limiting: they are a convenience, a deposit scan or a send is not. */
  get pollMs(): number | undefined {
    return this.rpcPool.limitedRecently(0) ? undefined : POLL_MS;
  }
  private readonly rpc: SolanaRpc;
  /** The RPC endpoints and their health (see RpcPool). */
  readonly rpcPool: RpcPool;
  private readonly commitment: "confirmed" | "finalized";
  private readonly jupiter: JupiterClient;
  private readonly priorityFeeMaxLamports: number;
  private readonly orderVenue: OrderVenue;
  private readonly tokenPrograms = new Map<string, string>();
  private readonly metaCache = new Map<string, TokenMeta>();
  private readonly jupiterTokens = new Map<string, { token: JupiterToken | null; until: number }>();
  private readonly swapFeeCache = new Map<FeeLevel, { fee: bigint; at: number }>();
  /** The last estimate per level, kept past its TTL: what a failed refresh falls back to (see FEE_ESTIMATE_STALE_MS). */
  private readonly lastSwapFee = new Map<FeeLevel, { fee: bigint; at: number }>();
  /** One estimate per level at a time: callers that ask while it runs share it instead of queueing their own at Jupiter. */
  private readonly swapFeeInflight = new Map<FeeLevel, Promise<bigint>>();
  private readonly depositLook = new DepositLook((a) => this.holdings(a), [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM]);
  /** The SOL→USDC quote the estimates are built on, shared by the three levels while fresh. */
  private estimateQuote: { raw: unknown; at: number } | null = null;
  /** Rent a wallet still needs per token (0 once its account exists, which stays true): kept a minute, 0 for good. */
  private readonly setupCostCache = new Map<string, { cost: bigint; at: number }>();

  constructor(options: SolanaDriverOptions) {
    if (CHAINS[options.chain].kind !== "solana") throw new Error(`SolanaDriver cannot serve chain ${options.chain}`);
    const priorityFee = options.priorityFeeMaxLamports ?? DEFAULT_PRIORITY_FEE_MAX_LAMPORTS;
    if (!Number.isSafeInteger(priorityFee) || priorityFee < 0) throw new Error("priorityFeeMaxLamports must be a non-negative integer");
    this.chain = options.chain;
    this.rpcPool = new RpcPool([options.rpcUrl, ...(options.fallbackRpcUrls ?? [])], {
      backgroundPaceMs: BACKGROUND_PACE_MS,
      limitedPaceMs: LIMITED_PACE_MS,
      ownPaceMs: LIMITED_PACE_MS,
      onLimited: (node, refused) =>
        options.onVenue?.("warn", "rpc.limited", `${node} refuses requests over its limit: reads and transfers wait or go to another node`, { node, refused }),
    });
    this.rpc = createSolanaRpcFromTransport(this.rpcPool.transport);
    this.commitment = options.commitment;
    this.priorityFeeMaxLamports = priorityFee;
    this.jupiter = new JupiterClient({ baseUrl: options.jupiterBaseUrl, apiKey: options.jupiterApiKey, minIntervalMs: options.jupiterMinIntervalMs });
    this.orderVenue = new OrderVenue({
      jupiter: this.jupiter,
      settings: options.jupiterOrder ?? (() => VENUE_OFF),
      tokenProgramOf: (mint) => this.tokenProgramOf(mint),
      readAccount: async (addr) => {
        const { value } = await send(this.rpc.getAccountInfo(address(addr), { encoding: "base64", commitment: this.commitment }));
        return value ? { owner: String(value.owner), data: Uint8Array.from(getBase64Encoder().encode(value.data[0])) } : null;
      },
      describeRoute: (assetIn, assetOut, labels) => this.describeRoute(assetIn, assetOut, labels),
      log: options.onVenue ?? (() => undefined),
    });
  }

  // ── heights ────────────────────────────────────────────────────────────────

  async getSafeHeight(): Promise<bigint> {
    // A scan started by a look has to reach the block the look saw, or it finds nothing.
    const seen = this.depositLook.touchedSlot();
    const at = (min: { minContextSlot?: bigint }) => send(this.rpc.getSlot({ commitment: this.commitment, ...min }));
    if (seen === undefined) return at({});
    // With no node that far the chain is still fine: its wallets are read up to what there is, and the block at the next scan.
    return at({ minContextSlot: seen }).catch((err: unknown) => {
      if (isSolanaError(err, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) return at({});
      throw err;
    });
  }

  async getHead(): Promise<bigint> {
    return send(this.rpc.getSlot({ commitment: "processed" }));
  }

  // ── deposits ───────────────────────────────────────────────────────────────

  setWatchedTokens(assets: string[]): void {
    const stables = CHAIN_STABLES[this.chain].map((s) => s.address);
    this.depositLook.setMints([...new Set([...stables, ...assets])].filter((a) => a !== NATIVE && isAddress(a)));
  }

  async depositsTouched(wallets: string[]): Promise<boolean> {
    return this.rpcPool.limitedRecently(2) ? false : this.depositLook.changed(wallets);
  }

  /** SOL and token balances: a token account's amount is the 8 bytes from 64 on, for both token programs. */
  private async holdings(addresses: string[]): Promise<{ slot: bigint; states: (string | null)[] }> {
    const { context, value } = await send(
      this.rpc.getMultipleAccounts(
        addresses.map((a) => address(a)),
        { encoding: "base64", dataSlice: { offset: 64, length: 8 }, commitment: this.commitment },
      ),
    );
    return { slot: context.slot, states: value.map((a) => (a ? `${a.lamports}:${a.data[0]}` : null)) };
  }

  async scanDeposits(wallet: string, fromCursor: string | null, toHeight: bigint): Promise<ScanResult> {
    // Background work: a withdrawal or a confirmation waiting for the same endpoint goes first.
    return asScan(() => this.scan(wallet, fromCursor, toHeight));
  }

  scanPauseMs(since: number): number {
    return this.rpcPool.scanPauseMs(since);
  }

  private async scan(wallet: string, fromCursor: string | null, toHeight: bigint): Promise<ScanResult> {
    assertAddress(wallet, "wallet");
    const cursor = fromCursor === null ? null : decodeCursor(fromCursor);
    // Every list is read at or past `toHeight`: the cursor moves there, so a node behind it would hide a deposit for good. It refuses
    // instead ("Minimum context slot has not been reached"), the next one is asked, and with none left the scan fails and the cursor stays.
    const watched = await this.watchedAddresses(wallet, toHeight);
    this.depositLook.setAccounts(wallet, watched.slice(1));

    if (cursor === null) {
      // No history on the first run: remember where each address stands at toHeight.
      const sigs: Record<string, string> = {};
      await mapLimit(watched, TX_FETCH_CONCURRENCY, async (addr) => {
        const newest = await this.newestSignatureUpTo(addr, toHeight);
        if (newest) sigs[addr] = newest;
      });
      return { deposits: [], cursor: encodeCursor({ height: toHeight, sigs }) };
    }

    const nextSigs: Record<string, string> = {};
    const candidates = new Map<string, SignatureEntry>();
    // Listing by height is only as complete as the node's history, which a list that just ends doesn't say. It matters when the cursor
    // is old enough to be behind that history.
    const old = toHeight - cursor.height > HISTORY_CHECK_SLOTS;
    let lists = await mapLimit(watched, TX_FETCH_CONCURRENCY, async (addr) => {
      const known = cursor.sigs[addr];
      const entries = known ? await this.listSince(addr, known, toHeight) : null;
      if (entries) return { addr, known, entries, doubtful: false };
      // Without `known` in the next cursor the address goes on by height, instead of asking every node for a signature none has.
      const byHeight = await this.listSignatures(addr, { afterSlot: cursor.height }, { minContextSlot: toHeight });
      return { addr, known: undefined, entries: byHeight.entries, doubtful: old && !byHeight.covered };
    });
    let gap = cursor.gap;
    let keep = false;
    let unchecked: { from: bigint; to: bigint } | null = null;
    if (!lists.some((l) => l.doubtful)) gap = undefined;
    else if (gap && gap.nextAt > Date.now()) keep = true;
    else {
      const wide = await this.listEverywhere(
        lists.filter((l) => l.doubtful).map((l) => l.addr),
        cursor.height,
      );
      lists = lists.map((l) => ({ ...l, entries: mergeEntries(l.entries, wide.entries.get(l.addr) ?? []) }));
      // Only a list that goes back past the cursor settles it at once. What an endpoint says of its first block may be another node's
      // word, and an address without an older transaction has nothing better: that is believed only when the last of several looks agrees.
      const missing = lists.some((l) => l.doubtful && !wide.covered.has(l.addr));
      // Only a look every endpoint answered counts: one that did not may be the one that has the blocks. It is waited for some hours, not
      // for ever: every scan meanwhile reads everything since the cursor again.
      const since = gap?.since ?? Date.now();
      const counts = wide.answered === "all" || (wide.answered === "some" && Date.now() - since >= GAP_SILENT_MS);
      const tries = (gap?.tries ?? 0) + (counts ? 1 : 0);
      if (missing && tries < GAP_TRIES) {
        keep = true;
        gap = { tries, nextAt: Date.now() + GAP_RETRY_MS, since };
      } else {
        if (lists.some((l) => l.doubtful && !wide.covered.has(l.addr) && !wide.hasBlocks)) unchecked = { from: cursor.height + 1n, to: wide.firstBlock - 1n };
        gap = undefined;
      }
    }
    for (const { addr, known, entries } of lists) {
      // Signatures above toHeight are left for the next scan: the cursor must not move past them.
      const settled = entries.filter((e) => e.slot <= toHeight);
      const newest = settled[0]?.signature ?? known;
      if (newest) nextSigs[addr] = newest;
      for (const e of settled) if (!e.failed) candidates.set(e.signature, e);
    }

    // Transactions an earlier scan couldn't fetch are tried again once their wait is over; the others keep waiting.
    const now = Date.now();
    const retry: NonNullable<ScanCursor["retry"]> = {};
    for (const [sig, r] of Object.entries(cursor.retry ?? {})) {
      if (candidates.has(sig)) continue;
      if (r.nextAt <= now) candidates.set(sig, { signature: sig, slot: BigInt(r.slot), failed: false });
      else retry[sig] = { ...r, since: r.since ?? now };
    }
    const ordered = [...candidates.values()].sort((a, b) => (a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : a.signature < b.signature ? -1 : 1));
    // Only "listed but not returned yet" is set aside for later; an RPC failure stops the scan as before (the cursor stays), so a
    // failing provider can't fill the queue.
    const transactions = await mapLimit(ordered, TX_FETCH_CONCURRENCY, (e) =>
      this.fetchTransaction(e.signature).catch((err: unknown) => {
        if (err instanceof TxNotReturnedError) return err;
        throw err;
      }),
    );
    const deposits: DetectedDeposit[] = [];
    ordered.forEach((e, i) => {
      const tx = transactions[i]!;
      if (!(tx instanceof Error)) {
        // Without a block time, one that was missing is as old as we know it to be: it can have been taken for free money meanwhile.
        const since = cursor.retry?.[e.signature]?.since ?? null;
        deposits.push(...extractDeposits(e.signature, tx, wallet).map((d) => ({ ...d, timestamp: d.timestamp ?? since })));
        return;
      }
      // Not now: the scan goes on past it, and this one is asked for again later (30 s, doubling, at most every 6 h).
      const known = cursor.retry?.[e.signature];
      const attempts = (known?.attempts ?? 0) + 1;
      const nextAt = now + Math.min(TX_RETRY_BASE_MS * 2 ** (attempts - 1), TX_RETRY_MAX_MS);
      retry[e.signature] = { slot: e.slot.toString(), attempts, nextAt, since: known?.since ?? now };
    });

    // Bounded: past this many transactions waiting, the scan stops (cursor kept) instead of growing the queue; nothing is skipped.
    if (Object.keys(retry).length > TX_RETRY_MAX_QUEUE)
      throw new Error(`${Object.keys(retry).length} listed transactions are not returned by any RPC endpoint yet`);
    const height = toHeight > cursor.height ? toHeight : cursor.height;
    // What was found counts (a deposit is stored once); the place to go on from stays, until the blocks before it are read or given up.
    if (keep)
      return {
        deposits,
        cursor: encodeCursor({ height: cursor.height, sigs: cursor.sigs, retry, gap }),
        behind: `No node with the history since block ${cursor.height + 1n} has answered yet: older deposits may be missing`,
      };
    return { deposits, cursor: encodeCursor({ height, sigs: nextSigs, retry }), ...(unchecked ? { unchecked } : {}) };
  }

  /**
   * The addresses' signatures above `height` from every endpoint. `covered`: the addresses with a list that goes back past `height`.
   * `hasBlocks`: an endpoint has every block since. A URL can be several nodes that answer in turn, so that is asked several times in a
   * row before and after the lists, and the latest block said counts. `firstBlock`: the earliest any endpoint has.
   */
  private async listEverywhere(addrs: string[], height: bigint) {
    const entries = new Map<string, SignatureEntry[]>();
    const covered = new Set<string>();
    const firstBlocks: bigint[] = [];
    const endpoints = this.singleEndpoints();
    const look = async (rpc: SolanaRpc) => {
      try {
        const firsts: bigint[] = [];
        const askFirst = async () => {
          for (let i = 0; i < FIRST_BLOCK_SAMPLES; i++) firsts.push(await send(rpc.getFirstAvailableBlock()));
        };
        await askFirst();
        for (const addr of addrs) {
          const list = await this.listSignatures(addr, { afterSlot: height }, { rpc });
          entries.set(addr, mergeEntries(entries.get(addr) ?? [], list.entries));
          if (list.covered) covered.add(addr);
        }
        await askFirst();
        const first = firsts.reduce(max);
        firstBlocks.push(first);
      } catch {
        // Counted below as one that did not answer; what it listed before stays.
      }
    };
    await Promise.all(endpoints.map(look));
    const answered = firstBlocks.length === endpoints.length ? "all" : firstBlocks.length > 0 ? "some" : "none";
    const firstBlock = firstBlocks.length > 0 ? firstBlocks.reduce((a, b) => (a < b ? a : b)) : null;
    return { entries, covered, answered, hasBlocks: firstBlock !== null && firstBlock <= height + 1n, firstBlock: firstBlock ?? height + 1n };
  }

  /** The wallet plus its token accounts: a transfer into an existing token account never mentions the owner. */
  private async watchedAddresses(wallet: string, minContextSlot: bigint): Promise<string[]> {
    const lists = await Promise.all(
      [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM].map((programId) =>
        send(
          this.rpc.getTokenAccountsByOwner(
            address(wallet),
            { programId: address(programId) },
            { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: this.commitment, minContextSlot },
          ),
        ),
      ),
    );
    const accounts = lists.flatMap((l) => l.value.map((a) => a.pubkey as string));
    return [wallet, ...[...new Set(accounts)].sort()];
  }

  /**
   * Signatures newer than the cursor's `known` one. A node that keeps only recent history (public RPCs keep two or three days) no
   * longer finds a signature from before that and refuses the whole request ("Transaction … not found", -32020): a wallet that saw
   * nothing for a few days would never be scanned again. Null then: the cursor's height bounds the list instead, since everything above
   * it is newer than `known` too.
   */
  private async listSince(addr: string, known: string, minContextSlot: bigint): Promise<SignatureEntry[] | null> {
    try {
      return (await this.listSignatures(addr, { until: known }, { minContextSlot })).entries;
    } catch (err) {
      if (!isPrunedSignature(err)) throw err;
      return null;
    }
  }

  /** Signatures newer than `until` (or above `afterSlot`), newest first. `covered`: the list also held one at or below `afterSlot`. */
  private async listSignatures(addr: string, bound: { until: string } | { afterSlot: bigint }, at: { rpc?: SolanaRpc; minContextSlot?: bigint } = {}) {
    const out: SignatureEntry[] = [];
    let before: ReturnType<typeof signature> | undefined;
    for (;;) {
      const page = await send(
        (at.rpc ?? this.rpc).getSignaturesForAddress(address(addr), {
          commitment: this.commitment,
          limit: SIGNATURE_PAGE,
          ...(at.minContextSlot === undefined ? {} : { minContextSlot: at.minContextSlot }),
          ...("until" in bound ? { until: signature(bound.until) } : {}),
          ...(before ? { before } : {}),
        }),
      );
      for (const s of page) {
        if ("afterSlot" in bound && s.slot <= bound.afterSlot) return { entries: out, covered: true };
        out.push({ signature: s.signature, slot: s.slot, failed: s.err !== null });
      }
      if (page.length < SIGNATURE_PAGE) return { entries: out, covered: false };
      before = page[page.length - 1]!.signature;
    }
  }

  private async newestSignatureUpTo(addr: string, height: bigint): Promise<string | undefined> {
    let before: ReturnType<typeof signature> | undefined;
    for (;;) {
      const page = await send(this.rpc.getSignaturesForAddress(address(addr), { commitment: this.commitment, limit: 100, ...(before ? { before } : {}) }));
      const hit = page.find((s) => s.slot <= height);
      if (hit) return hit.signature;
      if (page.length < 100) return undefined;
      before = page[page.length - 1]!.signature;
    }
  }

  private async fetchTransaction(sig: string): Promise<ParsedTransaction> {
    // maxSupportedTransactionVersion 1 (not 0): mainnet carries v1 transactions, which the RPC refuses to return at 0.
    const ask = () => send(this.rpc.getTransaction(signature(sig), { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: this.commitment }));
    // Listed by one node, asked of another that may be a block behind (this call takes no `minContextSlot`): once more, usually of the
    // next node, before the deposit is set aside for TX_RETRY_BASE_MS.
    const tx = (await ask()) ?? (await new Promise((resolve) => setTimeout(resolve, TX_NOT_YET_MS)).then(ask));
    if (!tx) throw new TxNotReturnedError(sig);
    return tx;
  }

  // ── balances & token metadata ──────────────────────────────────────────────

  /** SOL and wrapped SOL share one account between transactions: a buy paid in them runs alone. */
  parallelBuys(assetIn: string): number {
    return assetIn === NATIVE || assetIn === WSOL_MINT ? 1 : PARALLEL_BUYS;
  }

  async getBalance(wallet: string, asset: string, opts: { atHeight?: bigint } = {}): Promise<bigint> {
    return (await this.holding(wallet, asset, opts)).total;
  }

  /**
   * All of it or null: a transaction since the scan may have brought money (which one did isn't looked at, the next scan does that), and
   * so may one it still waits for, unless that is too old by now to be credited. The list is asked of a node that is no older than the
   * balance, and that one of none older than the balance the caller read: money that left and came in between would not show.
   */
  async getScannedBalance(
    wallet: string,
    asset: string,
    at: { cursor: string; maxAgeMs?: number },
    _senders: readonly string[],
    balance: bigint,
  ): Promise<bigint | null> {
    const cursor = decodeCursor(at.cursor);
    const lateBefore = Date.now() - (at.maxAgeMs ?? Infinity);
    if (cursor.gap || Object.values(cursor.retry ?? {}).some((r) => !(r.since !== undefined && r.since < lateBefore))) return null;
    const now = await this.holding(wallet, asset, { atHeight: max(cursor.height, this.balanceSlot()) });
    if (now.total !== balance) return null;
    const lists = await mapLimit(now.accounts, TX_FETCH_CONCURRENCY, async (addr) => {
      const known = cursor.sigs[addr];
      const since = known ? await this.listSince(addr, known, now.slot) : null;
      return since ? { entries: since, covered: true } : this.listSignatures(addr, { afterSlot: cursor.height }, { minContextSlot: now.slot });
    });
    // As in the scan: a list that just ends may be a node without the history since an old cursor.
    const old = now.slot - cursor.height > HISTORY_CHECK_SLOTS;
    return lists.some((l) => (old && !l.covered) || l.entries.some((e) => !e.failed)) ? null : balance;
  }

  /** The newest slot a balance was read at. Kept for a while only: a node that named one far ahead must not bind the reads for ever. */
  private newestBalance = { slot: 0n, at: 0 };
  private balanceSlot = (): bigint => (Date.now() - this.newestBalance.at < BALANCE_SLOT_MEMORY_MS ? this.newestBalance.slot : 0n);
  private noteBalanceSlot(slot: bigint): void {
    if (slot >= this.balanceSlot()) this.newestBalance = { slot, at: Date.now() };
  }

  /** What the wallet holds of an asset, on which accounts, and the slot that was read at. */
  private async holding(wallet: string, asset: string, opts: { atHeight?: bigint } = {}): Promise<{ total: bigint; accounts: string[]; slot: bigint }> {
    assertAddress(wallet, "wallet");
    const at = { commitment: this.commitment, ...(opts.atHeight === undefined ? {} : { minContextSlot: opts.atHeight }) };
    if (asset === NATIVE) {
      const { context, value } = await send(this.rpc.getBalance(address(wallet), at));
      this.noteBalanceSlot(context.slot);
      return { total: value, accounts: [wallet], slot: context.slot };
    }
    assertAddress(asset, "asset");
    const { context, value } = await send(this.rpc.getTokenAccountsByOwner(address(wallet), { mint: address(asset) }, { encoding: "jsonParsed", ...at }));
    this.noteBalanceSlot(context.slot);
    let total = 0n;
    for (const account of value) total += BigInt(TokenAccountData.parse(account.account.data).parsed.info.tokenAmount.amount);
    return { total, accounts: value.map((a) => a.pubkey as string), slot: context.slot };
  }

  async getWalletBalances(wallet: string): Promise<Map<string, bigint>> {
    assertAddress(wallet, "wallet");
    const out = new Map<string, bigint>([[NATIVE, (await this.holding(wallet, NATIVE)).total]]);
    // One read per token program: every token account the wallet owns, associated or not, whatever its mint.
    for (const program of [TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM]) {
      const { context, value } = await send(
        this.rpc.getTokenAccountsByOwner(address(wallet), { programId: address(program) }, { encoding: "jsonParsed", commitment: this.commitment }),
      );
      this.noteBalanceSlot(context.slot);
      for (const account of value) {
        // A response the driver can't read is an error, never a zero: parse() throws and the whole read fails.
        const info = OwnedTokenAccount.parse(account.account.data).parsed.info;
        out.set(info.mint, (out.get(info.mint) ?? 0n) + BigInt(info.tokenAmount.amount));
      }
    }
    return out;
  }

  async getTokenMeta(asset: string): Promise<TokenMeta> {
    if (asset === NATIVE) return { address: NATIVE, symbol: CHAINS[this.chain].nativeSymbol, name: "Solana", decimals: CHAINS[this.chain].nativeDecimals };
    assertAddress(asset, "asset");
    const cached = this.metaCache.get(asset);
    if (cached) return cached;

    const mint = await this.fetchMint(asset);
    if (!mint) throw new Error(`${asset} is not a token mint on ${this.chain}`);
    const listed = await this.lookupJupiterToken(asset);
    const onChain = tokenMetadataExtension(mint);
    const meta: TokenMeta = {
      address: asset,
      symbol: listed?.symbol ?? onChain?.symbol ?? shortMint(asset),
      name: listed?.name ?? onChain?.name ?? shortMint(asset),
      decimals: mint.decimals,
    };
    // Only a name Jupiter gave is kept for good: a mint it doesn't list yet is asked for again.
    if (listed) this.metaCache.set(asset, meta);
    return meta;
  }

  async getDecimals(assets: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (let i = 0; i < assets.length; i += MULTIPLE_ACCOUNTS_MAX) {
      const batch = assets.slice(i, i + MULTIPLE_ACCOUNTS_MAX);
      const { value } = await send(
        this.rpc.getMultipleAccounts(
          batch.map((a) => address(a)),
          { encoding: "jsonParsed", commitment: this.commitment },
        ),
      );
      value.forEach((account, j) => {
        if (!account || (account.owner !== TOKEN_PROGRAM_ADDRESS && account.owner !== TOKEN_2022_PROGRAM)) return;
        const mint = MintInfo.safeParse(account.data);
        if (mint.success) out.set(batch[j]!, mint.data.parsed.info.decimals);
      });
    }
    return out;
  }

  async getMintControls(assets: readonly string[]): Promise<Map<string, MintControls>> {
    const out = new Map<string, MintControls>();
    for (let i = 0; i < assets.length; i += MULTIPLE_ACCOUNTS_MAX) {
      const batch = assets.slice(i, i + MULTIPLE_ACCOUNTS_MAX);
      const { value } = await send(
        this.rpc.getMultipleAccounts(
          batch.map((a) => address(a)),
          { encoding: "jsonParsed", commitment: this.commitment },
        ),
      );
      value.forEach((account, j) => {
        if (!account || (account.owner !== TOKEN_PROGRAM_ADDRESS && account.owner !== TOKEN_2022_PROGRAM)) return;
        const controls = readMintControls(account.data, account.owner === TOKEN_2022_PROGRAM);
        if (controls) out.set(batch[j]!, controls);
      });
    }
    return out;
  }

  async getUiMultiplier(asset: string): Promise<UiMultiplier | null> {
    const state = ScaledUiAmount.safeParse((await this.fetchMint(asset))?.extensions.get("scaledUiAmountConfig"));
    if (!state.success) return null;
    const at = state.data.newMultiplierEffectiveTimestamp * 1000;
    const next = state.data.newMultiplier;
    return { current: Date.now() >= at ? next : state.data.multiplier, next, at };
  }

  /** Jupiter's token list, best effort: undefined means "could not ask", null means "not listed". */
  private async lookupJupiterToken(mint: string): Promise<JupiterToken | null | undefined> {
    if (this.chain !== "solana") return null;
    const cached = this.jupiterTokens.get(mint);
    if (cached && Date.now() < cached.until) return cached.token;
    try {
      const token = await this.jupiter.findToken(mint);
      this.jupiterTokens.set(mint, { token, until: Date.now() + JUPITER_TOKEN_TTL_MS });
      return token;
    } catch {
      // What it said last is better than nothing.
      return cached?.token;
    }
  }

  private async fetchMint(asset: string): Promise<MintDetails | null> {
    const { value } = await send(this.rpc.getAccountInfo(address(asset), { encoding: "jsonParsed", commitment: this.commitment }));
    return mintDetails(value);
  }

  /** The same for several, a hundred to a request; what is not a mint is left out. */
  private async fetchMints(assets: readonly string[]): Promise<Map<string, MintDetails>> {
    const accounts = await this.parsedAccounts(assets);
    return new Map(
      assets.flatMap((asset, i): [string, MintDetails][] => {
        const mint = mintDetails(accounts[i] ?? null);
        return mint ? [[asset, mint]] : [];
      }),
    );
  }

  // ── swaps ──────────────────────────────────────────────────────────────────

  /**
   * The pinned route (Jupiter Metis /swap/v1), or, when the owner turned on `venues.jupiterOrder`, the Swap API V2 order if it pays at
   * least `minAdvantageBps` more (or the pinned route has none, as for Ondo tokens) and its transaction passed the order guard. The
   * order is for a buy that stays on the wallet: direct delivery keeps the pinned route, whose transactions are proven for it.
   */
  async quote(asked: SwapQuoteRequest): Promise<SwapQuote> {
    const req = { ...asked, assetOut: receivedAsset(asked.assetOut) };
    const venue = this.orderVenue.settings();
    // Jupiter refuses an order for a wallet nobody holds ("Winning quote has no transaction", every token tried 2026-12-22): not asked.
    const cantOrder = req.directDelivery === true || req.wallet === QUOTE_ONLY_WALLET.solana || req.excludeVenues?.includes(ORDER_VENUE) === true;
    if (!venue.enabled || this.chain !== "solana" || cantOrder) return this.pinnedQuote(req);
    this.checkQuoteRequest(req);
    const inHand = req.pinned && samePinned(req.pinned, req) ? req.pinned : null;
    const [pinned] = await Promise.allSettled([inHand ?? this.pinnedQuote(req)]);
    // `venueMarginBps` is only given when the pinned route's quote was refused: whether that route pays well no longer matters then.
    const compared = pinned.status === "fulfilled" && req.venueMarginBps === undefined;
    if (compared && req.fairOut !== undefined && pinned.value.expectedOut * 10_000n >= req.fairOut * BigInt(10_000 - venue.minAdvantageBps))
      return pinned.value;
    const [order] = await Promise.allSettled([this.orderVenue.quote(req, { onlyChance: !compared })]);
    return chooseNetOfFees(pinned, order, req.venueMarginBps ?? venue.minAdvantageBps, req.outPerNative);
  }

  directSkipsVenues(): boolean {
    return this.chain === "solana" && this.orderVenue.settings().enabled;
  }

  minBuy(token: Pick<Token, "chain" | "stock">): MinBuy | null {
    return this.directSkipsVenues() ? minBuyOf(token) : null;
  }

  /** USDC while the owner's order venue is on (mainnet): JupiterZ market makers quote stocks against it, never against USDT. */
  stockHub(assetIn: string): { asset: string; minAdvantageBps: number } | null {
    const venue = this.orderVenue.settings();
    if (this.chain !== "solana" || !venue.enabled || toMint(assetIn) === USDC_MINT) return null;
    return { asset: USDC_MINT, minAdvantageBps: venue.minAdvantageBps };
  }

  private checkQuoteRequest(req: SwapQuoteRequest): { inputMint: string; outputMint: string } {
    this.assertJupiterAvailable();
    const inputMint = toMint(req.assetIn);
    const outputMint = toMint(req.assetOut);
    assertAddress(inputMint, "assetIn");
    assertAddress(outputMint, "assetOut");
    if (inputMint === outputMint) throw new Error("assetIn and assetOut are the same asset");
    if (req.amountIn <= 0n) throw new Error("amountIn must be positive");
    if (!Number.isInteger(req.slippageBps) || req.slippageBps < 0 || req.slippageBps > 10_000)
      throw new Error("slippageBps must be an integer from 0 to 10000");
    return { inputMint, outputMint };
  }

  /** The token program that owns a mint; wrapped SOL is an SPL Token mint. Null when the address is no mint. */
  private async tokenProgramOf(mint: string): Promise<string | null> {
    if (mint === WSOL_MINT) return TOKEN_PROGRAM_ADDRESS;
    const known = this.tokenPrograms.get(mint);
    if (known) return known;
    const details = await this.fetchMint(mint);
    if (!details) return null;
    this.tokenPrograms.set(mint, details.programId);
    return details.programId;
  }

  private async pinnedQuote(req: SwapQuoteRequest): Promise<SwapQuote> {
    const { inputMint, outputMint } = this.checkQuoteRequest(req);

    const { raw, data } = await this.jupiter.quote({
      inputMint,
      outputMint,
      amount: req.amountIn,
      slippageBps: req.slippageBps,
      excludeDexes: req.excludeVenues?.filter((v) => v !== ORDER_VENUE) ?? [],
    });
    if (data.inputMint !== inputMint || data.outputMint !== outputMint || data.inAmount !== req.amountIn.toString() || data.swapMode !== "ExactIn") {
      throw new Error("Jupiter returned a quote for a different swap than requested");
    }

    // The floor the swap enforces comes from the aggregator too, and the engine's later checks compare against it: a
    // response whose floor sits below what the requested slippage allows would let the swap pay out less than the strategy accepts.
    const expectedOut = parseAmount(data.outAmount, "outAmount");
    const minOut = parseAmount(data.otherAmountThreshold, "otherAmountThreshold");
    const allowedFloor = (expectedOut * BigInt(10_000 - req.slippageBps)) / 10_000n;
    if (minOut < allowedFloor) {
      throw new Error(
        `Jupiter returned a minimum output of ${minOut}, below the ${allowedFloor} that ${req.slippageBps} bps of slippage allows; refusing the quote`,
      );
    }

    // priceImpactPct is a fraction of 1 (0.38 = 38%), not a percentage.
    const impact = Number(data.priceImpactPct);
    const labels = data.routePlan.map((s) => s.swapInfo.label ?? "unknown");
    return {
      dex: "jupiter",
      venues: [...new Set(labels)].filter((l) => l !== "unknown"),
      assetIn: req.assetIn,
      assetOut: req.assetOut,
      amountIn: req.amountIn,
      expectedOut,
      minOut,
      priceImpactBps: Number.isFinite(impact) ? Math.round(Math.max(0, impact) * 10_000) : null,
      route: this.describeRoute(req.assetIn, req.assetOut, labels),
      liquidityUsd: null,
      gasEstimate: null,
      payload: raw,
      quotedAt: Date.now(),
    };
  }

  async readOnlyQuotes(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]> {
    if (this.chain !== "solana") return [];
    try {
      const q = await this.jupiter.orderQuote({ inputMint: toMint(req.assetIn), outputMint: toMint(req.assetOut), amount: req.amountIn });
      // Executable: the venue is on and the router is one whose transactions the guard verifies (quote() then chooses by price).
      const executable = this.orderVenue.settings().enabled && q.router !== null && VERIFIED_ORDER_ROUTERS.includes(q.router);
      return [{ source: "jupiter-order", router: q.router, amountOut: q.outAmount, priceImpactBps: q.priceImpactBps, error: q.error, executable }];
    } catch (err) {
      // A 4xx is an answer ("Failed to get quotes" is a 400); anything else says nothing, which matters only where the venue would be used.
      const status = err instanceof JupiterError ? err.status : null;
      const answered = status !== null && status >= 400 && status < 500 && status !== 429;
      const error = err instanceof Error ? err.message : String(err);
      const unavailable = this.orderVenue.settings().enabled && !answered;
      return [{ source: "jupiter-order", router: null, amountOut: null, priceImpactBps: null, error, ...(unavailable ? { unavailable } : {}) }];
    }
  }

  private describeRoute(assetIn: string, assetOut: string, labels: string[]): string {
    const symbol = (asset: string) => (asset === NATIVE ? "SOL" : (this.metaCache.get(asset)?.symbol ?? shortMint(asset)));
    return `${symbol(assetIn)} → ${symbol(assetOut)} via ${[...new Set(labels)].join(", ")}`;
  }

  /**
   * `assetOut: "native"` works as is: the quote routes to wSOL and /swap unwraps it into the wallet (wrapAndUnwrapSol).
   * A recipient other than the wallet asks for direct delivery (see buildDirectSwap); native SOL and wSOL are not supported there.
   */
  async buildSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: FeeOptions): Promise<PreparedTx[]> {
    const direct = recipient !== wallet;
    if (direct && this.chain !== "solana") throw new DirectUnsupportedError("route unavailable: Jupiter supports mainnet only, not Solana devnet");
    this.assertJupiterAvailable();
    assertAddress(wallet, "wallet");
    if (direct) assertAddress(recipient, "recipient");
    if (Date.now() - quote.quotedAt > QUOTE_MAX_AGE_MS) throw new Error("Quote is older than 30 seconds; request a new one");
    if (isOrderPayload(quote.payload)) return this.buildOrderSwap(quote, wallet, recipient);

    const quoted = quote.payload as { inputMint?: unknown; outputMint?: unknown; inAmount?: unknown } | null;
    if (quoted?.inputMint !== toMint(quote.assetIn) || quoted?.outputMint !== toMint(quote.assetOut) || quoted?.inAmount !== quote.amountIn.toString()) {
      throw new Error("Quote payload does not match the quote it belongs to");
    }
    if (direct) return this.buildDirectSwap(quote, wallet, recipient, opts);

    const priority = this.swapPriority(opts?.feeLevel ?? "standard");
    const swap = await this.jupiter.swap({ quoteResponse: quote.payload, userPublicKey: wallet, priority });
    if (swap.simulationError) throw await this.simulationFailure(swap.swapTransaction, swap.simulationError);

    const decoded = decodeWireTransaction(swap.swapTransaction);
    const signers = Object.keys(decoded.signatures);
    if (signers.length !== 1 || signers[0] !== wallet) throw new Error("Jupiter returned a transaction that needs signers other than the wallet; refusing it");
    // Never sign what isn't the swap that was asked for: its own amounts and accounts, and no transfers, approvals or authority changes.
    const inputMint = toMint(quote.assetIn);
    const plain = { inputMint, outputMint: toMint(quote.assetOut), amountIn: quote.amountIn, minOut: quote.minOut };
    await assertSafeSwap(swap.swapTransaction, { wallet, maxPriorityLamports: priority.maxLamports, plain }).catch((err: unknown) => {
      throw new Error(`Jupiter returned a transaction that fails the safety check: ${err instanceof Error ? err.message : String(err)}`);
    });

    const payload: TxPayload = {
      txBase64: swap.swapTransaction,
      lastValidBlockHeight: await this.lastValidHeightNow(),
      outAsset: quote.assetOut,
      // Jupiter wraps the wallet's SOL whenever the input is wSOL.
      spend: { mint: inputMint === WSOL_MINT ? NATIVE : inputMint, amount: quote.amountIn.toString(), atMost: true },
    };
    return [{ label: "swap", payload, recipient: wallet }];
  }

  /**
   * The transaction of a Jupiter /order quote (see OrderVenue.build): the one Jupiter built, checked again against the approved intent.
   * It pays the wallet; a recipient is served by the forward that follows the buy, never by this transaction.
   */
  private async buildOrderSwap(quote: SwapQuote, wallet: string, recipient: string): Promise<PreparedTx[]> {
    if (recipient !== wallet) throw new DirectUnsupportedError("Jupiter's order transactions are not proven for a third party's account");
    const { txBase64, order } = await this.orderVenue.build(quote, wallet);
    const payload: TxPayload = { txBase64, lastValidBlockHeight: 0, outAsset: quote.assetOut, order };
    return [{ label: "swap", payload, recipient: wallet }];
  }

  /**
   * Direct delivery: the swap pays the recipient's associated token account, so no second transaction forwards the output.
   * - The mint's real token program is the owner of the mint account, read from our RPC; Token-2022 mints may carry only
   *   known-harmless extensions (assertDeliverableMint).
   * - The recipient's canonical account is read the same way. Valid and initialized: ask Jupiter to pay it
   *   (destinationTokenAccount, which Jupiter assumes is initialized). Missing: return only a transaction of ours that creates
   *   it (idempotent, so a restart or a concurrent creation is harmless); it is flagged requoteAfter, because once it lands
   *   the engine has to look at the account again and quote again before any swap is built.
   * - Anything that exists but is not exactly that account, native SOL / wSOL and every form that cannot be proven throw
   *   DirectUnsupportedError, so the engine applies the owner's fallback policy instead of paying an unverified destination.
   */
  private async buildDirectSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: FeeOptions): Promise<PreparedTx[]> {
    if (quote.assetOut === NATIVE || quote.assetOut === WSOL_MINT) {
      throw new DirectUnsupportedError(
        "native SOL delivery unverified: Jupiter's nativeDestinationAccount needs instructionVersion V2, which the v1 API reference does not document",
      );
    }
    const quoted = quote.payload as { swapMode?: unknown; otherAmountThreshold?: unknown };
    if (quoted.swapMode !== "ExactIn") throw new DirectUnsupportedError("only exact-input quotes can be delivered directly");
    if (quoted.otherAmountThreshold !== quote.minOut.toString()) throw new Error("Quote payload does not match the quote it belongs to");

    const outputMint = quote.assetOut;
    const inputMint = toMint(quote.assetIn);
    assertAddress(outputMint, "assetOut");
    const out = await this.fetchMint(outputMint);
    if (!out) throw new DirectUnsupportedError("the output is not an SPL token mint");
    assertDeliverableMint(out);
    const outputTokenProgram = out.programId;
    const inputTokenProgram = inputMint === WSOL_MINT ? TOKEN_PROGRAM_ADDRESS : (await this.fetchMint(inputMint))?.programId;
    if (!inputTokenProgram) throw new DirectUnsupportedError("the input is not an SPL token mint");

    const [destinationAta] = await findAssociatedTokenPda({ owner: address(recipient), mint: address(outputMint), tokenProgram: outputTokenProgram });
    const state = classifyRecipientAccount(await this.readAccount(destinationAta), { tokenProgram: outputTokenProgram, mint: outputMint, owner: recipient });
    if (state === "missing") return [await this.buildRecipientAccountTx(wallet, recipient, outputMint, outputTokenProgram, destinationAta)];

    const priority = this.swapPriority(opts?.feeLevel ?? "standard");
    const swap = await this.jupiter.swap({ quoteResponse: quote.payload, userPublicKey: wallet, priority, destinationTokenAccount: destinationAta });
    if (swap.simulationError) throw await this.simulationFailure(swap.swapTransaction, swap.simulationError);

    const decoded = decodeWireTransaction(swap.swapTransaction);
    const signers = Object.keys(decoded.signatures);
    if (signers.length !== 1 || signers[0] !== wallet) throw new Error("Jupiter returned a transaction that needs signers other than the wallet; refusing it");
    const direct: DirectPayload = {
      recipient,
      destinationAta,
      inputMint,
      inputTokenProgram,
      outputMint,
      outputTokenProgram,
      amountIn: quote.amountIn.toString(),
      minOut: quote.minOut.toString(),
      maxPriorityLamports: priority.maxLamports,
    };
    await assertSafeSwapTransaction(decoded, { wallet, maxPriorityLamports: priority.maxLamports, direct: directIntent(direct) }).catch((err: unknown) => {
      // A form we cannot verify follows the owner's policy; a transaction that contradicts what was asked for is refused outright.
      if (err instanceof SwapGuardError && err.kind === "unsupported") throw new DirectUnsupportedError(err.message);
      throw new Error(`Jupiter returned a transaction that fails the safety check: ${err instanceof Error ? err.message : String(err)}`);
    });

    const payload: TxPayload = { txBase64: swap.swapTransaction, lastValidBlockHeight: await this.lastValidHeightNow(), outAsset: quote.assetOut, direct };
    return [{ label: "swap", payload, recipient }];
  }

  /**
   * The last block height of a transaction a provider built, from our own node: its blockhash is no newer than the newest one now. The
   * height the provider names is not used: too low, it would declare the swap expired, and sign another, while it can still land.
   */
  private async lastValidHeightNow(): Promise<number> {
    const { value } = await send(this.rpc.getLatestBlockhash({ commitment: "confirmed" }));
    return Number(value.lastValidBlockHeight);
  }

  /** The account at `address`, read through our own RPC at the engine's commitment level; null when nothing is there. */
  private async readAccount(addr: string): Promise<RpcAccountValue | null> {
    const { value } = await send(this.rpc.getAccountInfo(address(addr), { encoding: "jsonParsed", commitment: this.commitment }));
    return value;
  }

  /**
   * Creates the recipient's associated token account for the output mint, paid by the wallet. Idempotent: if the account
   * already exists when this lands (a retry, or someone created it first) the instruction is a no-op and only the fee is spent.
   * The rent is the minimum balance the RPC reports for the account's size; it stays in the recipient's account.
   */
  /**
   * The rent the wallet locks the first time it receives `asset`: its associated token account, sized like the recipient accounts
   * this driver opens (Token-2022 adds the account-type byte and the immutable-owner extension). 0 when the account exists.
   */
  async accountSetupCost(wallet: string, asset: string): Promise<bigint> {
    if (asset === NATIVE) return 0n;
    const known = this.knownSetupCost(wallet, asset);
    if (known !== null) return known;
    const mint = await this.fetchMint(asset);
    if (!mint) return 0n; // not a mint: the quote refuses it before any rent matters
    const [ata] = await findAssociatedTokenPda({ owner: address(wallet), mint: address(asset), tokenProgram: mint.programId });
    const cost = (await this.readAccount(ata)) !== null ? 0n : await this.rentOf(recipientAccountSize(mint.programId));
    this.setupCostCache.set(`${wallet}:${asset}`, { cost, at: Date.now() });
    return cost;
  }

  private knownSetupCost(wallet: string, asset: string): bigint | null {
    const hit = this.setupCostCache.get(`${wallet}:${asset}`);
    return hit && (hit.cost === 0n || Date.now() - hit.at < 60_000) ? hit.cost : null;
  }

  async accountSetupCosts(wallet: string, assets: readonly string[]): Promise<Map<string, bigint>> {
    const unknown = assets.filter((a) => a !== NATIVE && this.knownSetupCost(wallet, a) === null);
    // One alone takes as many requests either way. What isn't a mint here is asked alone below.
    if (unknown.length > 1) {
      const programs = (await this.readAccounts(unknown)).map((a) => a?.owner);
      const mints = unknown.flatMap((asset, i) => {
        const program = programs[i];
        return program === TOKEN_PROGRAM_ADDRESS || program === TOKEN_2022_PROGRAM ? [{ asset, program }] : [];
      });
      const atas = await Promise.all(
        mints.map(async (m) => (await findAssociatedTokenPda({ owner: address(wallet), mint: address(m.asset), tokenProgram: m.program }))[0]),
      );
      const accounts = await this.readAccounts(atas);
      for (const [i, { asset, program }] of mints.entries()) {
        const cost = accounts[i] ? 0n : await this.rentOf(recipientAccountSize(program));
        this.setupCostCache.set(`${wallet}:${asset}`, { cost, at: Date.now() });
      }
    }
    const out = new Map<string, bigint>();
    for (const asset of assets) out.set(asset, await this.accountSetupCost(wallet, asset));
    return out;
  }

  /** Which program owns each account, in the order asked; null where nothing is there. */
  private async readAccounts(addresses: readonly string[]): Promise<({ owner: Address } | null)[]> {
    const out: ({ owner: Address } | null)[] = [];
    for (let i = 0; i < addresses.length; i += MULTIPLE_ACCOUNTS_MAX) {
      const part = addresses.slice(i, i + MULTIPLE_ACCOUNTS_MAX).map((a) => address(a));
      const { value } = await send(
        this.rpc.getMultipleAccounts(part, { encoding: "base64", dataSlice: { offset: 0, length: 0 }, commitment: this.commitment }),
      );
      out.push(...value);
    }
    return out;
  }

  private rents = new Map<number, { rent: Promise<bigint>; at: number }>();
  /** The rent of an account of `size` bytes, for what is claimed and shown (the transaction itself is simulated): the network changes it once in years. */
  private rentOf(size: number): Promise<bigint> {
    const hit = this.rents.get(size);
    if (hit && Date.now() - hit.at < 3_600_000) return hit.rent;
    const rent = send(this.rpc.getMinimumBalanceForRentExemption(BigInt(size), { commitment: this.commitment })).then(BigInt);
    this.rents.set(size, { rent, at: Date.now() });
    rent.catch(() => this.rents.delete(size));
    return rent;
  }

  private async buildRecipientAccountTx(wallet: string, recipient: string, mint: string, tokenProgram: Address, ata: string): Promise<PreparedTx> {
    const [rent, { value: blockhash }] = await Promise.all([
      send(this.rpc.getMinimumBalanceForRentExemption(BigInt(recipientAccountSize(tokenProgram)), { commitment: this.commitment })),
      send(this.rpc.getLatestBlockhash({ commitment: "confirmed" })),
    ]);
    const create = getCreateAssociatedTokenIdempotentInstruction({
      payer: createNoopSigner(address(wallet)),
      ata: address(ata),
      owner: address(recipient),
      mint: address(mint),
      tokenProgram,
    });
    const payload: TxPayload = {
      ...compileWithFeeVariants(buildMessage(wallet, blockhash, [create]), TRANSFER_CU_LIMIT.token),
      lastValidBlockHeight: Number(blockhash.lastValidBlockHeight),
      prep: { recipient, mint, tokenProgram, ata },
    };
    return { label: "create-recipient-account", payload, requoteAfter: true, costs: { rentNative: rent.toString() } };
  }

  private swapPriority(level: FeeLevel): { level: JupiterPriorityLevel; maxLamports: number } {
    const cap = this.priorityFeeMaxLamports;
    const maxLamports = level === "economy" ? Math.min(cap, ECONOMY_PRIORITY_CAP_LAMPORTS) : level === "fast" ? cap * FAST_PRIORITY_CAP_FACTOR : cap;
    return { level: SWAP_PRIORITY_LEVEL[level], maxLamports };
  }

  /**
   * The 5000-lamport signature fee plus the priority fee of a typical swap (100k CU) at `level`, read from
   * Jupiter's own fee-market estimate and clamped to the level's cap. Not from the RPC's getRecentPrioritizationFees: asked for the same
   * pools it said 0 at the median where Jupiter's was 6k to 321k (4 routes, 2026-12-22), and a fee read as 0 passes every fee limit.
   * Only the fee: the rent for a token account the wallet may need to open (754,475 lamports on 2026-12-24, refundable) is not included. Cached for 30 s.
   */
  async estimateSwapFee(level: FeeLevel, opts: { freshForMs?: number } = {}): Promise<bigint> {
    return (await this.estimateSwapFeeDetail(level, opts)).total;
  }

  /**
   * The swap fee split into what every transaction pays (the base fee per signature) and the priority fee at `level`. A refresh that
   * fails (a slow or rate-limited Jupiter) falls back to the last estimate for up to 30 minutes, marked stale; never to a guess.
   */
  async estimateSwapFeeDetail(
    level: FeeLevel,
    opts: { freshForMs?: number } = {},
  ): Promise<{ total: bigint; base: bigint; priority: bigint; stale: boolean; at: number }> {
    const maxAge = FEE_ESTIMATE_TTL_MS - (opts.freshForMs ?? 0);
    const detail = (fee: bigint, at: number, stale: boolean) => ({ total: fee, base: BASE_FEE_LAMPORTS, priority: fee - BASE_FEE_LAMPORTS, stale, at });
    const cached = this.swapFeeCache.get(level);
    if (cached && Date.now() - cached.at < maxAge) return detail(cached.fee, cached.at, false);
    try {
      let inflight = this.swapFeeInflight.get(level);
      if (!inflight) {
        inflight = this.freshSwapFee(level, maxAge).finally(() => this.swapFeeInflight.delete(level));
        this.swapFeeInflight.set(level, inflight);
      }
      const fee = await inflight;
      return detail(fee, Date.now(), false);
    } catch (err) {
      const last = this.lastSwapFee.get(level);
      if (last && Date.now() - last.at < FEE_ESTIMATE_STALE_MS) return detail(last.fee, last.at, true);
      throw err;
    }
  }

  private async freshSwapFee(level: FeeLevel, maxAge: number): Promise<bigint> {
    // Devnet has no Jupiter and no fee market worth pricing.
    if (this.chain !== "solana") return BASE_FEE_LAMPORTS;

    const priority = this.swapPriority(level);
    // Each level costs one /swap call; the quote under them is fetched once per TTL (Jupiter keyless allows few).
    if (!this.estimateQuote || Date.now() - this.estimateQuote.at >= maxAge) {
      const q = await this.jupiter.quote({ inputMint: WSOL_MINT, outputMint: USDC_MINT, amount: ESTIMATE_QUOTE_AMOUNT, slippageBps: 100 });
      this.estimateQuote = { raw: q.raw, at: Date.now() };
    }
    const raw = this.estimateQuote.raw;
    // Uncapped on purpose: the price is read here and capped below, since a capped price would read as the cap.
    const swap = await this.jupiter.swap({
      quoteResponse: raw,
      userPublicKey: ESTIMATE_WALLET,
      priority: { level: priority.level, maxLamports: 10_000_000 },
      dynamicComputeUnitLimit: false,
    });
    const budget = swap.prioritizationType?.computeBudget;
    const microLamportsPerCu = budget?.estimatedMicroLamports ?? budget?.microLamports;
    if (microLamportsPerCu === undefined) throw new Error("Jupiter did not report a priority fee estimate");

    const typicalPriority = (BigInt(Math.round(microLamportsPerCu)) * TYPICAL_SWAP_COMPUTE_UNITS + 999_999n) / 1_000_000n;
    const capped = typicalPriority < BigInt(priority.maxLamports) ? typicalPriority : BigInt(priority.maxLamports);
    const fee = this.orderedWithFreshLevels(level, BASE_FEE_LAMPORTS + capped);
    this.swapFeeCache.set(level, { fee, at: Date.now() });
    this.lastSwapFee.set(level, { fee, at: Date.now() });
    return fee;
  }

  /**
   * Jupiter's fee-market reading swings between calls, so levels sampled a few seconds apart can come
   * out inverted (economy above standard). Keep economy <= standard <= fast among the estimates still fresh.
   */
  private orderedWithFreshLevels(level: FeeLevel, fee: bigint): bigint {
    const rank = FEE_LEVELS.indexOf(level);
    const fresh = (other: FeeLevel) => {
      const cached = this.swapFeeCache.get(other);
      return cached && Date.now() - cached.at < FEE_ESTIMATE_TTL_MS ? cached.fee : undefined;
    };
    let result = fee;
    for (const lower of FEE_LEVELS.slice(0, rank)) result = max(result, fresh(lower) ?? 0n);
    for (const higher of FEE_LEVELS.slice(rank + 1)) {
      const cap = fresh(higher);
      if (cap !== undefined && cap < result) result = cap;
    }
    return result;
  }

  // ── transfers ──────────────────────────────────────────────────────────────

  async buildTransfer(wallet: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]> {
    assertAddress(wallet, "wallet");
    assertAddress(to, "recipient");
    if (amount <= 0n) throw new Error("Transfer amount must be positive");
    const payer = createNoopSigner(address(wallet));

    let instructions: Instruction[];
    if (asset === NATIVE) {
      instructions = [getTransferSolInstruction({ source: payer, destination: address(to), amount })];
    } else {
      assertAddress(asset, "asset");
      const mint = await this.fetchMint(asset);
      if (!mint) throw new Error(`${asset} is not a token mint on ${this.chain}`);
      if (hookProgram(mint)) throw new Error("Tokens with a transfer hook need extra accounts and are not supported");
      const [source] = await findAssociatedTokenPda({ owner: address(wallet), tokenProgram: mint.programId, mint: address(asset) });
      const [destination] = await findAssociatedTokenPda({ owner: address(to), tokenProgram: mint.programId, mint: address(asset) });
      instructions = [
        getCreateAssociatedTokenIdempotentInstruction({ payer, ata: destination, owner: address(to), mint: address(asset), tokenProgram: mint.programId }),
        getTransferCheckedInstruction(
          { source, mint: address(asset), destination, authority: payer, amount, decimals: mint.decimals },
          { programAddress: mint.programId },
        ),
      ];
    }

    const { value: blockhash } = await send(this.rpc.getLatestBlockhash({ commitment: "confirmed" }));
    const payload: TxPayload = {
      ...compileWithFeeVariants(buildMessage(wallet, blockhash, instructions), asset === NATIVE ? TRANSFER_CU_LIMIT.native : TRANSFER_CU_LIMIT.token),
      lastValidBlockHeight: Number(blockhash.lastValidBlockHeight),
    };
    return [{ label: "transfer", payload }];
  }

  readonly sweepMax = SWEEP_MAX;
  readonly baseFee = BASE_FEE_LAMPORTS;

  async buildSweep(wallet: string, to: string, items: readonly SweepItem[], level: FeeLevel, opts: { atHeight?: bigint } = {}): Promise<Sweep> {
    assertAddress(wallet, "wallet");
    assertAddress(to, "recipient");
    for (const i of items) assertAddress(i.asset, "asset");
    const payer = createNoopSigner(address(wallet));
    const alone: Sweep["alone"] = [];
    const planned = (
      await Promise.all(
        items.map(async ({ asset, amount }, index) => {
          const mint = await this.fetchMint(asset);
          const reason = !mint ? "not a token mint" : hookProgram(mint) ? "it has a transfer hook" : amount <= 0n ? "nothing to send" : null;
          if (!mint || reason) {
            alone.push({ index, reason: reason ?? "not a token mint" });
            return [];
          }
          const ata = async (owner: string) => (await findAssociatedTokenPda({ owner: address(owner), tokenProgram: mint.programId, mint: address(asset) }))[0];
          return [{ index, asset, amount, mint, source: await ata(wallet), destination: await ata(to) }];
        }),
      )
    ).flat();
    if (planned.length === 0) return { tx: null, included: [], alone, coin: 0n };

    const { value } = await send(
      this.rpc.getMultipleAccounts(
        planned.flatMap((p) => [p.source, p.destination]),
        { encoding: "jsonParsed", commitment: this.commitment, ...(opts.atHeight === undefined ? {} : { minContextSlot: opts.atHeight }) },
      ),
    );
    const sendable = planned.flatMap((p, n) => {
      const held = HeldTokens.safeParse(value[n * 2]?.data);
      const reason = !held.success
        ? "the wallet's token account could not be read"
        : held.data.parsed.info.state !== "initialized"
          ? `the wallet's token account is ${held.data.parsed.info.state}`
          : BigInt(held.data.parsed.info.tokenAmount.amount) < p.amount
            ? "the wallet holds less than this"
            : null;
      if (reason === null) return [{ ...p, opens: value[n * 2 + 1] === null }];
      alone.push({ index: p.index, reason });
      return [];
    });

    const { value: blockhash } = await send(this.rpc.getLatestBlockhash({ commitment: "confirmed" }));
    for (let fit = sendable.slice(0, SWEEP_MAX); fit.length > 0; fit = fit.slice(0, -1)) {
      const instructions = fit.flatMap(({ asset, amount, mint, source, destination }) => [
        getCreateAssociatedTokenIdempotentInstruction({ payer, ata: destination, owner: address(to), mint: address(asset), tokenProgram: mint.programId }),
        getTransferCheckedInstruction(
          { source, mint: address(asset), destination, authority: payer, amount, decimals: mint.decimals },
          { programAddress: mint.programId },
        ),
      ]);
      const compiled = compileWithFeeVariants(buildMessage(wallet, blockhash, instructions), TRANSFER_CU_LIMIT.token * fit.length);
      if (Buffer.from(compiled.variants?.fast ?? compiled.txBase64, "base64").length > TX_MAX_BYTES) continue;
      const sizes = fit.filter((p) => p.opens).map((p) => recipientAccountSize(p.mint.programId));
      const rents = await Promise.all(sizes.map((size) => this.rentOf(size)));
      const rent = rents.reduce((a, b) => a + b, 0n);
      const price = level === "economy" ? 0n : TRANSFER_CU_PRICE[level];
      const payload: TxPayload = {
        ...compiled,
        lastValidBlockHeight: Number(blockhash.lastValidBlockHeight),
        sweep: {
          recipient: to,
          items: fit.map((p) => ({ mint: p.asset, tokenProgram: p.mint.programId, amount: p.amount.toString(), decimals: p.mint.decimals })),
        },
      };
      return {
        tx: { label: "transfer", payload },
        included: fit.map((p) => p.index),
        alone,
        coin: BASE_FEE_LAMPORTS + (price * BigInt(TRANSFER_CU_LIMIT.token * fit.length) + 999_999n) / 1_000_000n + rent,
      };
    }
    return { tx: null, included: [], alone, coin: 0n };
  }

  async buildInstructions(wallet: string, label: string, instructions: ProgramInstruction[], spend?: { mint: string; amount: bigint }): Promise<PreparedTx> {
    assertAddress(wallet, "wallet");
    if (instructions.length === 0) throw new Error("A transaction needs at least one instruction");
    const role = (k: { isSigner: boolean; isWritable: boolean }) =>
      k.isSigner ? (k.isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER) : k.isWritable ? AccountRole.WRITABLE : AccountRole.READONLY;
    const built: Instruction[] = instructions.map((ix) => {
      assertAddress(ix.programId, "program");
      return {
        programAddress: address(ix.programId),
        accounts: ix.keys.map((k) => {
          assertAddress(k.pubkey, "account");
          return { address: address(k.pubkey), role: role(k) };
        }),
        data: ix.data,
      };
    });
    const { value: blockhash } = await send(this.rpc.getLatestBlockhash({ commitment: "confirmed" }));
    const payload: TxPayload = {
      txBase64: getBase64EncodedWireTransaction(compileTransaction(buildMessage(wallet, blockhash, built))),
      lastValidBlockHeight: Number(blockhash.lastValidBlockHeight),
      ...(spend ? { spend: { mint: spend.mint, amount: spend.amount.toString() } } : {}),
    };
    return { label, payload };
  }

  // ── closing token accounts ─────────────────────────────────────────────────

  readonly closeAccountsPerTx = CLOSE_ACCOUNTS_PER_TX;

  /**
   * Every token account the wallet owns, under both token programs. An entry that isn't the wallet's own or can't be read is left
   * out, so what is listed is what the wallet may touch. `block` says why an account can't be closed by its owner.
   */
  async listTokenAccounts(wallet: string): Promise<TokenAccountInfo[]> {
    assertAddress(wallet, "wallet");
    const lists = await Promise.all(
      (["token", "token-2022"] as const).map(async (program) => {
        const { value } = await send(
          this.rpc.getTokenAccountsByOwner(address(wallet), { programId: TOKEN_PROGRAM_IDS[program] }, { encoding: "jsonParsed", commitment: this.commitment }),
        );
        return { program, value };
      }),
    );
    const out: TokenAccountInfo[] = [];
    for (const { program, value } of lists) {
      for (const entry of value) {
        const parsed = ParsedTokenAccount.safeParse(entry);
        if (parsed.success && parsed.data.account.data.parsed.info.owner === wallet) out.push(describeTokenAccount(parsed.data, program));
      }
    }
    return out.sort((a, b) => (a.account < b.account ? -1 : 1));
  }

  /**
   * CloseAccount instructions for `accounts`, `closeAccountsPerTx` to a transaction. The destination of the rent and the authority
   * are the wallet itself, with no way to name anyone else. Every account is read again from the chain and has to be one of the
   * wallet's own without a `block`; otherwise nothing is built.
   */
  async buildCloseAccounts(wallet: string, accounts: string[]): Promise<PreparedTx[]> {
    assertAddress(wallet, "wallet");
    const wanted = [...new Set(accounts)];
    if (wanted.length === 0) throw new Error("No accounts to close");
    for (const account of wanted) assertAddress(account, "token account");
    const own = new Map((await this.listTokenAccounts(wallet)).map((a) => [a.account, a]));
    const infos = wanted.map((account) => {
      const info = own.get(account);
      if (!info) throw new Error(`${account} is not a token account of this wallet`);
      if (info.block) throw new Error(`${account} can't be closed: ${TOKEN_ACCOUNT_BLOCK_TEXT[info.block]}`);
      return info;
    });

    const { value: blockhash } = await send(this.rpc.getLatestBlockhash({ commitment: "confirmed" }));
    const authority = createNoopSigner(address(wallet));
    const txs: PreparedTx[] = [];
    for (let i = 0; i < infos.length; i += CLOSE_ACCOUNTS_PER_TX) {
      const chunk = infos.slice(i, i + CLOSE_ACCOUNTS_PER_TX);
      const instructions = chunk.map((info) =>
        getCloseAccountInstruction(
          { account: address(info.account), destination: address(wallet), owner: authority },
          { programAddress: TOKEN_PROGRAM_IDS[info.program] },
        ),
      );
      const payload: TxPayload = {
        ...compileWithFeeVariants(buildMessage(wallet, blockhash, instructions), closeComputeUnits(chunk.length)),
        lastValidBlockHeight: Number(blockhash.lastValidBlockHeight),
        close: { accounts: chunk.map((c) => c.account) },
      };
      txs.push({ label: "close-accounts", payload });
    }
    return txs;
  }

  /**
   * Why Jupiter's simulation of a swap fails: its error alone names no program, so the transaction it returned is simulated here for the
   * logs (best effort: without them the error is classified by its text).
   */
  private async simulationFailure(txBase64: string | undefined, simulationError: unknown): Promise<SwapSimulationError> {
    const error = describeError(simulationError);
    let logs: readonly string[] = [];
    if (txBase64) {
      try {
        const { value } = await send(
          this.rpc.simulateTransaction(txBase64 as Base64EncodedWireTransaction, {
            encoding: "base64",
            sigVerify: false,
            replaceRecentBlockhash: true,
            commitment: "confirmed",
          }),
        );
        logs = value.logs ?? [];
      } catch {
        // The logs explain the failure; without them the error's text still does.
      }
    }
    return new SwapSimulationError("Jupiter simulated the swap and it fails", error, await this.swapFailure(error, logs));
  }

  /** What failed a swap, with the failing venue named as Jupiter's routes name it. */
  private async swapFailure(error: string, logs: readonly string[]): Promise<ProgramFailure> {
    const failure = programFailure(error, logs);
    if (failure.kind !== "route" || !failure.programId) return failure;
    const venue = await this.jupiter.venueLabel(failure.programId);
    return venue ? { ...failure, venue } : failure;
  }

  /** A simulated swap's failure as a market condition; nothing for other transactions and errors no program raised (funds, a blockhash). */
  private async marketFailure(swap: boolean, err: unknown, logs: readonly string[] | undefined): Promise<{ failure?: ProgramFailure }> {
    if (!swap || !err || typeof err !== "object" || !("InstructionError" in err)) return {};
    const failure = await this.swapFailure(describeError(err), logs ?? []);
    return failure.kind === "slippage" || failure.kind === "route" ? { failure } : {};
  }

  /** The fee of the transfer variant sign() picks for `level`, exactly (see compileWithFeeVariants): the signature, plus at standard and
   * fast the priority price over the transfer's compute limit. */
  async estimateDeliveryFee(asset: string | null, level: FeeLevel): Promise<bigint> {
    if (level === "economy") return BASE_FEE_LAMPORTS;
    const limit = asset === NATIVE ? TRANSFER_CU_LIMIT.native : TRANSFER_CU_LIMIT.token;
    return BASE_FEE_LAMPORTS + (TRANSFER_CU_PRICE[level] * BigInt(limit) + 999_999n) / 1_000_000n;
  }

  /** The fee of the transaction variant sign() picks for `level`: the signature plus the priority fee over this many accounts' compute limit. */
  async estimateCloseAccountsFee(count: number, level: FeeLevel): Promise<bigint> {
    const price = level === "economy" ? 0n : TRANSFER_CU_PRICE[level];
    return BASE_FEE_LAMPORTS + (price * BigInt(closeComputeUnits(count)) + 999_999n) / 1_000_000n;
  }

  /**
   * Exact: the fee of the transaction variant sign() picks for `level` (signature fee plus its priority fee), and for a token the rent
   * of the recipient's token account when the transfer has to open it (buildTransfer creates it, paid in SOL by the wallet).
   */
  async estimateTransferFee(wallet: string, asset: string, to: string, level: FeeLevel): Promise<TransferFee> {
    const [probe] = await this.buildTransfer(wallet, asset, to, 1n);
    const fee = messageFeeLamports(decodeWireTransaction(variantFor(readPayload(probe!), level))) + (await this.accountSetupCost(to, asset));
    return { fee, maxFee: fee };
  }

  /**
   * Two requests for up to 49 tokens, and none of getTokenAccountsByOwner: api.mainnet-beta takes 10 of those in 10 s and publicnode none
   * (2026-12-29), so a send of many assets that asked them asset by asset took minutes.
   */
  async transferFacts(wallet: string, to: string, assets: readonly string[], level: FeeLevel, opts: { atHeight?: bigint } = {}): Promise<TransferFacts[]> {
    assertAddress(wallet, "wallet");
    assertAddress(to, "recipient");
    const tokens = assets.filter((a) => a !== NATIVE);
    for (const a of tokens) assertAddress(a, "asset");
    const mints = await this.fetchMints(tokens);
    const known = tokens.flatMap((asset) => {
      const mint = mints.get(asset);
      return mint ? [{ asset, mint }] : [];
    });
    const atas = await Promise.all(
      known.flatMap(({ asset, mint }) =>
        [wallet, to].map(async (owner) => (await findAssociatedTokenPda({ owner: address(owner), tokenProgram: mint.programId, mint: address(asset) }))[0]),
      ),
    );
    const accounts = await this.parsedAccounts([wallet, ...atas], max(opts.atHeight ?? 0n, this.balanceSlot()));
    const priority = (limit: number) => (level === "economy" ? 0n : (TRANSFER_CU_PRICE[level] * BigInt(limit) + 999_999n) / 1_000_000n);
    const facts = new Map<string, TransferFacts>();
    const fact = (asset: string, limit: number, balance: bigint): TransferFacts => {
      const fee = BASE_FEE_LAMPORTS + priority(limit);
      return { asset, balance, blocked: null, withheld: null, fee, maxFee: fee, rent: 0n };
    };
    facts.set(NATIVE, fact(NATIVE, TRANSFER_CU_LIMIT.native, accounts[0]?.lamports ?? 0n));
    for (const [n, { asset, mint }] of known.entries()) {
      const [source, destination] = [accounts[1 + n * 2], accounts[2 + n * 2]];
      const held = source ? HeldTokens.parse(source.data).parsed.info : null; // the wallet's own account of this mint: unreadable is an error, not a zero
      const theirs = HeldTokens.safeParse(destination?.data);
      facts.set(asset, {
        ...fact(asset, TRANSFER_CU_LIMIT.token, BigInt(held?.tokenAmount.amount ?? "0")),
        blocked: transferBlock(mint, held?.state ?? null, theirs.success ? theirs.data.parsed.info.state : null),
        withheld: withheldBy(mint),
        rent: destination ? 0n : await this.rentOf(recipientAccountSize(mint.programId)),
      });
    }
    const unknown = (asset: string): TransferFacts => ({
      ...fact(asset, TRANSFER_CU_LIMIT.token, 0n),
      blocked: { code: "not_transferable", detail: "it is not a token on this chain" },
    });
    return assets.map((a) => facts.get(a) ?? unknown(a));
  }

  /** Accounts as the node parses them, in the order asked; null where nothing is there. */
  private async parsedAccounts(addresses: readonly string[], atHeight = 0n) {
    const at = { encoding: "jsonParsed" as const, commitment: this.commitment, ...(atHeight > 0n ? { minContextSlot: atHeight } : {}) };
    const starts = Array.from({ length: Math.ceil(addresses.length / MULTIPLE_ACCOUNTS_MAX) }, (_, i) => i * MULTIPLE_ACCOUNTS_MAX);
    const parts = starts.map((i) => addresses.slice(i, i + MULTIPLE_ACCOUNTS_MAX).map((a) => address(a)));
    return (await Promise.all(parts.map((part) => send(this.rpc.getMultipleAccounts(part, at))))).flatMap((r) => r.value);
  }

  // ── simulate / sign / broadcast / status ───────────────────────────────────

  /** The network fee of a built transaction; null when its blockhash is already too old for one (the simulation's own fee is the fallback). */
  private async messageFee(txBase64: string): Promise<bigint | null> {
    try {
      const messageBytes = Buffer.from(decodeWireTransaction(txBase64).messageBytes).toString("base64");
      return (await send(this.rpc.getFeeForMessage(messageBytes as TransactionMessageBytesBase64, { commitment: "confirmed" }))).value;
    } catch {
      return null;
    }
  }

  async simulate(tx: PreparedTx, wallet: string, opts?: FeeOptions): Promise<SimulationResult> {
    const payload = readPayload(tx);
    const signedAs = variantFor(payload, opts?.feeLevel);
    if (payload.order) return this.simulateOrder(payload.txBase64, payload.order, wallet);
    if (payload.direct) return this.simulateDirect(payload.txBase64, payload.direct, wallet);
    if (payload.close) {
      try {
        assertSafeCloseAccountsTx(decodeWireTransaction(payload.txBase64), closeIntent(wallet, payload.close.accounts));
      } catch (err) {
        return { ok: false, error: `Safety check failed: ${err instanceof Error ? err.message : String(err)}`, fee: null, amountOut: null };
      }
    }
    if (payload.sweep) {
      try {
        await assertSafeSweepTx(decodeWireTransaction(payload.txBase64), sweepIntent(wallet, payload.sweep));
      } catch (err) {
        return { ok: false, error: `Safety check failed: ${err instanceof Error ? err.message : String(err)}`, fee: null, amountOut: null };
      }
    }
    const [{ value }, messageFee] = await Promise.all([
      send(
        this.rpc.simulateTransaction(signedAs as Base64EncodedWireTransaction, {
          encoding: "base64",
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: "confirmed",
        }),
      ),
      this.messageFee(signedAs),
    ]);
    const fee = messageFee ?? value.fee;
    const exact = exactFeeOf(payload, fee);

    let amountOut: bigint | null = null;
    if (payload.outAsset && value.err === null && value.preBalances && value.postBalances) {
      // The wallet is found by its index in the message; it pays the fee when it is the first account (always, in what this driver builds).
      const walletIndex = staticAccountKeys(decodeWireTransaction(signedAs).messageBytes).indexOf(wallet);
      amountOut = receivedAmount(
        { ...value, preBalances: value.preBalances, postBalances: value.postBalances },
        wallet,
        payload.outAsset,
        walletIndex >= 0 ? walletIndex : null,
        walletIndex === 0 ? (fee ?? 0n) : 0n,
      );
    }
    if (payload.spend && value.err === null) {
      const proof = await this.spendProof(payload.spend, value, wallet, exact.exactFee ?? fee ?? 0n);
      if (proof !== null) return { ok: false, error: `Safety check failed: ${proof}`, fee, amountOut: null, logs: value.logs ?? undefined };
    }
    const logs = value.logs ?? undefined;
    if (value.err === null) return { ok: true, error: null, fee, ...exact, amountOut, logs };
    return {
      ok: false,
      error: describeError(value.err),
      fee,
      amountOut,
      logs,
      ...(await this.marketFailure(tx.label === "swap", value.err, logs)),
      ...(payload.sweep ? failedItem(value.err) : {}),
    };
  }

  /**
   * What a program call that spends a coin would take, read from its simulation: the program may have changed since its accounts and
   * arguments were checked. The wallet is the fee payer (index 0); beyond the fee it may pay the rent of the accounts the transaction
   * may open, at the rent the node names now. That is only asked for when the fee alone doesn't explain what leaves; a node that can't
   * say throws, and nothing is signed. Null: proven.
   */
  private async spendProof(spend: NonNullable<TxPayload["spend"]>, value: SpendBalances, wallet: string, fee: bigint): Promise<string | null> {
    if (!value.preBalances || !value.postBalances || !value.preTokenBalances || !value.postTokenBalances)
      return "the RPC did not return the simulation's balances";
    const { preBalances, postBalances, preTokenBalances, postTokenBalances } = value;
    const meta = { preBalances, postBalances, preTokenBalances, postTokenBalances };
    const within = (maxLamports: bigint) => exactSpendError(meta, wallet, 0, { ...spend, amount: BigInt(spend.amount), maxLamports });
    const feeOnly = within(fee);
    if (feeOnly === null) return null;
    return within(fee + 2n * (await this.rentOf(SPEND_ACCOUNT_SIZE)) + SPEND_RENT_MARGIN_LAMPORTS);
  }

  /**
   * Proof for a Jupiter /order swap, from the simulation of the exact bytes that will be signed (the market maker's signature is
   * absent, which the simulation does not verify): the guard runs again, then the balances the simulation shows must be the approved
   * input out and at least the approved minimum in, with nothing else of the wallet's moving beyond the rent of accounts opened for it.
   * The wallet pays no network fee on these transactions (the maker does). An order that ran out while it waited is not a failed
   * simulation: it throws, and the buy is quoted again.
   */
  private async simulateOrder(txBase64: string, order: OrderTxPayload, wallet: string): Promise<SimulationResult> {
    const unsigned = decodeWireTransaction(txBase64);
    const refused = (error: string): SimulationResult => ({ ok: false, error, fee: null, amountOut: null });
    if (order.intent.wallet !== wallet) return refused("The order was made for another wallet");
    let verified: VerifiedOrder;
    try {
      verified = await assertSafeOrderTransaction(unsigned, order.intent, {
        loaded: order.loaded,
        nowSec: Math.floor(Date.now() / 1000),
        minTtlSec: SIGN_TIME_MIN_TTL_SEC,
      });
    } catch (err) {
      if (err instanceof SwapGuardError && err.kind === "unsupported" && /expire/.test(err.message))
        throw new Error("The market maker's quote expired before it was signed; quoting again");
      return refused(`Safety check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const { value } = await send(
      this.rpc.simulateTransaction(txBase64 as Base64EncodedWireTransaction, {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed",
      }),
    );
    const logs = value.logs ?? undefined;
    if (value.err !== null)
      return { ok: false, error: describeError(value.err), fee: null, amountOut: null, logs, ...(await this.marketFailure(true, value.err, logs)) };
    if (!value.preBalances || !value.postBalances || !value.preTokenBalances || !value.postTokenBalances)
      throw new Error("The RPC did not return balances for the simulation; the swap cannot be proven");
    const proof = proveOrderSwap({
      wallet,
      walletIndex: staticAccountKeys(unsigned.messageBytes).indexOf(wallet),
      intent: order.intent,
      balances: {
        preBalances: value.preBalances,
        postBalances: value.postBalances,
        preTokenBalances: value.preTokenBalances,
        postTokenBalances: value.postTokenBalances,
      },
      opensAccounts: verified.opensAccounts,
    });
    return { ok: proof.ok, error: proof.ok ? null : proof.error, fee: 0n, exactFee: 0n, amountOut: proof.amountOut, logs };
  }

  /**
   * Proof for a direct-delivery swap, from the simulation of the exact bytes that will be signed: the transaction is checked
   * against the approved intent again, the accounts that matter are read before and after (the wallet's input account,
   * the wallet, the recipient's account, and the wallet's own account for the output mint that Jupiter routes through),
   * and the result must show the recipient gaining at least minOut of the right mint
   * while the wallet gives at most the approved input and nothing else of its own moves beyond the fee.
   * A refusal is `ok: false`. When the RPC cannot supply what the proof needs the call throws: nothing is signed and the
   * engine tries again.
   */
  private async simulateDirect(txBase64: string, payload: DirectPayload, wallet: string): Promise<SimulationResult> {
    const intent = directIntent(payload);
    const unsigned = decodeWireTransaction(txBase64);
    const refused = (error: string): SimulationResult => ({ ok: false, error, fee: null, amountOut: null });
    try {
      await assertSafeSwapTransaction(unsigned, { wallet, maxPriorityLamports: payload.maxPriorityLamports, direct: intent });
    } catch (err) {
      return refused(`Safety check failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    const [inputAta] = await findAssociatedTokenPda({
      owner: address(wallet),
      mint: address(intent.inputMint),
      tokenProgram: address(intent.inputTokenProgram),
    });
    const [ownOutputAta] = await findAssociatedTokenPda({
      owner: address(wallet),
      mint: address(intent.outputMint),
      tokenProgram: address(intent.outputTokenProgram),
    });
    const tracked = [inputAta, address(wallet), address(intent.destinationAta), ownOutputAta];
    const walletIndex = staticAccountKeys(unsigned.messageBytes).indexOf(wallet);
    const before = await send(this.rpc.getMultipleAccounts(tracked, { encoding: "base64", commitment: "confirmed" }));
    const { value } = await send(
      this.rpc.simulateTransaction(txBase64 as Base64EncodedWireTransaction, {
        encoding: "base64",
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: "confirmed",
        accounts: { addresses: tracked, encoding: "base64" },
      }),
    );

    let fee: bigint | null = null;
    try {
      const messageBytes = Buffer.from(unsigned.messageBytes).toString("base64");
      fee = (await send(this.rpc.getFeeForMessage(messageBytes as TransactionMessageBytesBase64, { commitment: "confirmed" }))).value;
    } catch {
      // The blockhash may already be too old for a fee quote; the simulation's own fee is the fallback.
    }
    fee ??= value.fee;
    const logs = value.logs ?? undefined;
    if (value.err !== null)
      return { ok: false, error: describeError(value.err), fee, amountOut: null, logs, ...(await this.marketFailure(true, value.err, logs)) };

    if (!value.accounts || value.accounts.length !== tracked.length)
      throw new Error("The RPC did not return the simulated accounts; delivery cannot be proven");
    if (!value.preBalances || !value.postBalances || !value.preTokenBalances || !value.postTokenBalances) {
      throw new Error("The RPC did not return balances for the simulation; delivery cannot be proven");
    }
    const recipientBefore = value.preTokenBalances
      .filter((b) => b.owner === intent.recipient && b.mint === intent.outputMint)
      .reduce<bigint | null>((best, b) => (best === null || BigInt(b.uiTokenAmount.amount) > best ? BigInt(b.uiTokenAmount.amount) : best), null);

    const proof = proveDirectDelivery({
      wallet,
      intent,
      fee: messageFeeLamports(unsigned),
      before: before.value.map(snapshotOf),
      after: value.accounts.map(snapshotOf),
      balances: {
        preBalances: value.preBalances,
        postBalances: value.postBalances,
        preTokenBalances: value.preTokenBalances,
        postTokenBalances: value.postTokenBalances,
      },
      recipientBefore,
    });
    // The accounts "before" and the simulation are two reads. Another leg of the batch that landed in between (ADR 0015) looks like this swap
    // taking too much: the two reads then disagree about where the wallet started, and nothing is proven either way.
    if (!proof.ok) {
      const [input, own] = before.value.map(snapshotOf);
      const start = input ? parseTokenAccountBase(input.data)?.amount : undefined;
      const simulatedStart = value.preTokenBalances.find((b) => b.owner === wallet && b.mint === intent.inputMint)?.uiTokenAmount.amount;
      const moved =
        (start !== undefined && simulatedStart !== undefined && start !== BigInt(simulatedStart)) ||
        (own && walletIndex >= 0 && own.lamports !== BigInt(value.preBalances[walletIndex] ?? own.lamports));
      if (moved) throw new Error("The wallet's balance changed while the swap was simulated; trying again");
    }
    return {
      ok: proof.ok,
      error: proof.ok ? null : proof.error,
      fee,
      exactFee: max(messageFeeLamports(unsigned), fee ?? 0n),
      amountOut: proof.amountOut,
      logs,
    };
  }

  /**
   * Swaps already carry the priority fee Jupiter built into them (buildSwap's level), so `opts` only
   * matters for transfers: economy signs the no-priority variant, standard (default) and fast the others.
   */
  async sign(tx: PreparedTx, key: SecretKey, opts?: SignOptions): Promise<SignedTx> {
    const payload = readPayload(tx);
    const txBase64 = variantFor(payload, opts?.feeLevel ?? "standard");
    const signer = await createKeyPairSignerFromBytes(key);
    if (payload.order) return this.signOrder(payload, payload.order, signer, opts?.beforeSign);
    const unsigned = decodeWireTransaction(txBase64);
    const required = Object.keys(unsigned.signatures);
    if (required[0] !== signer.address) throw new Error("This transaction was built for a different wallet than the key being used to sign it");
    if (required.length !== 1) throw new Error("Transaction needs signatures from other accounts; refusing to sign it");
    // The bytes checked here are the bytes signed below: the same decoded message, not a second decode of the string.
    if (payload.direct) {
      await assertSafeSwapTransaction(unsigned, {
        wallet: signer.address,
        maxPriorityLamports: payload.direct.maxPriorityLamports,
        direct: directIntent(payload.direct),
      }).catch(refuseToSign);
    }
    if (payload.prep) {
      await assertSafeRecipientAccountTx(unsigned, {
        wallet: signer.address,
        ...payload.prep,
        maxPriorityLamports: RECIPIENT_ACCOUNT_MAX_PRIORITY_LAMPORTS,
      }).catch(refuseToSign);
    }
    if (payload.close) {
      try {
        assertSafeCloseAccountsTx(unsigned, closeIntent(signer.address, payload.close.accounts));
      } catch (err) {
        refuseToSign(err);
      }
    }

    if (payload.sweep) await assertSafeSweepTx(unsigned, sweepIntent(signer.address, payload.sweep)).catch(refuseToSign);

    opts?.beforeSign?.();
    const signed = await signTransaction([signer.keyPair], unsigned);
    return {
      hash: getSignatureFromTransaction(signed),
      raw: getBase64EncodedWireTransaction(signed),
      validity: { lastValidHeight: String(payload.lastValidBlockHeight) },
    };
  }

  /**
   * Signs the wallet's part of a Jupiter /order transaction: the guard runs once more on the bytes about to be signed (against the
   * addresses resolved when the order was verified), and only the wallet's signature slot is filled. The market maker adds its own in
   * /execute, so the transaction id (its first signature) is not known yet: `hash` is the wallet's own signature until broadcast() learns it.
   */
  private async signOrder(
    payload: TxPayload,
    order: OrderTxPayload,
    signer: Awaited<ReturnType<typeof createKeyPairSignerFromBytes>>,
    beforeSign?: () => void,
  ): Promise<SignedTx> {
    const unsigned = decodeWireTransaction(payload.txBase64);
    if (order.intent.wallet !== signer.address || !(signer.address in unsigned.signatures))
      throw new Error("This order was made for a different wallet than the key being used to sign it");
    await assertSafeOrderTransaction(unsigned, order.intent, {
      loaded: order.loaded,
      nowSec: Math.floor(Date.now() / 1000),
      minTtlSec: SIGN_TIME_MIN_TTL_SEC,
    }).catch(refuseToSign);
    // Whatever this machine's clock says, the transaction lands after this slot: how it is looked for if /execute's answer is lost. Not
    // the finalized slot, 13 s older: the deposit it spends may be the wallet's only older transaction, which a proof has to see.
    const afterSlot = await send(this.rpc.getSlot({ commitment: this.commitment }));
    beforeSign?.();
    const partial = await partiallySignTransaction([signer.keyPair], unsigned);
    const takerSignature = getBase58Decoder().decode(partial.signatures[signer.address]!);
    return {
      hash: takerSignature,
      raw: getBase64EncodedWireTransaction(partial),
      validity: { lastValidHeight: String(payload.lastValidBlockHeight) },
      order: { requestId: order.requestId, signedAt: Math.floor(Date.now() / 1000), taker: signer.address, takerSignature, afterSlot: afterSlot.toString() },
    };
  }

  /**
   * A resend skips preflight: the node that checks it may be a slot behind the one that took it first ("Blockhash not found", -32002) or
   * see the price of one moment, and would then pass on nothing of a transaction that can still land.
   */
  async broadcast(signed: SignedTx, opts: BroadcastOptions = {}): Promise<BroadcastResult | undefined> {
    if (signed.order) return this.executeOrder(signed.raw, signed.order.requestId);
    try {
      await send(
        this.rpc.sendTransaction(signed.raw as Base64EncodedWireTransaction, {
          encoding: "base64",
          skipPreflight: opts.resend === true,
          maxRetries: 0n,
          // The blockhash may be newer than finalized, so preflight against the same level it was fetched at.
          preflightCommitment: "confirmed",
        }),
      );
    } catch (err) {
      if (!isAlreadyProcessed(err)) throw err;
    }
  }

  /**
   * Hands the wallet-signed order to Jupiter, which adds the market maker's signature, lands it and answers with the transaction's
   * id. An id is returned whether the transaction succeeded or failed to land: the chain decides which, and whether that id is our
   * transaction at all (getTxStatus), never this answer.
   * No id means Jupiter refused it (an unknown or used request id, an invalid transaction): it throws, and the engine asks again until
   * the transaction's blockhash is gone, after which the buy is quoted again.
   */
  private async executeOrder(raw: string, requestId: string): Promise<BroadcastResult | undefined> {
    const result = await this.jupiter.execute({ signedTransaction: raw, requestId });
    if (!result.signature)
      throw new JupiterError(`Jupiter /execute did not land the order (code ${result.code}): ${result.error ?? result.status}`, null, null);
    return isSignature(result.signature) ? { hash: result.signature } : undefined;
  }

  async getTxStatus(signed: SignedTx, watch?: { owner: string; asset: string; also?: readonly string[] }): Promise<TxStatus> {
    // A Jupiter order has its market maker's signature first. The id /execute named is only Jupiter's word: it counts once the
    // transaction under it carries the wallet's own signature. Without one, ours is looked for on the chain.
    let landed = signed.hash;
    if (signed.order) {
      const { takerSignature } = signed.order;
      const named = landed === takerSignature ? undefined : await this.signaturesOf(this.rpc, landed, this.commitment);
      let found: string | null = null;
      if (named?.includes(takerSignature)) found = landed;
      // Null: nothing under that id yet, as in the first seconds of every order; no search until the blockhash is over.
      else if (named !== null) found = await this.findOrder(signed.order);
      if (found === null) {
        const blockhash = await this.blockhashState(signed.raw);
        if (blockhash.alive) return { state: "pending" };
        // It may have landed after the first look, or on a block that node had not reached: looked for again as of the blockhash's end.
        found = await this.findOrder(signed.order, blockhash.slot);
        if (found === null) return { state: "expired" };
      }
      landed = found;
    }
    const sig = signature(landed);
    const lastValid = signed.order || signed.validity.lastValidHeight === undefined ? null : BigInt(signed.validity.lastValidHeight);
    // The block height is read before the status: a tx that lands in between then shows up in the status
    // instead of being reported expired.
    const height = lastValid === null || this.surelyBefore(lastValid) ? null : await this.readHeight();
    const status = await this.statusOf(sig);

    if (!status) {
      // An order was seen on the chain above: its status is only not known yet. Anything else is over once both the height and the node
      // say so: a node that has not seen the blockhash yet calls it invalid, and an older version stored the height a provider named.
      const past = !signed.order && height !== null && lastValid !== null && height > lastValid + EXPIRY_MARGIN_BLOCKS;
      return past && !(await this.blockhashState(signed.raw)).alive ? { state: "expired" } : { state: "pending" };
    }
    const level: Commitment = status.confirmationStatus ?? (status.confirmations === null ? "finalized" : "processed");
    if (COMMITMENT_RANK[level] < COMMITMENT_RANK[this.commitment]) return { state: "pending" };

    const tx = await send(this.rpc.getTransaction(sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment: this.commitment }));
    // The market maker pays the network fee of a Jupiter order, not the wallet.
    const walletFee = (fee: bigint | null | undefined) => (signed.order ? 0n : (fee ?? null));
    // An order's status and transaction are two answers: a failure of ours counts once both are there.
    if (signed.order && !tx?.meta) return { state: "pending" };
    if (status.err !== null) {
      const isSwap = signed.order !== undefined || inspectSignedTransaction(signed.raw)?.kind === "swap";
      const market = await this.marketFailure(isSwap, status.err, tx?.meta?.logMessages ?? undefined);
      return { state: "failed", fee: walletFee(tx?.meta?.fee), error: describeError(status.err), ...market };
    }
    if (!tx?.meta) return { state: "pending" };

    let amountOut: bigint | null = null;
    let fee = walletFee(tx.meta.fee) ?? 0n;
    if (watch) {
      const keys = tx.transaction.message.accountKeys;
      const shape = inspectSignedTransaction(signed.raw);
      if (shape?.kind === "prep") {
        // Creating a token account delivers nothing; the swap that follows is measured on its own.
      } else if (shape?.kind === "close" && watch.asset === NATIVE) {
        // Closed accounts pay their rent to the wallet: what it gained, with the fee it paid added back. Not receivedAmount, which
        // reads a drained wSOL account as swap input and would take the rent of a closed one off again.
        const ownerIndex = keys.findIndex((k) => k.pubkey === watch.owner);
        const gained = ownerIndex >= 0 ? lamportDelta(tx.meta, ownerIndex) : null;
        const paidFee = keys[0]?.pubkey === watch.owner ? tx.meta.fee : 0n;
        amountOut = gained === null ? null : max(0n, gained + paidFee);
      } else if (shape?.kind === "swap" && keys[0]?.pubkey !== watch.owner && watch.asset !== NATIVE) {
        // A swap that paid somebody else (direct delivery): that owner's token account, found by index in this transaction's own
        // balances, or null when the amount cannot be separated from anything else. The fee belongs to the payer, never to the recipient.
        amountOut = measureRecipientDelivery(tx.meta, keys, shape, watch);
      } else {
        const ownerIndex = keys.findIndex((k) => k.pubkey === watch.owner);
        const paidFee = keys[0]?.pubkey === watch.owner ? tx.meta.fee : 0n;
        const asset = signed.order || shape?.kind === "swap" ? receivedAsset(watch.asset) : watch.asset;
        amountOut = receivedAmount(tx.meta, watch.owner, asset, ownerIndex >= 0 ? ownerIndex : null, paidFee);
        // A token sent to someone else: what the payer lost beyond the fee is the rent of the recipient's token account it opened. It left
        // the wallet like the fee, so it is counted with it (a withdrawal's fee settlement must not give it back as unspent).
        const transferOnly =
          shape?.kind === "other" &&
          shape.instructions.every(
            (i) => i.program === PROGRAMS.ata || i.program === PROGRAMS.token || i.program === PROGRAMS.token2022 || i.program === PROGRAMS.computeBudget,
          );
        if (transferOnly && watch.asset !== NATIVE && !signed.order && keys[0] && keys[0].pubkey !== watch.owner) {
          const spent = lamportDelta(tx.meta, 0);
          if (spent !== null && -spent > fee) fee = -spent;
        }
      }
    }
    return { state: "confirmed", fee, height: status.slot, amountOut, ...sharedOutcome(tx.meta, watch) };
  }

  private lastHeight: { height: bigint; at: number } | null = null;
  private heightInflight: Promise<bigint> | null = null;
  /** The block height, one request at a time: a caller that joins one gets a height at most too low, which only delays "expired". */
  private readHeight(): Promise<bigint> {
    this.heightInflight ??= send(this.rpc.getBlockHeight({ commitment: this.commitment }))
      .then((height) => {
        this.lastHeight = { height, at: Date.now() };
        return height;
      })
      .finally(() => {
        this.heightInflight = null;
      });
    return this.heightInflight;
  }

  /** Whether the chain can't have reached `lastValid` since the last height read. No height is then needed: nothing has expired. */
  private surelyBefore(lastValid: bigint): boolean {
    if (!this.lastHeight) return false;
    const elapsed = Date.now() - this.lastHeight.at;
    return elapsed >= 0 && this.lastHeight.height + BigInt(Math.ceil(elapsed / FASTEST_BLOCK_MS)) <= lastValid;
  }

  private statusQueue: { sig: Signature; resolve: (s: SignatureStatus) => void; reject: (err: unknown) => void }[] = [];
  /** One transaction's status, asked together with those of the other wallets being looked at. */
  private statusOf(sig: Signature): Promise<SignatureStatus> {
    return new Promise((resolve, reject) => {
      this.statusQueue.push({ sig, resolve, reject });
      if (this.statusQueue.length === 1) setTimeout(() => void this.askStatuses(), STATUS_GATHER_MS);
      else if (this.statusQueue.length >= STATUS_MAX) void this.askStatuses();
    });
  }

  private async askStatuses(): Promise<void> {
    const asked = this.statusQueue.splice(0, STATUS_MAX);
    if (asked.length === 0) return;
    try {
      const { value } = await send(
        this.rpc.getSignatureStatuses(
          asked.map((a) => a.sig),
          { searchTransactionHistory: true },
        ),
      );
      asked.forEach((a, i) => a.resolve(value[i] ?? null));
    } catch (err) {
      for (const a of asked) a.reject(err);
    }
  }

  /**
   * The id of a Jupiter order's transaction on the chain while /execute's answer is missing (a restart, a lost response): the hash is
   * still the wallet's own signature, which is also in the landed transaction, so the wallet's transactions since it signed are opened.
   * Where "since" begins is a slot stored at signing, never this machine's clock. Null says only that it was not found: provesNeverLanded
   * decides whether it can't be there.
   */
  private async findOrder(order: NonNullable<SignedTx["order"]>, minContextSlot?: bigint): Promise<string | null> {
    const after = order.afterSlot === undefined ? null : BigInt(order.afterSlot);
    // Orders signed before the slot was stored have only a local time: good to look near, never to prove that nothing is there.
    const nearness = (e: LandedEntry) => Math.abs((e.blockTime ?? order.signedAt) - order.signedAt);
    const { entries } = await this.walletHistory(
      order.taker,
      (e) => (after !== null ? e.slot <= after : e.blockTime !== null && e.blockTime < order.signedAt - LEGACY_ORDER_SLACK_SEC),
      { commitment: this.commitment, ...(minContextSlot === undefined ? {} : { minContextSlot }) },
    );
    const candidates = after !== null ? entries.reverse() : entries.sort((a, b) => nearness(a) - nearness(b));
    for (const e of candidates.slice(0, ORDER_LOOKUP_MAX)) {
      if ((await this.signaturesOf(this.rpc, e.signature, this.commitment))?.includes(order.takerSignature)) return e.signature;
    }
    return null;
  }

  private async signaturesOf(rpc: SolanaRpc, sig: string, commitment: "confirmed" | "finalized"): Promise<string[] | null> {
    const tx = await send(rpc.getTransaction(signature(sig), { encoding: "jsonParsed", maxSupportedTransactionVersion: 1, commitment }));
    return tx && tx.transaction.signatures.map(String);
  }

  /**
   * The wallet's transactions, newest first, down to the first one that is `older` (returned apart). `ended`: there was none, the list
   * just stopped, which a node that pruned the rest does too.
   */
  private async walletHistory(
    wallet: string,
    older: (e: LandedEntry) => boolean,
    at: { rpc?: SolanaRpc; commitment: "confirmed" | "finalized"; minContextSlot?: bigint },
  ): Promise<{ entries: LandedEntry[]; older: LandedEntry | null; ended: boolean }> {
    const { rpc = this.rpc, ...config } = at;
    const entries: LandedEntry[] = [];
    let before: ReturnType<typeof signature> | undefined;
    for (let page = 0; page < LANDED_LOOKUP_PAGES; page++) {
      const list = await send(rpc.getSignaturesForAddress(address(wallet), { ...config, limit: LANDED_LOOKUP_LIMIT, ...(before ? { before } : {}) }));
      for (const s of list) {
        const e = { signature: s.signature, slot: s.slot, blockTime: s.blockTime === null ? null : Number(s.blockTime) };
        if (older(e)) return { entries, older: e, ended: false };
        entries.push(e);
      }
      if (list.length < LANDED_LOOKUP_LIMIT) return { entries, older: null, ended: true };
      before = list[list.length - 1]!.signature; // a full page has a last entry
    }
    return { entries, older: null, ended: false };
  }

  /**
   * Proof that a transaction can't be on the chain, all at finalized commitment: its blockhash is over, and one unbroken list of the
   * wallet's transactions, read past that point (`minContextSlot`), goes back to one that is older than it could be, without it. Only
   * the list itself shows how far back it goes: a URL can be several nodes with different histories (publicnode's were, 2026-12-21),
   * so what another request says about the first block is no evidence. One endpoint's complete list is enough: public nodes keep days, so
   * for a wallet idle longer none of them ever has it, and one that is silent, limits or pruned the time abstains. All are asked, since
   * "landed" from any of them wins. No step uses this machine's clock. Methods as documented by @solana/rpc-api, 2026-12-21.
   */
  async provesNeverLanded(signed: SignedTx, from: { wallet: string }): Promise<boolean> {
    return withRpcPriority(2, async () => {
      const answers = await Promise.all(this.singleEndpoints().map((rpc) => this.landingOn(rpc, signed, from.wallet).catch(() => "unknown" as const)));
      return answers.includes("never") && !answers.includes("landed");
    });
  }

  private async landingOn(rpc: SolanaRpc, signed: SignedTx, wallet: string): Promise<"landed" | "never" | "unknown"> {
    const { value } = await send(rpc.getSignatureStatuses([signature(signed.hash)], { searchTransactionHistory: true }));
    // The id of an order is Jupiter's word (see getTxStatus): it counts only with the wallet's signature inside.
    if (value[0] && (!signed.order || (await this.signaturesOf(rpc, signed.hash, "finalized"))?.includes(signed.order.takerSignature))) return "landed";
    const tip = await send(rpc.getEpochInfo({ commitment: "finalized" }));
    const at = { rpc, commitment: "finalized" as const, minContextSlot: tip.absoluteSlot };

    if (signed.order) {
      // Without the slot stored at signing nothing but a clock says when it was signed.
      if (signed.order.afterSlot === undefined) return "unknown";
      const after = BigInt(signed.order.afterSlot);
      // Long past its blockhash's 150 blocks; a node that has not seen the blockhash yet calls it invalid too.
      if (tip.absoluteSlot < after + ORDER_SETTLED_SLOTS || (await this.blockhashState(signed.raw, at)).alive) return "unknown";
      const { entries, older } = await this.walletHistory(wallet, (e) => e.slot <= after, at);
      // It lands under its market maker's signature: ours is inside, so each transaction it could be is opened, the earliest first. Also
      // when the list can't be complete: finding it still counts.
      let complete = older !== null && entries.length <= ORDER_LOOKUP_MAX;
      for (const e of entries.reverse().slice(0, ORDER_LOOKUP_MAX)) {
        const signatures = await this.signaturesOf(rpc, e.signature, "finalized");
        if (signatures?.includes(signed.order.takerSignature)) return "landed";
        if (signatures === null) complete = false;
      }
      return complete ? "never" : "unknown";
    }

    if (signed.validity.lastValidHeight === undefined) return "unknown";
    const lastValid = BigInt(signed.validity.lastValidHeight);
    if (tip.blockHeight <= lastValid + EXPIRY_MARGIN_BLOCKS || (await this.blockhashState(signed.raw, at)).alive) return "unknown";
    // A blockhash lives 150 blocks: before this one the transaction could not exist. Lists carry slots, so the block's slot is estimated
    // (a tenth of the slots skipped is more than ever is) and the height of the transaction found there is then read.
    const bornAfter = lastValid - BLOCKHASH_LIFE_BLOCKS - EXPIRY_MARGIN_BLOCKS;
    const slot = tip.absoluteSlot - ((tip.blockHeight - bornAfter) * 11n) / 10n;
    const { entries, older, ended } = await this.walletHistory(wallet, (e) => e.slot <= slot, at);
    if (entries.some((e) => e.signature === signed.hash) || older?.signature === signed.hash) return "landed";
    const oldest = older ?? (ended ? entries.at(-1) : undefined);
    if (!oldest) return "unknown";
    const block = await send(
      rpc.getBlock(oldest.slot, { commitment: "finalized", transactionDetails: "none", rewards: false, maxSupportedTransactionVersion: 1 }),
    );
    return block && block.blockHeight !== null && block.blockHeight <= bornAfter ? "never" : "unknown";
  }

  /** Each endpoint by itself, to be asked side by side: one that hangs takes none of the others' time. The wallet may be waiting. */
  private singleEndpoints(): SolanaRpc[] {
    const deadline = Date.now() + SINGLE_ENDPOINTS_MS;
    return this.rpcPool.endpoints.map((_, i) => createSolanaRpcFromTransport(this.rpcPool.single(i, deadline)));
  }

  /** Whether the blockhash a signed transaction was built on can still be used by the network (after that it can never land), and as of which slot. */
  private async blockhashState(raw: string, finalized?: { rpc: SolanaRpc; minContextSlot: bigint }): Promise<{ alive: boolean; slot: bigint }> {
    const msg = getCompiledTransactionMessageDecoder().decode(decodeWireTransaction(raw).messageBytes);
    const { value, context } = await send(
      (finalized?.rpc ?? this.rpc).isBlockhashValid(
        msg.lifetimeToken as Blockhash,
        finalized ? { commitment: "finalized", minContextSlot: finalized.minContextSlot } : { commitment: this.commitment },
      ),
    );
    return { alive: value, slot: context.slot };
  }

  // ── token safety ───────────────────────────────────────────────────────────

  async analyzeToken(asset: string): Promise<RiskFlag[]> {
    if (asset === NATIVE) return [];
    assertAddress(asset, "asset");
    const mint = await this.fetchMint(asset);
    if (!mint) return [{ code: "not_a_mint", severity: "danger", message: "This address is not an SPL token mint" }];

    const flags: RiskFlag[] = [];
    if (mint.mintAuthority) flags.push({ code: "mint_authority", severity: "warn", message: "Mint authority is not renounced: the supply can be inflated" });
    if (mint.freezeAuthority)
      flags.push({
        code: "freeze_authority",
        severity: "danger",
        message: "Freeze authority is set: the issuer can freeze token accounts, including this wallet's",
      });

    const fee = TransferFeeState.safeParse(mint.extensions.get("transferFeeConfig"));
    if (fee.success) {
      const bps = Math.max(fee.data.newerTransferFee.transferFeeBasisPoints, fee.data.olderTransferFee.transferFeeBasisPoints);
      if (bps > 0) flags.push({ code: "transfer_fee", severity: "warn", message: `Token-2022 transfer fee of ${bps / 100}% on every transfer` });
    }
    const delegate = z.looseObject({ delegate: z.string().nullable() }).safeParse(mint.extensions.get("permanentDelegate"));
    if (delegate.success && delegate.data.delegate) {
      flags.push({ code: "permanent_delegate", severity: "danger", message: "A permanent delegate can move or burn any holder's tokens" });
    }
    if (mint.extensions.has("nonTransferable"))
      flags.push({ code: "non_transferable", severity: "danger", message: "Token is non-transferable: it cannot be sold or forwarded" });
    if (hookProgram(mint)) flags.push({ code: "transfer_hook", severity: "warn", message: "A transfer hook program runs on every transfer and can block it" });
    const pausable = z.looseObject({ authority: z.string().nullable(), paused: z.boolean() }).safeParse(mint.extensions.get("pausableConfig"));
    if (pausable.success && pausable.data.paused)
      flags.push({ code: "paused", severity: "danger", message: "The issuer paused this token: it cannot be transferred, bought or sold now" });
    else if (pausable.success && pausable.data.authority)
      flags.push({ code: "pausable", severity: "warn", message: "The issuer can pause every transfer of this token" });
    const accountState = z.looseObject({ accountState: z.string() }).safeParse(mint.extensions.get("defaultAccountState"));
    if (accountState.success && accountState.data.accountState === "frozen") {
      flags.push({ code: "default_frozen", severity: "danger", message: "New token accounts start frozen until the issuer thaws them" });
    }

    if (this.chain === "solana") {
      const listed = await this.lookupJupiterToken(asset);
      if (listed && listed.topHoldersPercentage !== null && listed.topHoldersPercentage >= 50) {
        flags.push({ code: "holder_concentration", severity: "warn", message: `Top holders own ${listed.topHoldersPercentage.toFixed(1)}% of the supply` });
      }
      if (listed?.suspicious) flags.push({ code: "flagged_suspicious", severity: "warn", message: "Jupiter flags this token as suspicious" });
      const route = await this.checkSellRoute(asset, mint.decimals);
      if (route) flags.push(route);
    }
    return flags;
  }

  /** A token Jupiter cannot route back to SOL or USDC cannot be sold. */
  private async checkSellRoute(asset: string, decimals: number): Promise<RiskFlag | null> {
    const oneToken = 10n ** BigInt(Math.min(decimals, 18));
    for (const target of [WSOL_MINT, USDC_MINT]) {
      if (target === asset) continue;
      try {
        await this.jupiter.quote({ inputMint: asset, outputMint: target, amount: oneToken, slippageBps: 500 });
        return null;
      } catch (err) {
        if (err instanceof JupiterError && err.noRoute) continue;
        return {
          code: "route_check_skipped",
          severity: "info",
          message: `Sell route could not be checked: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
    return { code: "no_sell_route", severity: "danger", message: "Jupiter has no route from this token back to SOL or USDC: it may be impossible to sell" };
  }

  // ── keys & addresses ───────────────────────────────────────────────────────

  isValidAddress(addr: string): boolean {
    return isValidSolanaAddress(addr);
  }

  addressFromSecret(key: SecretKey): string {
    return addressFromSolanaSecret(key);
  }

  generateKey(): { address: string; secret: SecretKey } {
    return generateSolanaKey();
  }

  parseSecret(input: string): SecretKey {
    return parseSolanaSecret(input);
  }

  private assertJupiterAvailable(): void {
    if (this.chain !== "solana") throw new Error("Jupiter supports mainnet only: swaps are not available on Solana devnet");
  }
}

// ── helpers ──────────────────────────────────────────────────────────────────

function send<T>(request: { send(options?: { abortSignal?: AbortSignal }): Promise<T> }): Promise<T> {
  return request.send({ abortSignal: AbortSignal.timeout(RPC_TIMEOUT_MS) });
}

/** Runs `fn` over `items` with at most `limit` in flight; results keep the input order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function buildMessage(feePayer: string, blockhash: Parameters<typeof setTransactionMessageLifetimeUsingBlockhash>[0], instructions: readonly Instruction[]) {
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(feePayer), m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions(instructions, m),
  );
}
type CompilableMessage = ReturnType<typeof buildMessage>;

/** The fee level only arrives at sign(), so every level is compiled up front (same blockhash) and sign() picks one. */
function compileWithFeeVariants(message: CompilableMessage, computeUnitLimit: number): Pick<TxPayload, "txBase64" | "variants"> {
  const compile = (price?: bigint) =>
    getBase64EncodedWireTransaction(
      compileTransaction(
        price === undefined ? message : setTransactionMessageComputeUnitPrice(price, setTransactionMessageComputeUnitLimit(computeUnitLimit, message)),
      ),
    );
  return { txBase64: compile(), variants: { standard: compile(TRANSFER_CU_PRICE.standard), fast: compile(TRANSFER_CU_PRICE.fast) } };
}

function closeComputeUnits(accounts: number): number {
  return CLOSE_CU_BASE + CLOSE_CU_PER_ACCOUNT * accounts;
}

/** What a close transaction may do: exactly these accounts, rent back to the wallet, at most the fast variant's priority fee. */
function closeIntent(wallet: string, accounts: readonly string[]) {
  return { wallet, accounts, maxPriorityLamports: Number((TRANSFER_CU_PRICE.fast * BigInt(closeComputeUnits(accounts.length))) / 1_000_000n) };
}

function sweepIntent(wallet: string, { recipient, items }: NonNullable<TxPayload["sweep"]>) {
  const maxPriorityLamports = Number((TRANSFER_CU_PRICE.fast * BigInt(TRANSFER_CU_LIMIT.token * items.length)) / 1_000_000n);
  return { wallet, recipient, items: items.map((i) => ({ ...i, amount: BigInt(i.amount) })), maxPriorityLamports };
}

/** Which item of a sweep failed: the simulated message holds two instructions for each and nothing before them. */
function failedItem(err: unknown): { failedItem?: number } {
  const at = z.object({ InstructionError: z.tuple([z.union([z.number(), z.bigint()]).transform(Number)], z.unknown()) }).safeParse(err);
  return at.success ? { failedItem: Math.floor(at.data.InstructionError[0] / 2) } : {};
}

function describeTokenAccount(entry: z.infer<typeof ParsedTokenAccount>, program: TokenAccountInfo["program"]): TokenAccountInfo {
  const { lamports } = entry.account;
  const { mint, owner, tokenAmount, extensions = [] } = entry.account.data.parsed.info;
  const amount = BigInt(tokenAmount.amount);
  const isNative = entry.account.data.parsed.info.isNative === true;
  const closeAuthority = entry.account.data.parsed.info.closeAuthority ?? null;
  const delegate = entry.account.data.parsed.info.delegate ?? null;
  // A withheld amount that can't be read counts as one: closing an account that holds transfer fees fails on chain.
  const fees = extensions.find((e) => e.extension === "transferFeeAmount");
  const withheld = fees === undefined ? null : WithheldFees.safeParse(fees.state);
  const hasWithheldFees = fees !== undefined && (!withheld?.success || BigInt(withheld.data.withheldAmount) > 0n);
  const unknownExtension = extensions.some((e) => !HARMLESS_ACCOUNT_EXTENSIONS.has(e.extension));
  const block: TokenAccountStaticBlock | null =
    amount > 0n
      ? "balance"
      : hasWithheldFees
        ? "withheld_fees"
        : closeAuthority !== null && closeAuthority !== owner
          ? "close_authority"
          : unknownExtension
            ? "extension"
            : null;
  const rent = isNative ? lamports - amount : lamports;
  return {
    account: entry.pubkey,
    mint,
    program,
    owner,
    amount,
    isNative,
    closeAuthority,
    ...(delegate ? { delegate } : {}),
    rentLamports: rent > 0n ? rent : 0n,
    hasWithheldFees,
    block,
  };
}

function directIntent(direct: DirectPayload): DirectSwapIntent {
  return {
    recipient: direct.recipient,
    inputMint: direct.inputMint,
    inputTokenProgram: direct.inputTokenProgram,
    outputMint: direct.outputMint,
    outputTokenProgram: direct.outputTokenProgram,
    amountIn: BigInt(direct.amountIn),
    minOut: BigInt(direct.minOut),
    destinationAta: direct.destinationAta,
  };
}

function assertAddress(value: string, label: string): void {
  if (!isValidSolanaAddress(value)) throw new Error(`Invalid Solana address for ${label}`);
}

function toMint(asset: string): string {
  return asset === NATIVE ? WSOL_MINT : asset;
}

function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

function parseAmount(value: string, field: string): bigint {
  if (!/^\d+$/.test(value)) throw new Error(`Jupiter returned an invalid ${field}`);
  return BigInt(value);
}

function refuseToSign(err: unknown): never {
  throw new Error(`Refusing to sign: ${err instanceof Error ? err.message : String(err)}`);
}

interface RpcAccountBase64 {
  lamports: bigint | number;
  owner: string;
  data: readonly [string, string];
}

function snapshotOf(account: RpcAccountBase64 | null): AccountSnapshot | null {
  return account ? { lamports: BigInt(account.lamports), owner: account.owner, data: Uint8Array.from(getBase64Encoder().encode(account.data[0])) } : null;
}

function readPayload(tx: PreparedTx): TxPayload {
  const parsed = TxPayload.safeParse(tx.payload);
  if (!parsed.success) throw new Error("Prepared transaction has no Solana payload");
  return parsed.data;
}

/**
 * The pinned route or the order, by what each leaves after its network fee where the caller prices the coin in the output
 * (SwapQuoteRequest.outPerNative): an order's maker pays its fee, a swap of ours pays at least its signature. Its priority fee is only
 * known once it is built, so it is not counted: the pinned route is never made to look dearer than it is. Without that price, by
 * output alone.
 */
function chooseNetOfFees(
  pinned: PromiseSettledResult<SwapQuote>,
  order: PromiseSettledResult<SwapQuote | null>,
  marginBps: number,
  outPerNative: number | undefined,
): SwapQuote {
  const fulfilled = <T>(value: T): PromiseSettledResult<T> => ({ status: "fulfilled", value });
  const priced = <T extends SwapQuote | null>(r: PromiseSettledResult<T>, fee: bigint): PromiseSettledResult<T> =>
    r.status === "fulfilled" && r.value ? fulfilled({ ...r.value, gasEstimate: r.value.networkFee ?? fee }) : r;
  const best = chooseAmong(priced(pinned, BASE_FEE_LAMPORTS), [{ result: priced(order, BASE_FEE_LAMPORTS), marginBps }], outPerNative);
  // The quotes as they were given, not the copies priced for the comparison.
  return order.status === "fulfilled" && order.value && best.venue === order.value.venue ? order.value : (pinned as PromiseFulfilledResult<SwapQuote>).value;
}

/**
 * What the transaction pays when it lands (SimulationResult.exactFee): what its message says, and no less than the node's word. This is
 * what a buy's fee limit is held to. A transfer is signed in the variant of its level (variantFor): its fee is not told from here.
 */
function exactFeeOf(payload: TxPayload, nodeFee: bigint | null): { exactFee?: bigint } {
  if (payload.variants) return {};
  return { exactFee: max(messageFeeLamports(decodeWireTransaction(payload.txBase64)), nodeFee ?? 0n) };
}

/** The transaction sign() signs at `level`: economy (and swaps, whose priority fee is built in) the plain one, the others their variant. */
function variantFor(payload: TxPayload, level: FeeLevel = "economy"): string {
  return (level !== "economy" && payload.variants?.[level]) || payload.txBase64;
}

function decodeWireTransaction(base64: string) {
  return getTransactionDecoder().decode(getBase64Encoder().encode(base64));
}

/** What an account says as a mint of either token program; null: it is none. */
function mintDetails(account: { owner: Address; data: unknown } | null): MintDetails | null {
  if (!account || (account.owner !== TOKEN_PROGRAM_ADDRESS && account.owner !== TOKEN_2022_PROGRAM)) return null;
  const parsed = MintInfo.safeParse(account.data);
  if (!parsed.success) return null;
  const { info } = parsed.data.parsed;
  return {
    programId: account.owner,
    decimals: info.decimals,
    mintAuthority: info.mintAuthority,
    freezeAuthority: info.freezeAuthority,
    extensions: new Map((info.extensions ?? []).map((e) => [e.extension, e.state])),
  };
}

/** Why the token program refuses every transfer of this mint between these two accounts (their states; null: no account). */
function transferBlock(mint: MintDetails, source: string | null, destination: string | null): TransferFacts["blocked"] {
  if (source === "frozen") return { code: "frozen", detail: "its issuer froze this wallet's account of it" };
  if (destination === "frozen") return { code: "frozen", detail: "its issuer froze the recipient's account of it" };
  if (hookProgram(mint)) return { code: "transfer_hook", detail: "it runs a program of its issuer on every transfer, which is not supported" };
  if (mint.extensions.has("nonTransferable")) return { code: "not_transferable", detail: "its issuer made it non-transferable" };
  const pausable = z.looseObject({ paused: z.boolean() }).safeParse(mint.extensions.get("pausableConfig"));
  if (pausable.success && pausable.data.paused) return { code: "not_transferable", detail: "its issuer paused all transfers of it" };
  return null;
}

/** The Token-2022 transfer fee. Two rates are set while one replaces the other, two epochs later: which one a transfer pays is not guessed. */
function withheldBy(mint: MintDetails): TransferFacts["withheld"] {
  const config = mint.extensions.get("transferFeeConfig");
  if (config === undefined) return null;
  const parsed = WithheldFee.safeParse(config);
  if (!parsed.success) return "changing";
  const { newerTransferFee: newer, olderTransferFee: older } = parsed.data;
  if (newer.transferFeeBasisPoints !== older.transferFeeBasisPoints || newer.maximumFee !== older.maximumFee) return "changing";
  return newer.transferFeeBasisPoints === 0 ? null : { bps: newer.transferFeeBasisPoints, max: newer.maximumFee };
}

function hookProgram(mint: MintDetails): string | null {
  const hook = z.looseObject({ programId: z.string().nullable() }).safeParse(mint.extensions.get("transferHook"));
  return hook.success ? hook.data.programId : null;
}

function tokenMetadataExtension(mint: MintDetails): { symbol: string; name: string } | null {
  const meta = z.looseObject({ symbol: z.string(), name: z.string() }).safeParse(mint.extensions.get("tokenMetadata"));
  return meta.success && meta.data.symbol ? { symbol: meta.data.symbol, name: meta.data.name } : null;
}

function describeError(err: unknown): string {
  // RPC integers arrive as bigint; small ones are shown as plain numbers (instruction index, custom error code).
  return typeof err === "string"
    ? err
    : JSON.stringify(err, (_key, v) => (typeof v === "bigint" ? (v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString()) : v));
}

/** Re-sending a transaction that already landed fails preflight with "AlreadyProcessed"; for the engine that is success. */
function isAlreadyProcessed(err: unknown, depth = 0): boolean {
  if (depth > 3 || err === null || typeof err !== "object") return false;
  const { message, context, cause } = err as { message?: unknown; context?: unknown; cause?: unknown };
  const text = `${typeof message === "string" ? message : ""} ${context === undefined ? "" : describeError(context)}`;
  return /already\s+(been\s+)?processed|AlreadyProcessed/i.test(text) || isAlreadyProcessed(cause, depth + 1);
}

/**
 * Several RPC endpoints, each with its own health. Requests go round-robin over the endpoints whose circuit is closed; when one
 * answers with an HTTP error (429 rate limit, 5xx), a network failure or a refusal (a method a free endpoint won't serve), the same
 * request is retried on the next one and the failure counts against that endpoint. Three failures in a row skip it for a growing,
 * jittered wait. When every endpoint is skipped they are still tried, the one that has waited longest first: a request is never
 * refused only because the endpoints were unhealthy a moment ago. JSON-RPC errors that are answers come back as they are.
 *
 * Reads only: nothing is re-sent here that could spend twice. A broadcast that fails on one endpoint and is retried on another is
 * the same signed transaction (same signature), which a chain accepts at most once.
 */
/**
 * How urgent an RPC request is. 0: confirming a sent transaction, settling an uncertain one, a withdrawal; 1: what a person or a
 * buy waits for (default); 2: background scans of deposits and strategy state; 3: catalog and history. A request of priority 2
 * or 3 lets the urgent ones waiting for the same endpoint go first, but never waits more than BACKGROUND_YIELD_MS for them, and
 * gives up soon on an endpoint that is cooling down from a rate limit (its caller retries on its own schedule, 8 s or more later).
 */
const BACKGROUND_YIELD_MS = 10_000;
/**
 * Once an endpoint has rate limited, background requests (priority 2-3) start at least this far apart on it, for as long as the limit
 * is remembered. A scan of a wallet with a token account per basket asset is dozens of requests in a burst: it is what tripped the
 * public endpoints' limits, and every cooldown it caused was waited out by the sends and confirmations. An endpoint that never
 * limited is not slowed.
 */
const LIMITED_BACKGROUND_GAP_MS = 200;
const LIMITED_MEMORY_MS = 5 * 60_000;
const LIMITED_SAID_MS = 10 * 60_000;
/**
 * The same gap before any limit, for this driver's endpoints: one deposit scan is a request per token account, and 25 a second (one per
 * 40 ms) is over what the smallest plan takes (Helius free: 10 a second, helius.dev/docs/billing/rate-limits,
 * 2026-12-22). An idle engine tripped that limit again each time LIMITED_MEMORY_MS had passed.
 */
const BACKGROUND_PACE_MS = 125;
/**
 * And the gap between any two requests to an endpoint that rate limited in the last LIMITED_MEMORY_MS: just under those 10 a second. A
 * tenth of a second a request costs a buy far less than the cooldowns (1 to 30 s) its own bursts would run into.
 */
const LIMITED_PACE_MS = 110;
/** How long a request waits for a rate-limited endpoint when no other one is left, by priority. */
const COOLDOWN_WAIT_MS: Record<RpcPriority, number> = { 0: 15_000, 1: 8_000, 2: 2_000, 3: 0 };
/**
 * What background requests may take of an own endpoint beside public ones, which they reach only when no public one answers: two a second,
 * so that buys keep the rest of its 9, and an hourly rate, with `burst` requests at once: 800 an hour together, 576,000 of the 1M
 * requests a free plan has a month. Past it, scans start less often and are never refused: api.mainnet-beta may deny their
 * getTokenAccountsByOwner for half an hour, and publicnode always does (2026-12-23). Three wallets then take 6 requests every 36 s.
 */
const OWN_BACKGROUND_GAP_MS = 500;
const OWN_SCANS = { perHour: 600, burst: 200 };
/** Everything else in the background is refused past its burst until half of it is free again, so that work of several requests gets through. */
const OWN_OTHERS = { perHour: 200, burst: 60 };
/** The longest a scan waits for that, however many requests the last one took (a long history to catch up with). */
const SCAN_PAUSE_MAX_MS = 5 * 60_000;
/** A method an endpoint answered 403 for is not asked of it again for this long. */
const DENIED_MS = 30 * 60_000;
/**
 * An own endpoint beside public ones is sent to at most this often: Helius free takes one sendTransaction a second
 * (helius.dev/docs/billing/rate-limits, 2026-12-23). First sends (preflight on) wait for that room, resends go to the public nodes:
 * a public node behind the one that gave the blockhash fails the preflight.
 */
const OWN_SEND_GAP_MS = 1_100;
/**
 * A first send that would wait longer than this for the own endpoint goes to a public one: a failed preflight costs about as much
 * (the executor asks again in 5 s). Above the three gaps that PARALLEL_BUYS sends made together need.
 */
const OWN_SEND_MAX_WAIT_MS = 4_000;
/** An urgent request that would queue longer than this for the own endpoint goes to a public one that is ready. */
const OWN_QUEUE_MAX_MS = 1_000;
/**
 * How long one endpoint is given when another is ready to take over, well within RPC_TIMEOUT_MS: an endpoint that hangs would
 * otherwise take the whole request with it. Lists, whole transactions, batches and simulations are given longer, and a cut one of
 * those is not held against the node: they may only be slow.
 */
const ATTEMPT_MS = 5_000;
const HEAVY_ATTEMPT_MS = 12_000;
/** An attempt is cut only while this much of the request's time would be left: room for a slow node's whole answer at the next one. */
const SLOW_ANSWER_MS = 16_000;
const HEAVY_METHODS = new Set([
  "getTokenAccountsByOwner",
  "getSignaturesForAddress",
  "getTransaction",
  "getBlock",
  "getMultipleAccounts",
  "simulateTransaction",
]);
/** A capability's last outcome counts for its state this long. */
const CAPABILITY_TTL_MS = 15 * 60_000;

export type RpcCapability = "read" | "history" | "transactions" | "send";
type CapabilityOutcome = "ok" | "rate_limited" | "access_denied" | "unavailable";
function capabilityOf(method: string): RpcCapability {
  if (method === "getSignaturesForAddress") return "history";
  if (method === "getTransaction" || method === "getSignatureStatuses") return "transactions";
  if (method === "sendTransaction" || method === "simulateTransaction" || method === "getLatestBlockhash" || method === "getRecentPrioritizationFees")
    return "send";
  return "read";
}

interface Endpoint {
  url: string;
  label: string;
  /** Not one of the known public hosts: the owner's, with a quota of its own. */
  own: boolean;
  /** The earliest it takes the next send, when there are public ones to take it instead. */
  nextSendAt: number;
  /** When its last send left, or will. */
  lastSendAt: number;
  breaker: Breaker;
  send: RpcTransport;
  nextFreeAt: number;
  waiting: number;
  /** Urgent requests (priority 0-1) waiting for this endpoint's turn. */
  urgentWaiting: number;
  /** Rate limited: not asked before this time (Retry-After when the provider gave one). */
  cooldownUntil: number;
  /** Methods it rate limited alone, and until when they are not asked of it: its other methods still answer. */
  methodCooldowns: Map<string, number>;
  /** What background requests took of an own endpoint beside public ones and time has not given back yet (OWN_SCANS, OWN_OTHERS). */
  scansSpent: { used: number; at: number };
  /** When a deposit scan last asked it, beside public ones. */
  scannedAt: number;
  othersSpent: { used: number; at: number; over: boolean };
  /** Sends waiting for their room. */
  sendsWaiting: number;
  /** When it last rate limited (0: never): see LIMITED_BACKGROUND_GAP_MS. */
  limitedAt: number;
  /** Urgent requests it refused that the log has not told of, and when the log last did. */
  limitedUnsaid: number;
  limitedSaidAt: number | null;
  /** The earliest start of the next background request, and how many of them are waiting for it. */
  nextBackgroundAt: number;
  backgroundWaiting: number;
  /** Methods this endpoint refused with 403, and until when they are not asked of it. */
  denied: Map<string, number>;
  outcomes: Map<RpcCapability, { outcome: CapabilityOutcome; at: number }>;
}

/**
 * Several RPC endpoints, each with its own health. Requests go round-robin over the endpoints whose circuit is closed; with both an
 * own endpoint and public ones in the list, urgent requests (priority 0-1) go to the own one first and background ones (2-3) to the
 * public ones, each with the other kind as fallback, so round-the-clock scans don't use up the own quota. When one
 * fails (HTTP 5xx, a network failure, a timeout) or refuses (a JSON-RPC rate limit, a method a free endpoint won't serve), the
 * same request goes to the next one and the failure counts against that endpoint. Three failures in a row skip it for a growing,
 * jittered wait. When every endpoint is skipped they are still tried, the one that has waited longest first.
 *
 * HTTP 429 puts an endpoint on a cooldown (the provider's Retry-After, else a growing one) instead of asking it again at once;
 * HTTP 403 marks the method as denied on that endpoint for half an hour, and is never repeated there meanwhile: when every
 * endpoint denies a method the request fails at once with that error (a configuration the owner has to fix, not a wait).
 *
 * Reads only: nothing is re-sent here that could spend twice. A broadcast that fails on one endpoint and is retried on another is
 * the same signed transaction (same signature), which a chain accepts at most once. One process uses the pool (the instance lock
 * guarantees a single engine per data directory), so its limits are the installation's limits.
 */
export class RpcPool {
  readonly endpoints: Endpoint[];
  private next = 0;
  private random: () => number;
  /** Rounds over all endpoints before a request fails: the first, then this many more after a growing, jittered pause. */
  private rounds: number;
  private retryBaseMs: number;
  /** Least gap between two requests to one endpoint: bursts are what free endpoints answer with 429. */
  private minIntervalMs: number;
  private backgroundGapMs: number;
  private backgroundPaceMs: number;
  private limitedPaceMs: number;
  private ownPaceMs: number;
  private onLimited: ((label: string, refused: number) => void) | undefined;
  /** The list holds both own and public endpoints: who is asked first depends on the request (see order()). */
  private tiered: boolean;

  constructor(
    urls: string[],
    opts: {
      random?: () => number;
      create?: (url: string) => RpcTransport;
      rounds?: number;
      retryBaseMs?: number;
      minIntervalMs?: number;
      backgroundGapMs?: number;
      /** The gap between background requests to an endpoint that has not rate limited; default none. */
      backgroundPaceMs?: number;
      /** The gap between any two requests to an endpoint that rate limited recently; default the usual one. */
      limitedPaceMs?: number;
      /** The gap between any two requests to an own endpoint beside public ones, from the start; default the usual one. */
      ownPaceMs?: number;
      /** Told at most every LIMITED_SAID_MS per endpoint: how many urgent requests (priority 0-1) it refused since the last time. */
      onLimited?: (label: string, refused: number) => void;
    } = {},
  ) {
    const create = opts.create ?? ((url: string) => createDefaultRpcTransport({ url }));
    this.random = opts.random ?? Math.random;
    this.rounds = Math.max(1, opts.rounds ?? 3);
    this.retryBaseMs = opts.retryBaseMs ?? 400;
    this.minIntervalMs = opts.minIntervalMs ?? 40;
    this.backgroundGapMs = opts.backgroundGapMs ?? LIMITED_BACKGROUND_GAP_MS;
    this.backgroundPaceMs = opts.backgroundPaceMs ?? 0;
    this.limitedPaceMs = Math.max(this.minIntervalMs, opts.limitedPaceMs ?? 0);
    this.ownPaceMs = opts.ownPaceMs ?? 0;
    this.onLimited = opts.onLimited;
    this.endpoints = [...new Set(urls)].map((url) => ({
      url,
      label: endpointLabel(url),
      own: !isPublicRpc(url),
      nextSendAt: 0,
      lastSendAt: 0,
      breaker: new Breaker({ ...(opts.random ? { random: opts.random } : {}) }),
      send: create(url),
      nextFreeAt: 0,
      waiting: 0,
      urgentWaiting: 0,
      cooldownUntil: 0,
      methodCooldowns: new Map(),
      scansSpent: { used: 0, at: 0 },
      scannedAt: 0,
      othersSpent: { used: 0, at: 0, over: false },
      sendsWaiting: 0,
      limitedAt: 0,
      limitedUnsaid: 0,
      limitedSaidAt: null,
      nextBackgroundAt: 0,
      backgroundWaiting: 0,
      denied: new Map(),
      outcomes: new Map(),
    }));
    this.tiered = this.endpoints.some((e) => e.own) && this.endpoints.some((e) => !e.own);
  }

  /**
   * Waits for the endpoint's turn: requests to one endpoint start at least minIntervalMs apart. Background requests (priority 2-3)
   * first let urgent ones waiting for the same endpoint go, for at most BACKGROUND_YIELD_MS.
   */
  private async pace(endpoint: Endpoint, priority: RpcPriority, backgroundPaceMs = this.backgroundPaceMs): Promise<void> {
    if (priority >= 2 && endpoint.urgentWaiting > 0) {
      const until = Date.now() + BACKGROUND_YIELD_MS;
      while (endpoint.urgentWaiting > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, Math.max(this.minIntervalMs, 25)));
    }
    const limited = Date.now() - endpoint.limitedAt < LIMITED_MEMORY_MS;
    const spared = this.tiered && endpoint.own;
    const gapMs = Math.max(limited ? this.backgroundGapMs : backgroundPaceMs, spared && backgroundPaceMs > 0 ? OWN_BACKGROUND_GAP_MS : 0);
    if (priority >= 2 && gapMs > 0) await this.spaceBackground(endpoint, gapMs);
    const usualMs = limited ? this.limitedPaceMs : this.minIntervalMs;
    const intervalMs = spared ? Math.max(usualMs, this.ownPaceMs) : usualMs;
    if (intervalMs <= 0) return;
    const now = Date.now();
    // The queue is never longer than the requests waiting in it: a slot further ahead means the clock went back, and the old slots
    // would stall every request for that long.
    if (endpoint.nextFreeAt - now > (endpoint.waiting + 1) * intervalMs) endpoint.nextFreeAt = now;
    const wait = endpoint.nextFreeAt - now;
    endpoint.nextFreeAt = Math.max(now, endpoint.nextFreeAt) + intervalMs;
    if (wait <= 0) return;
    endpoint.waiting++;
    if (priority <= 1) endpoint.urgentWaiting++;
    try {
      await new Promise((resolve) => setTimeout(resolve, wait));
    } finally {
      endpoint.waiting--;
      if (priority <= 1) endpoint.urgentWaiting--;
    }
  }

  /**
   * Whether the endpoints a request of this priority goes to rate limited in the last minutes: what is only quicker, not needed, leaves
   * them alone meanwhile. With two kinds, urgent requests still have somewhere to go while one kind is fine; a background look does
   * not move to the own one.
   */
  limitedRecently(priority: RpcPriority = 1, now = Date.now()): boolean {
    const limited = (i: number) => {
      const e = this.endpoints[i]!;
      return e.cooldownUntil > now || now - e.limitedAt < LIMITED_MEMORY_MS;
    };
    const [first, then] = this.kinds(priority);
    return first.some(limited) && (!this.tiered || priority >= 2 || then.some(limited));
  }

  /** The endpoints asked first for a request of this priority, and the fallback ones; one kind only: all of them are first. */
  private kinds(priority: RpcPriority): [number[], number[]] {
    const all = this.endpoints.map((_, i) => i);
    if (!this.tiered) return [all, []];
    const own = all.filter((i) => this.endpoints[i]!.own);
    const rest = all.filter((i) => !this.endpoints[i]!.own);
    return priority <= 1 ? [own, rest] : [rest, own];
  }

  /** Background requests to one endpoint start `gapMs` apart (the urgent ones are not in this queue). */
  private async spaceBackground(endpoint: Endpoint, gapMs: number): Promise<void> {
    const now = Date.now();
    // As in pace(): a slot further ahead than the queue can explain means the clock went back.
    if (endpoint.nextBackgroundAt - now > (endpoint.backgroundWaiting + 1) * gapMs) endpoint.nextBackgroundAt = now;
    const wait = endpoint.nextBackgroundAt - now;
    endpoint.nextBackgroundAt = Math.max(now, endpoint.nextBackgroundAt) + gapMs;
    if (wait <= 0) return;
    endpoint.backgroundWaiting++;
    try {
      await new Promise((resolve) => setTimeout(resolve, wait));
    } finally {
      endpoint.backgroundWaiting--;
    }
  }

  /**
   * Closed circuits first, round-robin, the kind this priority goes to before the other (see kinds()); then the open ones, the one
   * that reopens soonest first.
   */
  order(now = Date.now(), priority: RpcPriority = 1): number[] {
    const turn = this.next++;
    const kinds = this.kinds(priority)
      .filter((kind) => kind.length > 0)
      .map((kind) => [...kind.slice(turn % kind.length), ...kind.slice(0, turn % kind.length)]);
    const closed = kinds.flatMap((kind) => kind.filter((i) => this.endpoints[i]!.breaker.canTry(now)));
    const open = kinds.flatMap((kind) =>
      kind.filter((i) => !this.endpoints[i]!.breaker.canTry(now)).sort((a, b) => this.endpoints[a]!.breaker.openUntil - this.endpoints[b]!.breaker.openUntil),
    );
    return [...closed, ...open];
  }

  private record(endpoint: Endpoint, method: string, outcome: CapabilityOutcome): void {
    endpoint.outcomes.set(capabilityOf(method), { outcome, at: Date.now() });
    // Background scans run into the public nodes' limits all day: only what somebody waits for is worth a line.
    if (outcome !== "rate_limited" || currentRpcPriority() > 1) return;
    endpoint.limitedUnsaid++;
    if (endpoint.limitedSaidAt !== null && Math.abs(Date.now() - endpoint.limitedSaidAt) < LIMITED_SAID_MS) return;
    this.onLimited?.(endpoint.label, endpoint.limitedUnsaid);
    endpoint.limitedUnsaid = 0;
    endpoint.limitedSaidAt = Date.now();
  }

  /**
   * One request over the endpoints: each tried in turn (paced), then, when every one refused or failed, the whole round again after a
   * growing, jittered pause, at most `rounds` times. Bounded on purpose: the caller (a scan, a balance read, a buy's step) has its
   * own retry schedule above this one. Only the last refusal is returned as an answer; a failure of every round is thrown.
   */
  readonly transport = (async (config: Parameters<RpcTransport>[0]) => {
    const method = String((config.payload as { method?: unknown } | undefined)?.method ?? "");
    const priority = currentRpcPriority();
    const started = Date.now();
    // How a send to a list of both kinds is routed: see spill().
    const send = this.tiered && method === "sendTransaction" ? (skipsPreflight(config.payload) ? "resend" : "first") : null;
    let last: unknown = null;
    let refused: unknown = null;
    let forbidden: unknown = null;
    for (let round = 0; round < this.rounds; round++) {
      if (round > 0) {
        const pause = backoffMs(this.retryBaseMs, round, 4_000, 0.5, this.random);
        await new Promise((resolve) => setTimeout(resolve, pause));
        noteWait("rpcWait", pause);
      }
      const now = Date.now();
      let usable = this.order(now, priority).filter((i) => (this.endpoints[i]!.denied.get(method) ?? 0) <= now);
      if (this.tiered) usable = this.spill(usable, priority, send, now);
      // Every endpoint refused this method with 403: asking again changes nothing until the configuration does.
      if (usable.length === 0) throw forbidden ?? last ?? new Error(`Every Solana RPC endpoint refused ${method}`);
      const coolingUntil = (i: number) => Math.max(this.endpoints[i]!.cooldownUntil, this.endpoints[i]!.methodCooldowns.get(method) ?? 0);
      const ready = usable.filter((i) => coolingUntil(i) <= now);
      // Rate-limited endpoints wait their turn: only when none is ready is the soonest one awaited, as long as the request may wait.
      const tryOrder = ready.length ? ready : [...usable].sort((a, b) => coolingUntil(a) - coolingUntil(b)).slice(0, 1);
      for (const [at, i] of tryOrder.entries()) {
        // The request's own time is up: no further endpoint is asked, or blamed.
        if (config.signal?.aborted) throw last ?? config.signal.reason;
        const endpoint = this.endpoints[i]!;
        const cooling = coolingUntil(i) - Date.now();
        if (cooling > 0) {
          if (cooling > COOLDOWN_WAIT_MS[priority]) {
            last ??= new Error(`HTTP error (429): ${endpoint.label} is rate limiting requests`);
            continue;
          }
          await new Promise((resolve) => setTimeout(resolve, cooling));
          noteWait("rpcWait", cooling);
        }
        const queued = Date.now();
        if (priority >= 2 && this.tiered && endpoint.own && !this.takeBackgroundRoom(endpoint)) {
          last ??= new Error(`HTTP error (429): ${endpoint.label} has no room for background requests now`);
          continue;
        }
        const room = send !== null && endpoint.own ? this.sendRoom(endpoint) : null;
        await this.pace(endpoint, priority);
        if (room !== null) await this.sendSlot(endpoint, room);
        noteWait("rpcWait", Date.now() - queued);
        const heavy = HEAVY_METHODS.has(method);
        const limitMs = heavy ? HEAVY_ATTEMPT_MS : ATTEMPT_MS;
        const nextReady = tryOrder.slice(at + 1).some((j) => {
          const next = this.endpoints[j]!;
          return next.breaker.canTry(Date.now()) && coolingUntil(j) <= Date.now();
        });
        const cut = nextReady && RPC_TIMEOUT_MS - (Date.now() - started) - limitMs >= SLOW_ANSWER_MS;
        const answer = await this.ask(endpoint, method, config, { limitMs, cut, heavy });
        if (answer.kind === "ok") return answer.res;
        if (answer.kind === "refused") refused = answer.res;
        else if (answer.kind === "forbidden") forbidden = answer.err;
        else last = answer.err;
      }
    }
    if (refused !== null) return refused;
    throw last ?? forbidden ?? new Error("Every Solana RPC endpoint refused the request");
  }) as RpcTransport;

  /**
   * The order of a request over a list of both kinds, with the own endpoint moved behind a ready public one when it should not wait
   * for it: a resend always (the own send slot is for first sends), a first send or an urgent request when its queue is too long.
   */
  private spill(order: number[], priority: RpcPriority, send: "first" | "resend" | null, now: number): number[] {
    const publicReady = order.some((i) => {
      const e = this.endpoints[i]!;
      return !e.own && e.breaker.canTry(now) && e.cooldownUntil <= now;
    });
    if (!publicReady) return order;
    const yields = (i: number) => {
      const e = this.endpoints[i]!;
      if (!e.own) return false;
      if (send === "resend") return true;
      if (send === "first") return this.nextSend(e, now) - now > OWN_SEND_MAX_WAIT_MS;
      return priority <= 1 && e.nextFreeAt - now > OWN_QUEUE_MAX_MS;
    };
    return [...order.filter((i) => !yields(i)), ...order.filter(yields)];
  }

  /** Counts one background request to an own endpoint; false when it has to be left out (never a scan's). */
  private takeBackgroundRoom(endpoint: Endpoint): boolean {
    if (inScan()) {
      giveBack(endpoint.scansSpent, OWN_SCANS.perHour);
      endpoint.scansSpent.used++;
      endpoint.scannedAt = Date.now();
      return true;
    }
    const spent = endpoint.othersSpent;
    giveBack(spent, OWN_OTHERS.perHour);
    spent.over = spent.used >= (spent.over ? OWN_OTHERS.burst / 2 : OWN_OTHERS.burst);
    if (spent.over) return false;
    spent.used++;
    return true;
  }

  /** How long until the own endpoint affords the next deposit scan; 0 without one, or when no scan has needed it from `since` on. */
  scanPauseMs(since: number): number {
    if (!this.tiered) return 0;
    const pauses = this.endpoints.map(({ own, scansSpent, scannedAt }) => {
      if (!own || scannedAt < since) return 0;
      giveBack(scansSpent, OWN_SCANS.perHour);
      return Math.ceil(((scansSpent.used - OWN_SCANS.burst) * 3_600_000) / OWN_SCANS.perHour);
    });
    return Math.min(SCAN_PAUSE_MAX_MS, Math.max(0, ...pauses));
  }

  /** When the endpoint takes one more send. Never later than the sends waiting explain: a time further ahead means the clock went back. */
  private nextSend(endpoint: Endpoint, now: number): number {
    return Math.min(Math.max(now, endpoint.nextSendAt), now + (endpoint.sendsWaiting + 1) * OWN_SEND_GAP_MS);
  }

  /** The endpoint's room for one more send, taken at once so that sends made together queue up. */
  private sendRoom(endpoint: Endpoint): number {
    const at = this.nextSend(endpoint, Date.now());
    endpoint.nextSendAt = at + OWN_SEND_GAP_MS;
    endpoint.sendsWaiting++;
    return at;
  }

  /** Waits for that room, and for a send that the endpoint's queue held up past its own: the two would leave together. */
  private async sendSlot(endpoint: Endpoint, room: number): Promise<void> {
    const now = Date.now();
    const at = Math.min(Math.max(now, room, endpoint.lastSendAt + OWN_SEND_GAP_MS), now + endpoint.sendsWaiting * OWN_SEND_GAP_MS);
    endpoint.lastSendAt = at;
    endpoint.nextSendAt = Math.max(Math.min(endpoint.nextSendAt, now + endpoint.sendsWaiting * OWN_SEND_GAP_MS), at + OWN_SEND_GAP_MS);
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
    endpoint.sendsWaiting--;
  }

  /**
   * One paced request to one endpoint; what it says about the endpoint's health is kept. With `attempt`, the endpoint is given
   * `limitMs` (`cut` ends it then, for the next one), and neither a request that ended before that nor a cut `heavy` one is held
   * against it.
   */
  private async ask(
    endpoint: Endpoint,
    method: string,
    config: Parameters<RpcTransport>[0],
    attempt?: { limitMs: number; cut: boolean; heavy: boolean },
  ): Promise<{ kind: "ok"; res: unknown } | { kind: "refused"; res: unknown } | { kind: "forbidden"; err: unknown } | { kind: "failed"; err: unknown }> {
    const started = Date.now();
    const limit = attempt?.cut ? AbortSignal.timeout(attempt.limitMs) : null;
    const signal = limit && config.signal ? AbortSignal.any([config.signal, limit]) : (limit ?? config.signal);
    try {
      const res = await endpoint.send(signal ? { ...config, signal } : config);
      // Some free endpoints answer a method they don't serve (or a rate limit) with a JSON-RPC error: try the next.
      if (isEndpointRefusal(res)) {
        endpoint.breaker.failure("refused the request (rate limit or method not served)");
        // A JSON-RPC rate limit cools the endpoint too (shortly: these refusals carry no Retry-After).
        endpoint.cooldownUntil = Date.now() + Math.min(500 * 2 ** Math.max(0, endpoint.breaker.failures - 1), 10_000);
        endpoint.limitedAt = Date.now();
        this.record(endpoint, method, "rate_limited");
        return { kind: "refused", res };
      }
      // Alive, only behind (-32016, "Minimum context slot has not been reached"): the next node is asked, this one is not marked down.
      // Number(): the transport reads whole numbers as bigint.
      if (Number((res as { error?: { code?: number | bigint } } | null)?.error?.code) === -32016) return { kind: "refused", res };
      endpoint.breaker.success();
      endpoint.cooldownUntil = 0;
      this.record(endpoint, method, "ok");
      return { kind: "ok", res };
    } catch (err) {
      if (attempt && config.signal?.aborted && Date.now() - started < attempt.limitMs) return { kind: "failed", err };
      if (attempt?.heavy && limit?.aborted && !config.signal?.aborted) return { kind: "failed", err };
      const n = normalizeError(err);
      if (n.code === "RPC_FORBIDDEN") {
        // Not a wait: this endpoint won't serve this method. Marked, never repeated there for a while; the next one is asked.
        endpoint.denied.set(method, Date.now() + DENIED_MS);
        endpoint.breaker.failure(`access denied (HTTP ${n.httpStatus}) for ${method}`);
        this.record(endpoint, method, "access_denied");
        return { kind: "forbidden", err };
      }
      if (n.code === "RPC_RATE_LIMITED") {
        const headers = (err as { context?: { headers?: Headers } }).context?.headers;
        // One method's limit (api.mainnet-beta takes 10 getTokenAccountsByOwner in 10 s, and names it), or the own endpoint's one send a
        // second: the other methods still answer there, so only this one waits.
        const left = headers?.get("x-ratelimit-method-remaining");
        const oneMethod = left != null && Number(left) <= 0;
        if (oneMethod || (this.tiered && endpoint.own && method === "sendTransaction")) {
          endpoint.methodCooldowns.set(method, Date.now() + (n.serverRetryAfter ?? 1) * 1000);
          this.record(endpoint, method, "rate_limited");
          return { kind: "failed", err };
        }
        // Requests that were on their way or in the endpoint's queue when the limit was hit are refused with it: one limit, not several in
        // a row, which would open the circuit and stretch the cooldown.
        if (started < Math.max(endpoint.limitedAt, endpoint.cooldownUntil)) return { kind: "failed", err };
        const seconds = n.serverRetryAfter ?? Math.min(2 ** Math.max(0, endpoint.breaker.failures), 30);
        endpoint.cooldownUntil = Date.now() + seconds * 1000;
        endpoint.limitedAt = Date.now();
        this.record(endpoint, method, "rate_limited");
      } else this.record(endpoint, method, "unavailable");
      endpoint.breaker.failure(redactSecrets(n.detail));
      return { kind: "failed", err };
    }
  }

  /**
   * One endpoint alone, for a question it has to answer itself: paced like any other request, never asked while it cools down or after
   * it refused the method, once, and not past `deadline`.
   */
  single(index: number, deadline: number): RpcTransport {
    const endpoint = this.endpoints[index]!; // the caller maps over endpoints
    return (async (config: Parameters<RpcTransport>[0]) => {
      const method = String((config.payload as { method?: unknown } | undefined)?.method ?? "");
      if (endpoint.cooldownUntil > Date.now()) throw new Error(`HTTP error (429): ${endpoint.label} is rate limiting requests`);
      if ((endpoint.denied.get(method) ?? 0) > Date.now()) throw new Error(`${endpoint.label} refuses ${method}`);
      // A scan asks again anyway; a proof that a transaction never landed takes whatever answer it can get.
      if (inScan() && (endpoint.methodCooldowns.get(method) ?? 0) > Date.now())
        throw new Error(`HTTP error (429): ${endpoint.label} is rate limiting ${method}`);
      // Counted, never refused: each endpoint has to answer for itself.
      if (currentRpcPriority() >= 2 && this.tiered && endpoint.own && !this.takeBackgroundRoom(endpoint)) endpoint.othersSpent.used++;
      // Its deadline is short and its questions are rare: no pace of the scans' for it. A look for lost history is about 35 requests in 30 s.
      await this.pace(endpoint, currentRpcPriority(), 0);
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`${endpoint.label} did not answer in time`);
      const timeout = AbortSignal.timeout(left);
      const answer = await this.ask(endpoint, method, { ...config, signal: config.signal ? AbortSignal.any([config.signal, timeout]) : timeout });
      if (answer.kind === "ok" || answer.kind === "refused") return answer.res;
      throw answer.err;
    }) as RpcTransport;
  }

  status(chain: string): ProviderStatus[] {
    const now = Date.now();
    return this.endpoints.map((e, i) => {
      const capabilities = Object.fromEntries(
        (["read", "history", "transactions", "send"] as const).map((c) => {
          const o = e.outcomes.get(c);
          return [c, o && now - o.at < CAPABILITY_TTL_MS ? o.outcome : "unknown"];
        }),
      ) as Record<RpcCapability, CapabilityOutcome | "unknown">;
      const state = e.breaker.state(now);
      const values = Object.values(capabilities);
      const condition =
        state === "open" && !values.includes("ok")
          ? "offline"
          : values.includes("access_denied") || [...e.denied.values()].some((until) => until > now)
            ? "access_denied"
            : e.cooldownUntil > now || values.includes("rate_limited")
              ? "rate_limited"
              : capabilities.history === "unavailable" && capabilities.read === "ok"
                ? "history_unavailable"
                : state === "healthy"
                  ? "healthy"
                  : "degraded";
      return {
        id: `rpc:${chain}:${i}`,
        kind: "rpc" as const,
        label: e.label,
        configured: true,
        state,
        consecutiveFailures: e.breaker.failures,
        lastError: e.breaker.lastError,
        lastSuccessAt: e.breaker.lastSuccessAt === null ? null : new Date(e.breaker.lastSuccessAt).toISOString(),
        openUntil: e.breaker.openUntil > now ? new Date(e.breaker.openUntil).toISOString() : null,
        condition,
        capabilities,
        rateLimitedUntil: e.cooldownUntil > now ? new Date(e.cooldownUntil).toISOString() : null,
        deniedMethods: [...e.denied].filter(([, until]) => until > now).map(([m]) => m),
      };
    });
  }
}

/** Gives back what the time since the last look is worth, at `perHour`. A clock that went back gives nothing. */
function giveBack(spent: { used: number; at: number }, perHour: number): void {
  const now = Date.now();
  spent.used = Math.max(0, spent.used - (Math.max(0, now - spent.at) * perHour) / 3_600_000);
  spent.at = now;
}

/** The host only: RPC URLs often carry an API key in their path or query, which must never be shown. */
function endpointLabel(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "rpc";
  }
}

/**
 * The node answered that a signature it was given is unknown to it (pruned history): -32020 "Transaction … not found". With
 * NODE_ENV=production a SolanaError's message is only "Solana error #-32020; …": the server's text is in its context.
 */
function isPrunedSignature(err: unknown): boolean {
  const serverMessage = (err as { context?: { __serverMessage?: unknown } } | null)?.context?.__serverMessage;
  const text = err instanceof Error ? `${err.message} ${String(serverMessage ?? "")} ${String((err as { cause?: unknown }).cause ?? "")}` : String(err);
  return /not found/i.test(text) && /transaction|signature|-32020/i.test(text);
}

/** Whether a sendTransaction request asks for no preflight: a resend (broadcast()). */
function skipsPreflight(payload: unknown): boolean {
  return (payload as { params?: [unknown, { skipPreflight?: unknown }?] } | undefined)?.params?.[1]?.skipPreflight === true;
}

/** JSON-RPC answers that mean "not here" rather than "no": rate limits and methods a free endpoint won't serve. */
function isEndpointRefusal(res: unknown): boolean {
  const error = (res as { error?: { code?: number; message?: string } } | null)?.error;
  if (!error) return false;
  // Number(): the transport reads whole numbers as bigint.
  const code = Number(error.code);
  const msg = (error.message ?? "").toLowerCase();
  return (
    code === -32005 ||
    // Seen from rate-limited and overloaded providers ("server is busy"): a refusal of this endpoint, not an answer.
    // The same number also says "Transaction … not found" (isPrunedSignature): that one is an answer.
    (code === -32020 && !msg.includes("not found")) ||
    code === -32029 ||
    code === 429 ||
    // A plan's monthly quota used up (Helius), answered with HTTP 200.
    code === -32429 ||
    msg.includes("max usage") ||
    msg.includes("personal token") ||
    msg.includes("api key") ||
    msg.includes("too many requests") ||
    msg.includes("rate limit")
  );
}
