import type { ChainKey, ChainKind, DexId, MinBuy, Token } from "@diversify/shared";
import type { ProgramFailure } from "./solana/program-error.ts";

/**
 * One implementation per chain family (EVM, Solana, mock). The engine never talks to RPCs directly.
 *
 * Conventions:
 * - Amounts are bigint base units. Asset ids: "native" or the token contract/mint address
 *   (EVM lowercase, Solana base58).
 * - Every method that touches the network may throw; the engine records the error and retries.
 * - Secrets are passed in per call as `SecretKey` and must never be logged, stored or sent anywhere
 *   except as a signature inside a signed transaction.
 */
/** `current` applies now; `next` is what the mint applies from `at` (ms), or has applied since then. */
export interface UiMultiplier {
  current: number;
  next: number;
  at: number;
}

/**
 * What a Solana mint says about its issuer's hold on it, read now: who may freeze an account, move or burn any holder's tokens
 * (permanent delegate) and pause every transfer, whether transfers are paused, and the mint's own symbol and display multiplier.
 * The classic token program has only the first.
 */
export interface MintControls {
  token2022: boolean;
  decimals: number;
  freezeAuthority: string | null;
  permanentDelegate: string | null;
  pauseAuthority: string | null;
  paused: boolean;
  symbol: string | null;
  multiplier: UiMultiplier | null;
}

export interface SweepItem {
  asset: string;
  amount: bigint;
}
export interface Sweep {
  /** Null: nothing is left to send together. */
  tx: PreparedTx | null;
  /** Positions in `items`, in the order of the transaction. */
  included: number[];
  alone: { index: number; reason: string }[];
  /** Fee plus the rent of the accounts it opens, in the chain's coin. */
  coin: bigint;
}

/** One asset of a send, as the chain tells it. Fees are of a transaction of its own, as in `TransferFee`, without the rent. */
export interface TransferFacts extends TransferFee {
  asset: string;
  /** What a transfer can send of it (Solana: what its associated token account holds). */
  balance: bigint;
  /** Why no transfer of it to this recipient goes through, whatever the amount. */
  blocked: { code: "frozen" | "transfer_hook" | "not_transferable"; detail: string } | null;
  /**
   * What the token keeps of what arrives; null: nothing. Token-2022 says it in the mint ("changing" while two rates are set and which one
   * applies depends on the epoch); an EVM contract may keep a part and says so nowhere ("unknown").
   */
  withheld: { bps: number; max: bigint } | "changing" | "unknown" | null;
  /** The rent of the recipient's token account this transfer opens; 0 when there is one. */
  rent: bigint;
}

export interface ChainDriver {
  readonly chain: ChainKey;
  readonly kind: ChainKind;

  /** Latest height the engine may treat as final (EVM: head - confirmations; Solana: finalized/confirmed slot). */
  getSafeHeight(): Promise<bigint>;
  /** Raw chain head, for status display. */
  getHead(): Promise<bigint>;

  /**
   * Incoming transfers to `wallet` in (fromCursor, toHeight]. `fromCursor` is an opaque string the
   * driver returned earlier (null on first run: the driver starts from `toHeight`, i.e. no history).
   * Must be deterministic: the same range always yields the same deposit ids (txHash + logIndex),
   * because the engine dedupes on them.
   *
   * Our own transactions are never deposits: a transfer is skipped when its transaction was sent by
   * `wallet` itself or by an address in `opts.ignoreSenders`, and native "deposits" from those senders
   * are skipped too. Vault mode must pass the operator: the vault is the wallet, but the swap and
   * wrapNative transactions that fill it are sent by the operator, and counting their output as a
   * deposit would trigger another purchase (a buy loop).
   */
  scanDeposits(wallet: string, fromCursor: string | null, toHeight: bigint, opts?: ScanDepositsOptions): Promise<ScanResult>;
  /**
   * Optional hint: token assets whose deposits matter (strategy triggers). Drivers that cannot scan
   * every token (EVM on public RPCs that reject unfiltered log queries) watch at least these.
   */
  setWatchedTokens?(assets: string[]): void;
  /** How long the next scan has to wait for the owner's own endpoint to afford it, when one since `since` needed it; 0 or absent: not at all. */
  scanPauseMs?(since: number): number;
  /**
   * One cheap request: did anything change on these wallets since the last look? Only a reason to scan sooner (engine/deposit-watch.ts),
   * never proof of a deposit. False while the node is rate limiting.
   */
  depositsTouched?(wallets: string[]): Promise<boolean>;
  /** Present when the chain supports the non-custodial vault mode. */
  readonly vault?: VaultSupport;
  /** Present on EVM chains: the contract and receipt reads a CCTP bridge leg needs (engine/bridge-cctp.ts). */
  readonly cctp?: CctpEvmReader;

  /** `atHeight`: never the answer of a node that is behind this height (Solana; ignored where the engine runs one transaction at a time). */
  getBalance(wallet: string, asset: string, opts?: { atHeight?: bigint }): Promise<bigint>;
  /**
   * How many buys of one batch, paid in `assetIn`, may be in flight on one wallet together (ADR 0015); 1: one at a time. Absent on chains
   * whose transactions are ordered by a nonce.
   */
  parallelBuys?(assetIn: string): number;
  /** Tokens one transaction may send to one recipient (ADR 0015); 0 or absent: each goes in a transaction of its own. */
  readonly sweepMax?: number;
  /**
   * Transfers of one send that may wait on the chain together, each on the nonce after the one before it (ADR 0035). Absent on chains
   * without nonces, where `sweepMax` puts several into one transaction.
   */
  readonly queuedTransfers?: number;
  /** With `queuedTransfers`: the most of its sender's coin a signed transaction may take, its value included. */
  maxCost?(signed: SignedTx): bigint;
  /** The part of a transaction's fee that does not depend on what it does (Solana, per signature): transfers that share one pay it once. */
  readonly baseFee?: bigint;
  /**
   * One transaction, all or nothing, that sends each of `items` (different tokens) to `to`, opening its accounts where needed. An item it
   * can't carry is named in `alone`; one that only found no room is in neither list and goes with a later one.
   */
  buildSweep?(wallet: string, to: string, items: readonly SweepItem[], level: FeeLevel, opts?: { atHeight?: bigint }): Promise<Sweep>;
  /**
   * How much of `balance`, just read, the scan at `at` (its cursor and probe) has seen: the rest arrived after it. Null when that can't be
   * told: the wallet doesn't hold `balance` at the head (a node behind the others answered), the scan is far behind, or, for the coin,
   * one of `senders`, the accounts that can move it, sent a transaction since. Rejects when the nodes don't answer. `maxAgeMs`: a deposit
   * found later than this after it arrived is not credited, so one that has been missing for longer holds nothing back.
   */
  getScannedBalance?(
    wallet: string,
    asset: string,
    at: { cursor: string; probe: string | null; maxAgeMs?: number },
    senders: readonly string[],
    balance: bigint,
  ): Promise<bigint | null>;
  /**
   * Everything the wallet holds, in as few reads as the chain allows: the native coin and every token account it owns (Solana: both
   * token programs, SPL Token and Token-2022). An asset missing from the map holds nothing. Throws when any part can't be read:
   * never a partial answer, so a failed read is never taken for an empty balance. Optional: chains without it are read per asset.
   */
  getWalletBalances?(wallet: string): Promise<Map<string, bigint>>;
  getTokenMeta(asset: string): Promise<TokenMeta>;
  /** Decimals of many tokens in as few reads as the chain allows; an address that is no token is missing. Throws when a read fails. */
  getDecimals?(assets: readonly string[]): Promise<Map<string, number>>;
  /** Solana: the mint's Token-2022 display multiplier, read now; null when the mint has none that can be read. */
  getUiMultiplier?(asset: string): Promise<UiMultiplier | null>;
  /** Solana: each mint's issuer controls in as few reads as the chain allows; an address that is no mint is missing. Throws when a read fails. */
  getMintControls?(assets: readonly string[]): Promise<Map<string, MintControls>>;

  /** Best quote across `dexes` (or the chain's defaults). Must not need a secret key. */
  quote(req: SwapQuoteRequest): Promise<SwapQuote>;
  /**
   * The asset a tokenized-stock buy paid with `assetIn` may be converted to first, because an execution venue quotes stocks against it
   * (Solana: USDC, the only stablecoin JupiterZ market makers quote xStocks and Ondo tokens against), and how much more the two steps
   * must pay than the direct route. Null when there is none, the venue is off, or `assetIn` already is it (engine/conversion.ts).
   */
  stockHub?(assetIn: string): { asset: string; minAdvantageBps: number } | null;
  /**
   * Whether a quote for direct delivery leaves out a venue that a buy to the wallet may use (Solana: the order venue, whose
   * transactions are not proven to pay a third party). A buy that may fall back to forwarding then compares both.
   */
  directSkipsVenues?(): boolean;
  /** The smallest order the token's own venue takes, while that venue is on (Solana: Ondo at the order venue). Null: none applies. */
  minBuy?(token: Pick<Token, "chain" | "stock">): MinBuy | null;
  /**
   * Quotes from venues beyond the chain's pinned route (Solana: Jupiter's /swap/v2/order, which reaches RFQ market makers and other
   * aggregators; Ethereum and BNB Chain: the Uniswap Trading API and KyberSwap). For comparing what exists against what the pinned route offers; a
   * quote is only bought through when the venue is turned on and says `executable` (see ReadOnlyQuote), and quote() makes that choice.
   */
  readOnlyQuotes?(req: { assetIn: string; assetOut: string; amountIn: bigint }): Promise<ReadOnlyQuote[]>;
  /**
   * Unsigned transaction(s) for the quote, including any approval needed first. `assetOut` may be
   * "native" (gas top-up): EVM unwraps the wrapped coin, Solana unwraps wSOL.
   */
  /**
   * `recipient` different from `wallet` asks for DIRECT delivery: the swap itself pays the output to the recipient
   * (A spends and signs, B only receives). A driver that cannot prove the recipient gets the output on this route
   * (unsupported router form, fee-on-transfer output under V3, Token-2022 extension, native SOL…) throws
   * DirectUnsupportedError; the engine then follows the owner's fallback policy. Never silently builds to `wallet`.
   */
  buildSwap(quote: SwapQuote, wallet: string, recipient: string, opts?: SwapBuildOptions): Promise<PreparedTx[]>;
  buildTransfer(wallet: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]>;
  /**
   * Solana only: one unsigned transaction made of instructions the caller has already verified (engine/bridge-relay.ts, against
   * Relay's pinned program and the wallet's own accounts). The driver adds nothing of its own and signs it like any other: the
   * wallet pays and is the only signer.
   * `spend`: the coin and amount the transaction must take from the wallet, exactly; simulate() refuses anything else.
   */
  buildInstructions?(wallet: string, label: string, instructions: ProgramInstruction[], spend?: { mint: string; amount: bigint }): Promise<PreparedTx>;

  /**
   * Dry run against current chain state (eth_call/estimateGas, simulateTransaction), at the fee level it will be signed at: a Solana wallet
   * that sends all of its SOL is refused when the dry run pays less than the signed one would, as what it leaves is under the rent minimum.
   */
  simulate(tx: PreparedTx, wallet: string, opts?: FeeOptions & ReadOptions): Promise<SimulationResult>;
  /** Sign locally. Returns the hash before broadcast so the engine can persist it (idempotent recovery). */
  sign(tx: PreparedTx, key: SecretKey, opts?: SignOptions): Promise<SignedTx>;
  /**
   * Expected network fee (native base units) of one typical swap at `level` under current conditions.
   * Used to batch small deposits until the fee is a sane share of the trade, and for "gas runway".
   * `freshForMs`: renews a cached estimate that would run out within that time.
   */
  estimateSwapFee(level: FeeLevel, opts?: { freshForMs?: number }): Promise<bigint>;
  /** EVM: the gas estimateSwapFee counts, to weigh a swap that was seen to use more. */
  readonly typicalSwapGas?: bigint;
  /** The same estimate split into the base fee and the priority fee, and whether it is a stale fallback (Solana). */
  estimateSwapFeeDetail?(level: FeeLevel): Promise<{ total: bigint; base: bigint; priority: bigint; stale: boolean; at: number }>;
  /**
   * Expected network fee (native base units) of the approval a swap paid with a token sends first, at `level`. Absent on
   * chains whose swaps need none (Solana).
   * `count`: of that many approvals, where the caller knows how many are sent; absent, of what a swap may need on any route.
   */
  estimateApprovalFee?(level: FeeLevel, count?: number): Promise<bigint>;
  /** How many approvals a first swap through this router sends (EVM: two through the Uniswap API, token to Permit2 and Permit2 to the router). */
  approvalsThrough?(router: string): number;
  /** The base fee this driver read last and when (ms), without a request; null before any read. Only chains with a base fee have it. */
  lastBaseFee?(): { wei: bigint; at: number } | null;
  /**
   * What a transaction expected to pay `fee` at `level` must find on the wallet beyond that fee when it is signed (EVM: the gas limit at
   * the ceiling price). Absent: nothing beyond the fee.
   */
  signingRoom?(fee: bigint, level: FeeLevel): Promise<bigint>;
  /**
   * buildSwap leaves the approval out while the allowance covers the buy (SwapBuildOptions.allowance), so the first buy of a batch through
   * a router can pay for all of them.
   */
  readonly sharesApprovals?: boolean;
  /**
   * Network fee (native base units) of one send of `asset` (null: some token, the costlier case) from a wallet to a recipient, at
   * `level`, without building it: what delivering a bought token costs. A token account the recipient lacks is rent, not a fee, and is
   * not part of it. Absent: the engine counts such a send as costly as a swap. `fresh`: read the fee market now instead of taking a
   * recent reading.
   */
  estimateDeliveryFee?(asset: string | null, level: FeeLevel, opts?: { fresh?: boolean }): Promise<bigint>;
  /**
   * Native base units the wallet has to lock before it can receive `asset`: the rent of its token account on Solana, 0 once the
   * account exists. A refundable deposit (it comes back when the account is closed), not a fee: it is planned against the wallet's
   * coin, never against the fee limit. Absent on chains without per-token accounts (EVM).
   */
  accountSetupCost?(wallet: string, asset: string): Promise<bigint>;
  /** The same for a whole basket, in a few requests instead of two or three a token. */
  accountSetupCosts?(wallet: string, assets: readonly string[]): Promise<Map<string, bigint>>;
  /**
   * Network fee of a transfer of `asset` from `wallet` to `to`, signed at `level` under current conditions. The fee does not
   * depend on the amount, so drivers probe it with a 1-unit transfer.
   */
  estimateTransferFee(wallet: string, asset: string, to: string, level: FeeLevel): Promise<TransferFee>;
  /**
   * What a send of `assets` (the coin included) from `wallet` to `to` has to know, read for all of them in as few requests as the chain
   * allows and in the order asked: one request per asset is what makes a send of many slow (ADR 0035). `atHeight`: a node that has not
   * seen that height yet is not believed.
   */
  transferFacts(wallet: string, to: string, assets: readonly string[], level: FeeLevel, opts?: { atHeight?: bigint }): Promise<TransferFacts[]>;
  /**
   * Solana only: the wallet's token accounts, both token programs (SPL Token and Token-2022), with what decides whether one can be
   * closed. Read from the chain every call.
   */
  listTokenAccounts?(wallet: string): Promise<TokenAccountInfo[]>;
  /**
   * Solana only: unsigned transactions that close `accounts` of `wallet` and return their rent to `wallet` itself (it is also the
   * only authority); as few as fit, `closeAccountsPerTx` accounts at most in each. An account that is not one of the wallet's own, or
   * has a `block`, is refused: nothing is built.
   */
  buildCloseAccounts?(wallet: string, accounts: string[]): Promise<PreparedTx[]>;
  /** Network fee (native base units) of a transaction that closes `count` accounts, signed at `level`. */
  estimateCloseAccountsFee?(count: number, level: FeeLevel): Promise<bigint>;
  /** Most accounts one close transaction carries (what fits the transaction size). Present with `buildCloseAccounts`. */
  readonly closeAccountsPerTx?: number;
  /**
   * Broadcast a signed raw tx. Re-broadcasting an already known tx must not throw. A venue that submits for the wallet (Jupiter's
   * /execute) and learns the transaction's id only then returns it; the engine keeps it as the tx's hash from there on.
   */
  broadcast(signed: SignedTx, opts?: BroadcastOptions): Promise<BroadcastResult | undefined>;
  /**
   * The least time between two sends of a transaction still pending, in ms (the engine's default is 15 s). Solana sets 1.5 s: a node
   * forwards a transaction to the leader once and a congested leader drops it, so only sending it again, as the same signed bytes,
   * keeps it in the race until its blockhash is gone. Not used for a transaction a venue lands itself (see `SignedTx.order`).
   */
  readonly rebroadcastMs?: number;
  /**
   * How soon to look again at a transaction in flight, in ms, on a chain that confirms faster than the engine's idle tick. Shared by all
   * the chain's transactions in flight together, so it also bounds the requests. Absent: the idle tick; the driver may
   * withdraw it for a while (its node is rate limiting), so it is read at every look.
   */
  readonly pollMs?: number;
  /** The looks of one round go to the node as one request, so more transactions in flight don't slow the pace (Solana). */
  readonly looksTogether?: boolean;
  /**
   * Status of a broadcast tx. `expired` means it can never land (Solana blockhash expiry, EVM nonce
   * used by another tx). With `watch`, a confirmed status reports how much of `watch.asset` the
   * `watch.owner` received in this tx (from receipt logs / pre-post token balances; for the native coin
   * on EVM the lower of the unwrap event and the owner's balance change); null when it can't be measured. `also`: more assets the
   * same owner receives in it (a sweep).
   */
  getTxStatus(signed: SignedTx, watch?: { owner: string; asset: string; also?: readonly string[] }): Promise<TxStatus>;

  /**
   * Whether the chain proves that this transaction never landed and never can: true only on proof, false for "can't tell" (a node
   * without the history, or behind). Absent where the driver has no such proof (EVM: engine/landing.ts looks at the nonce).
   */
  provesNeverLanded?(signed: SignedTx, from: { wallet: string }): Promise<boolean>;

  /** Static and simulated safety checks for a token (honeypot / authorities / bytecode / fee on transfer). */
  analyzeToken(asset: string): Promise<RiskFlag[]>;

  isValidAddress(address: string): boolean;
  /** Derive the public address from a secret, validating its format. */
  addressFromSecret(key: SecretKey): string;
  /** Create a new random key pair. */
  generateKey(): { address: string; secret: SecretKey };
  /** Parse user input (hex, base58, JSON byte array) into raw secret bytes. Throws on bad input. */
  parseSecret(input: string): SecretKey;
}

/**
 * How hard to bid for inclusion. economy = the lowest fee that still lands within roughly a minute
 * on this chain (EVM: minimal priority tip; BSC: the network's minimum gas price; Solana: low
 * priority fee); standard = typical; fast = next block / high priority.
 */
export type FeeLevel = "economy" | "standard" | "fast";
export interface FeeOptions {
  feeLevel?: FeeLevel;
  /**
   * EVM only: sign with exactly this nonce instead of the next free one. A replacement for a transaction that looked
   * expired must reuse its nonce, so at most one of the two can ever be mined. Other drivers ignore it.
   */
  nonce?: number;
}

export interface ReadOptions {
  /**
   * EVM only: read chain state (simulation, gas estimate) at this block: the block of the receipt the transaction depends on
   * (the approval before its swap). A node behind that block answers an error, which is retried, instead of the state from
   * before the approval, which would make a sound swap look like it fails ("STF"). Other drivers ignore it.
   */
  atBlock?: bigint;
}

export interface SignOptions extends FeeOptions, ReadOptions {
  /**
   * EVM only: never sign below this nonce. The transaction after one of ours that has a receipt (the swap after its approval)
   * takes at least that one's nonce + 1, even when the node asked for the pending count hasn't seen the receipt's block yet and
   * still counts that nonce as free (the transaction would be refused: "nonce too low"). Ignored when `nonce` is given.
   */
  minNonce?: number;
  /**
   * EVM only (a Solana transaction carries its own fee): the most this transaction may ever pay, native base units. The fee market is read
   * again to sign, so it may have moved since the cost was checked: over this nothing is signed.
   */
  maxFee?: bigint;
  /**
   * EVM only: refuse (CoinShort) unless the sender's coin covers this transaction at its ceiling price beside `cost`, the most its transactions
   * that still wait may take (maxCost). A node refuses one it isn't covered for, however often it is sent, and its nonce is taken by then.
   * `atHeight`: never judged by a node behind it, which would count coin that is spent.
   */
  waiting?: { cost: bigint; atHeight?: bigint };
  /** Called once everything is read, right before the key signs; throws to refuse. For a switch turned off while the chain answered. */
  beforeSign?: () => void;
}

export interface SwapBuildOptions extends FeeOptions {
  /**
   * EVM, token input: the allowance the router must hold for this swap to go ahead without an approval, in the input
   * token's base units: this swap plus every other open buy of the wallet from the same token, which may still spend the
   * same allowance (allowances belong to the wallet and router, not to one buy). Below it, the swap is preceded by an
   * approval of exactly this amount (after a reset to 0 when the allowance isn't 0), never an unlimited one. Default and
   * minimum: the swap's own amount. Other drivers ignore it.
   */
  allowance?: bigint;
}

/** What a CCTP transfer reads from an EVM chain; the transactions themselves are built and signed like any other. */
export interface CctpEvmReader {
  allowance(token: string, owner: string, spender: string): Promise<bigint>;
  /** Whether MessageTransmitterV2 already took this message nonce (bytes32 hex): a received message can't be received again. */
  usedNonce(messageTransmitter: string, nonce: string): Promise<boolean>;
  /** The messages a transaction emitted from MessageTransmitterV2 (MessageSent), once it is mined. */
  burnReceipt(txHash: string, messageTransmitter: string): Promise<BurnReceipt>;
}
export type BurnReceipt = { state: "pending" } | { state: "failed" } | { state: "confirmed"; messages: string[]; blockNumber: bigint };

/**
 * Non-custodial mode (DiversifyVault.sol in hlibsuslov/diversify-vaults): funds sit in the user's own vault contract,
 * the server signs only as the vault's OPERATOR, and policy changes are transactions the OWNER signs
 * in their browser wallet. Drivers that support it expose `vault`.
 */
export interface VaultSupport {
  /** Factory deployed on this chain (configured), or null when the mode isn't available here. */
  factory(): string | null;
  predict(owner: string, salt: string): Promise<string>;
  readVault(vault: string, tokens: string[]): Promise<VaultState>;
  /**
   * The deepest V3 pools linking each token to the chain's hubs (wrapped native, stablecoins), for
   * the owner to allowlist: the operator may only route through allowlisted pools.
   */
  suggestPools(tokens: string[]): Promise<string[]>;
  /** Owner-signed transactions, returned unsigned for the browser wallet. */
  ownerTx: {
    create(owner: string, salt: string, init: VaultInit): Promise<UnsignedTxRequest>;
    setTokenPolicies(vault: string, policies: VaultTokenPolicy[]): UnsignedTxRequest;
    setDestination(vault: string, destination: string, allowed: boolean): UnsignedTxRequest;
    setPools(vault: string, pools: string[], allowed: boolean): UnsignedTxRequest;
    setOperator(vault: string, operator: string): UnsignedTxRequest;
    pause(vault: string): UnsignedTxRequest;
    unpause(vault: string): UnsignedTxRequest;
    withdrawAll(vault: string, tokens: string[], to: string): UnsignedTxRequest;
  };
  /** Operator-signed: wrapNative when the input is the native coin, then swapV3 through the vault. */
  buildSwap(quote: SwapQuote, vault: string, operator: string): Promise<PreparedTx[]>;
  buildForward(vault: string, operator: string, asset: string, to: string, amount: bigint): Promise<PreparedTx[]>;
}

export interface VaultTokenPolicy {
  token: string;
  maxPerTrade: bigint;
  maxPerDay: bigint;
  allowIn: boolean;
  allowOut: boolean;
  allowHop: boolean;
}
export interface VaultInit {
  operator: string;
  guardian: string | null;
  maxSlippageBps: number;
  twapWindowSec: number;
  tokens: VaultTokenPolicy[];
  destinations: string[];
  pools: string[];
  gasRefundCapPerTx: bigint;
  gasRefundCapPerDay: bigint;
}
export interface VaultState {
  deployed: boolean;
  owner: string | null;
  operator: string | null;
  paused: boolean;
  policies: VaultTokenPolicy[];
  /** Which of the queried pools are allowlisted. */
  allowedPools: string[];
}
export interface UnsignedTxRequest {
  chainId: number;
  to: string;
  data: string;
  value: string;
}

/** Raw secret bytes: EVM 32-byte private key, Solana 64-byte secret key. */
export type SecretKey = Uint8Array;

export interface DetectedDeposit {
  txHash: string;
  /** Log index for token transfers; -1 for native transfers; for Solana: index of the balance entry. */
  logIndex: number;
  asset: string;
  amount: bigint;
  from: string | null;
  height: bigint;
  /** Block time in ms if known. */
  timestamp: number | null;
}

export interface ScanDepositsOptions {
  /** Addresses whose transactions never count as deposits (vault mode: the operator). Case-insensitive. */
  ignoreSenders?: string[];
  /** The `probe` of the previous result for this wallet (opaque; only meaningful together with the cursor it was returned with). */
  probe?: string | null;
  /** Wants `balances` in the result. */
  compare?: boolean;
}

export interface ScanResult {
  deposits: DetectedDeposit[];
  /** Cursor to pass next time. Persisted only after the deposits are stored. */
  cursor: string;
  /**
   * Optional, opaque: state a driver keeps with the cursor to make the next scan cheaper (EVM: the wallet's coin balance
   * and nonce at the cursor). Store it with the cursor and pass it back; absent = nothing to keep.
   */
  probe?: string;
  /**
   * Native coin that reached a plain account in this range without any visible top-level transfer (an internal call from a
   * contract). It is NOT a deposit and is never credited or invested; the monitor only warns the owner. `height` is the end of the range.
   */
  unexplained?: { amount: bigint; height: bigint };
  /**
   * Blocks no node had any more when the scan came to them (the cursor was older than the history the nodes keep): a deposit in
   * there was not seen. Reported once: the cursor returned with it is past them.
   */
  unchecked?: { from: bigint; to: bigint };
  /**
   * With `unchecked` or when asked for (`compare`): what the wallet held, per token whose deposits count, at the height the scan was to
   * reach (null: that token could not be read). Absent when it didn't reach it, or the nodes keep no state of it.
   */
  balances?: ReadonlyMap<string, bigint | null>;
  /** Why the cursor did not move although the scan worked: earlier blocks could not be read yet. Told if it lasts (engine/stuck.ts). */
  behind?: string;
}

export interface TokenMeta {
  address: string;
  symbol: string;
  name: string;
  decimals: number;
}

export interface BroadcastOptions {
  /** A node already accepted these exact bytes: they are passed on again without being checked again (see the Solana driver). */
  resend?: boolean;
}

/**
 * The takers of a quote that only measures (engine/tradability.ts): nobody's wallets, so none of ours is sent. A venue that builds its
 * transaction for the taker (Jupiter's /order) can never answer them.
 */
export const QUOTE_ONLY_WALLET = { solana: "11111111111111111111111111111111", evm: "0x0000000000000000000000000000000000000001" } as const;

export interface SwapQuoteRequest {
  assetIn: string;
  assetOut: string;
  amountIn: bigint;
  slippageBps: number;
  /** Limit to specific DEXes; undefined = all the chain supports. */
  dexes?: DexId[];
  /** Swapper address; some aggregators need it for quoting. */
  wallet: string;
  /**
   * The output is meant to be paid to someone else by the swap itself (direct delivery). Venues whose transactions can't be proven to
   * pay a third party (Jupiter's /order, the Uniswap Trading API, KyberSwap without a `recipient`) are not offered then, so the owner's delivery policy keeps its
   * meaning: the buy goes through a route that can be delivered directly, or follows the policy's fallback.
   */
  directDelivery?: boolean;
  /**
   * With `directDelivery`: who the swap is to pay. A venue that builds its transaction with the quote (KyberSwap) builds it for this
   * address, and is offered only when it is given; the transaction is held to it when the swap is built and when it is signed.
   */
  recipient?: string;
  /**
   * How much more a venue must pay than the pinned route to be chosen, instead of the owner's `minAdvantageBps`: 0 when the pinned
   * route's quote was refused by a check, so any better quote of the venue will do (the alternative is no buy at all).
   */
  venueMarginBps?: number;
  /**
   * The output `amountIn` is worth at our own prices (Solana). A pinned route that pays it within the venue's margin can't be beaten by
   * that margin, so the venue is not asked. Absent: no usable price, or one that can't tell (a stock's pools may be off its share price).
   */
  fairOut?: bigint;
  /** The pinned route's quote for this very swap, just taken (Solana): compared with the venue instead of being asked for again. */
  pinned?: SwapQuote;
  /** Venues to leave out (as SwapQuote.venues names them): what just failed for this token. The caller asks again without it when nothing is left. */
  excludeVenues?: readonly string[];
  /**
   * What one base unit of the chain's coin is worth in base units of the output, where the caller can price both: routes are then compared
   * by what is left after their network fee. Absent: by output alone.
   */
  outPerNative?: number;
}

export interface SwapQuote {
  dex: DexId;
  /**
   * What produced the quote, where `dex` says too little: "jupiter-metis", "jupiter-order", "uniswap-api", "kyberswap" or the on-chain DEX's id.
   * Absent: the pinned route of the chain (`dex`).
   */
  venue?: string;
  /** Every venue the route goes through, as `excludeVenues` takes them. */
  venues?: string[];
  assetIn: string;
  assetOut: string;
  amountIn: bigint;
  expectedOut: bigint;
  minOut: bigint;
  /** Price impact in bps vs a small reference trade or the aggregator's own figure. Null if unknown. */
  priceImpactBps: number | null;
  /** What the pools of an on-chain route keep, bps, all hops: in the output, and not in the impact. */
  routeFeeBps?: number;
  /** Human-readable path, e.g. "WBNB → USDT (v3 0.05%)". */
  route: string;
  /** Pool liquidity in USD if the driver can tell; the engine falls back to market data. */
  liquidityUsd: number | null;
  /** Estimated fee in native base units if cheaply available. */
  gasEstimate: bigint | null;
  /** EVM: the gas behind it, where the quote tells it. */
  swapGas?: bigint;
  /**
   * What the wallet pays in network fees for this swap, native base units, where the quote knows it for certain: 0 for a fill its market
   * maker pays for (Solana: a Jupiter order). Absent: a swap the wallet pays for, priced like any other.
   */
  networkFee?: bigint;
  /** Driver-specific data needed by buildSwap (path, fee tiers, Jupiter quoteResponse...). JSON-serialisable. */
  payload: unknown;
  /** Unix ms; buildSwap must refuse quotes older than the driver's limit. */
  quotedAt: number;
}

/** One Solana instruction as a provider's quote states it: the program, its accounts with their flags, its data. */
export interface ProgramInstruction {
  programId: string;
  keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: Uint8Array;
}

/** sign() refused: the fee market is too close to SignOptions.maxFee. Nothing was signed; it can be tried again. */
export class FeeOverCeiling extends Error {}

/** sign() refused: the sender's coin doesn't cover SignOptions.waiting and this transaction, whose network fee may be `fee`. Nothing was signed. */
export class CoinShort extends Error {
  readonly held: bigint;
  readonly fee: bigint;
  constructor(held: bigint, fee: bigint) {
    super("The wallet's coin does not cover this transaction and the ones before it");
    this.held = held;
    this.fee = fee;
  }
}

export interface PreparedTx {
  /** What the tx does, for logs and UI ("approve", "swap", "transfer"). */
  label: string;
  /** Driver-specific, JSON-serialisable (EVM: to/data/value/gas; Solana: base64 message or tx). */
  payload: unknown;
  /**
   * True when this tx can only succeed after the previous one in the list has landed (a swap after
   * its approval). Paper mode cannot simulate such a tx and relies on the quote instead.
   */
  dependsOnPrevious?: boolean;
  /** Signer when it isn't the wallet itself (vault mode: the operator signs, the vault holds funds). */
  from?: string;
  /**
   * A preparation tx (e.g. creating the recipient's token account) whose landing changes what the swap needs:
   * after it confirms, the engine goes back to quoting instead of continuing with stale txs.
   */
  requoteAfter?: boolean;
  /**
   * Swap txs: the address the tx pays the bought asset to (the wallet, or the recipient of a direct delivery), as the driver
   * built it. When set, the engine refuses to sign a swap that doesn't pay the address it chose; drivers that can state it
   * should, since an aggregator's answer is untrusted input.
   */
  recipient?: string;
  /** The most its network fee may be, native base units: passed to sign() (SignOptions.maxFee). Bridge transactions only. */
  maxFee?: bigint;
  /** Unix ms after which the price or the quote its cost was checked with is too old to sign on. Bridge transactions only. */
  signBy?: number;
  /** Costs besides the network fee that this tx causes, in native base units. */
  costs?: {
    /** Rent deposit locked in a new account owned by the recipient (not a fee: it stays on that account). */
    rentNative?: string;
  };
}

/** Why a token account can't be closed whatever the strategies do (see TokenAccountBlock in the shared contracts). */
export type TokenAccountStaticBlock = "balance" | "withheld_fees" | "close_authority" | "extension";

/** A token account of a wallet, as the chain reports it. */
export interface TokenAccountInfo {
  account: string;
  mint: string;
  /** The token program that owns the account: SPL Token or Token-2022. */
  program: "token" | "token-2022";
  /** The wallet the account belongs to (its owner field). */
  owner: string;
  /** Tokens held, base units. */
  amount: bigint;
  isNative: boolean;
  /** Who may close it besides the owner's key: null = the owner. */
  closeAuthority: string | null;
  /** Who may move its tokens besides the owner; absent or null = nobody. It never stops a close; the engine's own close leaves such an account alone. */
  delegate?: string | null;
  /** The rent deposit closing returns (the account's lamports, less the wrapped SOL of a native account). */
  rentLamports: bigint;
  /** Token-2022 TransferFeeAmount extension with a withheld amount above zero: such an account can't be closed. */
  hasWithheldFees: boolean;
  /** Null when the account itself can be closed by its owner. */
  block: TokenAccountStaticBlock | null;
}

/** Thrown by buildSwap when direct delivery to another recipient can't be proven safe on this route. */
export class DirectUnsupportedError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`Direct delivery is not supported on this route: ${reason}`);
    this.name = "DirectUnsupportedError";
    this.reason = reason;
  }
}

/** How a buy's output reaches its recipient. direct: the swap pays the recipient. forward: buy to the wallet, then a transfer. none: stays on the wallet. */
export type DeliveryMode = "direct" | "forward" | "none";

/** Native base units. */
export interface TransferFee {
  /** What the transfer is expected to cost. */
  fee: bigint;
  /**
   * What the balance must hold besides the amount for the network to accept the transfer, and the most it can cost. EVM: the gas
   * limit sign() sets times the max fee per gas (the unspent part stays on the wallet). Solana and the simulator: the fee itself.
   */
  maxFee: bigint;
}

export interface SimulationResult {
  ok: boolean;
  error: string | null;
  /** Estimated fee in native base units. */
  fee: bigint | null;
  /** EVM: the gas behind it. */
  gas?: bigint;
  /**
   * Solana: what this very transaction pays when it lands, from its own message (signatures and compute budget); 0 where another signer
   * pays. Never an estimate: the fee limit is held to it before the signature.
   */
  exactFee?: bigint;
  /** Amount of the output asset received, if the simulation can tell. */
  amountOut: bigint | null;
  logs?: string[];
  /** A swap the market refused (its price moved, a venue of the route failed): what failed. A fresh quote may pass. */
  failure?: ProgramFailure;
  /** A sweep whose transfer of one item fails: its place in Sweep.included. */
  failedItem?: number;
}

export interface SignedTx {
  hash: string;
  /** Raw signed tx (hex or base64) — enough to re-broadcast after a restart. */
  raw: string;
  /** EVM nonce / Solana lastValidBlockHeight, used to detect expiry. */
  validity: { nonce?: number; lastValidHeight?: string };
  /**
   * Solana, transactions that Jupiter's /execute lands for the wallet: the order they belong to. The market maker signs after the wallet,
   * so the transaction's id (its first signature) is unknown until /execute answers; `hash` is the wallet's own signature until then.
   */
  order?: {
    requestId: string;
    /** Unix seconds when the wallet signed. */
    signedAt: number;
    /** The wallet, and the signature it made: the same signature is in the landed transaction, which is how it is found without /execute's answer. */
    taker: string;
    takerSignature: string;
    /** A slot read before signing: it can only land after it. Absent on orders signed before 2026-12-21. */
    afterSlot?: string;
  };
}

/** What a broadcast learned about the transaction it sent. */
export interface BroadcastResult {
  /** The transaction's id as the venue reports it; replaces the signed tx's hash. */
  hash?: string;
}

export type TxStatus =
  | { state: "pending" }
  | {
      state: "confirmed";
      fee: bigint;
      height: bigint;
      amountOut: bigint | null;
      /** As `watch.also`, in its order. */
      alsoOut?: (bigint | null)[];
      /** With `watch.also`: the part of `fee` that was rent of an account opened for `watch.asset`, then for each of `also`. */
      rents?: bigint[];
    }
  | {
      state: "failed";
      fee: bigint | null;
      error: string;
      /** EVM: its block. */
      height?: bigint;
      /** As SimulationResult.failure. */
      failure?: ProgramFailure;
    }
  | { state: "expired" };

export interface RiskFlag {
  code: string;
  severity: "info" | "warn" | "danger";
  message: string;
}

/** A quote from a venue the engine doesn't execute through (see ChainDriver.readOnlyQuotes). */
export interface ReadOnlyQuote {
  /** e.g. "jupiter-order"; `router` is what that venue routed through (okx, jupiterz, iris, …). */
  source: string;
  router: string | null;
  amountOut: bigint | null;
  priceImpactBps: number | null;
  /** Why it gave no amount (outside market hours, no route, the venue failed). */
  error: string | null;
  /**
   * This route can be bought through with the settings as they are (the venue is turned on and its guard understands the route's
   * transactions): the engine would use it when it beats the pinned route. Absent or false: shown for comparison only.
   */
  executable?: boolean;
  /**
   * The venue could not answer (an outage, a timeout, a rate limit), as opposed to answering that it has nothing: a measurement then reads
   * "not measured" where the pinned route has no route, never "no liquidity".
   */
  unavailable?: boolean;
}
